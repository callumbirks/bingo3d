// Multiplayer bingo rooms over WebSockets. The server owns the truth: it picks every ball
// (crypto-random), holds each player's card and marks, and validates BINGO claims.
import type { Server as HttpServer } from 'node:http';
import { randomBytes, randomInt } from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';
import {
  cardFromNumbers, cardNumbers, checkCard, fillRandom, patternNames, validatePicks, type Card, type Mode,
} from '../src/bingo';
import type { ClientMsg, ServerMsg, RoomState, PlayerInfo, DrawStyle } from '../src/protocol';

/** How long a draw "takes" (cage spin + reveal) before the ball counts as called and the next can start. */
export const DRAW_LOCK_MS = Number(process.env.BINGO_DRAW_MS) || 15000;
const MAX_PLAYERS = 60;
const ROOM_TTL_MS = 6 * 3600 * 1000;
const HOST_HANDOFF_MS = 90 * 1000;

interface Player {
  id: string;
  token: string;
  name: string;
  sockets: Set<WebSocket>;
  card: Card | null;
  marks: Set<number>;
  lastClaim: number;
  disconnectedAt: number | null;
  wins: string[];
}

interface Room {
  code: string;
  mode: Mode;
  gameId: number;
  hostId: string;
  players: Map<string, Player>;
  called: number[];
  pending: number | null;
  drawTimer: NodeJS.Timeout | null;
  autoTimer: NodeJS.Timeout | null;
  target: string;
  drawStyle: DrawStyle;
  auto: boolean;
  autoDelay: number;
  winners: { name: string; pattern: string; ball: number }[];
  lastActive: number;
}

const rooms = new Map<string, Room>();
const id = () => randomBytes(6).toString('hex');

function newCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  for (;;) {
    let c = '';
    for (let i = 0; i < 4; i++) c += chars[randomInt(chars.length)];
    if (!rooms.has(c)) return c;
  }
}

const cleanName = (s: unknown) => (String(s ?? '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 20) || 'Player');
const asMode = (m: unknown): Mode => (m === 90 ? 90 : 75);

function send(ws: WebSocket, msg: ServerMsg) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}

function roomState(room: Room): RoomState {
  const players: PlayerInfo[] = [...room.players.values()].map((p) => ({
    id: p.id,
    name: p.name,
    connected: p.sockets.size > 0,
    hasCard: !!p.card,
    card: p.card?.grid ?? null,
    marks: [...p.marks],
    wins: p.wins,
  }));
  return {
    code: room.code,
    mode: room.mode,
    gameId: room.gameId,
    hostId: room.hostId,
    called: room.called,
    drawing: room.pending !== null,
    target: room.target,
    patterns: patternNames(room.mode),
    auto: room.auto,
    autoDelay: room.autoDelay,
    players,
    winners: room.winners,
    locked: room.called.length > 0 || room.pending !== null,
    drawStyle: room.drawStyle,
  };
}

function sendState(room: Room, only?: Player) {
  const state = roomState(room);
  const targets = only ? [only] : [...room.players.values()];
  for (const p of targets) {
    const msg: ServerMsg = { t: 'state', room: state, you: { id: p.id, card: p.card, marks: [...p.marks] } };
    for (const ws of p.sockets) send(ws, msg);
  }
}

function broadcast(room: Room, msg: ServerMsg) {
  for (const p of room.players.values()) for (const ws of p.sockets) send(ws, msg);
}

function randomCard(room: Room, p: Player) {
  p.card = cardFromNumbers(room.mode, fillRandom(room.mode, []), room.code) as Card;
  p.marks.clear();
}

function draw(room: Room) {
  if (room.pending !== null) return;
  const remaining: number[] = [];
  for (let n = 1; n <= room.mode; n++) if (!room.called.includes(n)) remaining.push(n);
  if (!remaining.length) return;
  // Nobody gets left out: anyone without a card gets a random one when play starts.
  for (const p of room.players.values()) if (!p.card) randomCard(room, p);
  const n = remaining[randomInt(remaining.length)];
  room.pending = n;
  broadcast(room, { t: 'draw', n, gameId: room.gameId });
  sendState(room);
  room.drawTimer = setTimeout(() => {
    room.drawTimer = null;
    room.called.push(n);
    room.pending = null;
    sendState(room);
    scheduleAuto(room);
  }, DRAW_LOCK_MS);
}

function scheduleAuto(room: Room) {
  if (room.autoTimer) clearTimeout(room.autoTimer);
  room.autoTimer = null;
  if (!room.auto || room.pending !== null) return;
  room.autoTimer = setTimeout(() => {
    room.autoTimer = null;
    if (room.auto) draw(room);
  }, room.autoDelay * 1000);
}

function stopTimers(room: Room) {
  if (room.drawTimer) clearTimeout(room.drawTimer);
  if (room.autoTimer) clearTimeout(room.autoTimer);
  room.drawTimer = room.autoTimer = null;
}

const asStyle = (s: unknown): DrawStyle => (s === 'cage' ? 'cage' : 'reel');

function createRoom(mode: Mode, drawStyle: DrawStyle): Room {
  const room: Room = {
    code: newCode(), mode, gameId: 1, hostId: '', players: new Map(), called: [], pending: null,
    drawTimer: null, autoTimer: null, target: patternNames(mode)[0], drawStyle, auto: false, autoDelay: 8,
    winners: [], lastActive: Date.now(),
  };
  rooms.set(room.code, room);
  return room;
}

function addPlayer(room: Room, name: string): Player {
  const p: Player = {
    id: id(), token: randomBytes(16).toString('hex'), name, sockets: new Set(), card: null, marks: new Set(),
    lastClaim: 0, disconnectedAt: null, wins: [],
  };
  room.players.set(p.id, p);
  // Joining after play started: deal a random card straight away.
  if (room.called.length || room.pending !== null) randomCard(room, p);
  return p;
}

/** A player leaves for good: hand the host role on straight away, and close the room if it's empty. */
function leaveRoom(room: Room, player: Player) {
  room.players.delete(player.id);
  player.sockets.clear();
  if (room.players.size === 0) {
    stopTimers(room);
    rooms.delete(room.code);
    return;
  }
  if (room.hostId === player.id) {
    const players = [...room.players.values()];
    room.hostId = (players.find((p) => p.sockets.size > 0) ?? players[0]).id;
  }
  sendState(room);
}

function handle(ws: WebSocket, conn: { room?: Room; player?: Player }, msg: ClientMsg) {
  const err = (message: string) => send(ws, { t: 'error', message });

  if (msg.t === 'create' || msg.t === 'join') {
    let room: Room | undefined;
    if (msg.t === 'create') room = createRoom(asMode(msg.mode), asStyle(msg.drawStyle));
    else {
      room = rooms.get(String(msg.code ?? '').toUpperCase().trim());
      if (!room) return err('No room with that code. Check it and try again.');
    }
    let p = msg.t === 'join' && msg.token ? [...room.players.values()].find((x) => x.token === msg.token) : undefined;
    if (!p) {
      if (room.players.size >= MAX_PLAYERS) return err('That room is full.');
      p = addPlayer(room, cleanName(msg.name));
    } else if (msg.name) p.name = cleanName(msg.name);
    if (!room.hostId) room.hostId = p.id;
    conn.player?.sockets.delete(ws);
    conn.room = room;
    conn.player = p;
    p.sockets.add(ws);
    p.disconnectedAt = null;
    room.lastActive = Date.now();
    send(ws, { t: 'joined', code: room.code, playerId: p.id, token: p.token });
    sendState(room);
    return;
  }

  const { room, player } = conn;
  if (msg.t === 'leave') {
    if (room && player) leaveRoom(room, player);
    conn.room = conn.player = undefined;
    return;
  }
  if (!room || !player) return err('Not in a room');
  room.lastActive = Date.now();
  const isHost = room.hostId === player.id;

  switch (msg.t) {
    case 'setCard': {
      if (room.called.length || room.pending !== null) return err('Cards are locked once the first ball is drawn.');
      const nums = (Array.isArray(msg.numbers) ? msg.numbers : []).map(Number);
      const bad = validatePicks(room.mode, nums);
      if (bad) return err(bad);
      const card = cardFromNumbers(room.mode, nums, room.code);
      if (typeof card === 'string') return err(card);
      player.card = card;
      player.marks.clear();
      sendState(room);
      return;
    }
    case 'mark': {
      const n = Number(msg.n);
      if (!player.card || !cardNumbers(player.card).includes(n)) return;
      if (msg.on) player.marks.add(n);
      else player.marks.delete(n);
      sendState(room, player); // keeps the player's other devices in sync
      const update: ServerMsg = { t: 'marks', playerId: player.id, marks: [...player.marks] };
      for (const p of room.players.values()) if (p !== player) for (const ws of p.sockets) send(ws, update);
      return;
    }
    case 'claim': {
      if (!player.card) return err('You need a card first.');
      const now = Date.now();
      if (now - player.lastClaim < 2500) return;
      player.lastClaim = now;
      // Only numbers that are both called and marked count. The ball being revealed right now counts too.
      const called = new Set(room.called);
      if (room.pending !== null) called.add(room.pending);
      const marked = new Set([...player.marks].filter((n) => called.has(n)));
      const result = checkCard(player.card, marked).find((r) => r.name === room.target);
      if (result?.achieved) {
        player.wins.push(room.target);
        room.winners.push({ name: player.name, pattern: room.target, ball: room.called.length + (room.pending ? 1 : 0) });
        room.auto = false;
        if (room.autoTimer) clearTimeout(room.autoTimer);
        broadcast(room, { t: 'winner', playerId: player.id, name: player.name, pattern: room.target });
      } else {
        broadcast(room, { t: 'falseCall', playerId: player.id, name: player.name });
      }
      sendState(room);
      return;
    }
  }

  if (!isHost) return err('Only the host can do that.');
  switch (msg.t) {
    case 'draw':
      draw(room);
      return;
    case 'auto':
      room.auto = !!msg.on;
      room.autoDelay = Math.max(3, Math.min(120, Number(msg.delay) || 8));
      if (room.auto && room.pending === null) draw(room);
      else scheduleAuto(room);
      sendState(room);
      return;
    case 'drawStyle':
      room.drawStyle = asStyle(msg.style);
      sendState(room);
      return;
    case 'target':
      if (patternNames(room.mode).includes(String(msg.pattern))) room.target = String(msg.pattern);
      sendState(room);
      return;
    case 'newGame': {
      const mode = asMode(msg.mode);
      stopTimers(room);
      if (mode !== room.mode) for (const p of room.players.values()) p.card = null;
      room.mode = mode;
      room.gameId++;
      room.called = [];
      room.pending = null;
      room.winners = [];
      room.auto = false;
      room.target = patternNames(mode)[0];
      for (const p of room.players.values()) {
        p.marks.clear();
        p.wins = [];
      }
      sendState(room);
      return;
    }
  }
}

/** Attach the bingo WebSocket endpoint (/ws) to an HTTP server. */
export function attachBingoServer(server: HttpServer) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    if (!req.url?.startsWith('/ws')) return; // leave other upgrades (e.g. Vite HMR) alone
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  wss.on('connection', (ws) => {
    const conn: { room?: Room; player?: Player } = {};
    let alive = true;
    ws.on('pong', () => (alive = true));
    const ping = setInterval(() => {
      if (!alive) return ws.terminate();
      alive = false;
      ws.ping();
    }, 20000);

    ws.on('message', (data) => {
      let msg: ClientMsg;
      try {
        msg = JSON.parse(String(data));
      } catch {
        return;
      }
      try {
        handle(ws, conn, msg);
      } catch (e) {
        console.error('bingo: message failed', e);
      }
    });
    ws.on('close', () => {
      clearInterval(ping);
      const { room, player } = conn;
      if (!room || !player) return;
      player.sockets.delete(ws);
      if (player.sockets.size === 0) player.disconnectedAt = Date.now();
      sendState(room);
    });
  });

  // Housekeeping: hand host to someone else if the host vanishes; drop idle rooms.
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const room of rooms.values()) {
      const anyone = [...room.players.values()].some((p) => p.sockets.size > 0);
      if (!anyone && now - room.lastActive > ROOM_TTL_MS) {
        stopTimers(room);
        rooms.delete(room.code);
        continue;
      }
      const host = room.players.get(room.hostId);
      if (host && host.sockets.size === 0 && host.disconnectedAt && now - host.disconnectedAt > HOST_HANDOFF_MS) {
        const next = [...room.players.values()].find((p) => p.sockets.size > 0);
        if (next) {
          room.hostId = next.id;
          sendState(room);
        }
      }
    }
  }, 15000);
  sweep.unref?.();
  return wss;
}
