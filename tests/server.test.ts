// End-to-end test of the room server over real WebSockets (fast draws).
//   npx tsx tests/server.test.ts
process.env.BINGO_DRAW_MS = '30';
import { createServer } from 'node:http';
import { WebSocket } from 'ws';
import type { AddressInfo } from 'node:net';
import type { ClientMsg, ServerMsg } from '../src/protocol';
import { cardNumbers, checkCard } from '../src/bingo';

const { attachBingoServer } = await import('../server/rooms');
const server = createServer();
attachBingoServer(server);
await new Promise<void>((r) => server.listen(0, r));
const url = `ws://localhost:${(server.address() as AddressInfo).port}/ws`;

class Client {
  ws: WebSocket;
  msgs: ServerMsg[] = [];
  state: Extract<ServerMsg, { t: 'state' }> | null = null;
  ready: Promise<void>;
  constructor() {
    this.ws = new WebSocket(url);
    this.ws.on('message', (d) => {
      const m = JSON.parse(String(d)) as ServerMsg;
      this.msgs.push(m);
      if (m.t === 'state') this.state = m;
    });
    this.ready = new Promise((r) => this.ws.on('open', () => r()));
  }
  send(m: ClientMsg) { this.ws.send(JSON.stringify(m)); }
  last<T extends ServerMsg['t']>(t: T) { return [...this.msgs].reverse().find((m) => m.t === t) as Extract<ServerMsg, { t: T }> | undefined; }
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (ok: unknown, what: string) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}`); if (!ok) failures++; };

const host = new Client(); await host.ready;
host.send({ t: 'create', name: 'Hana', mode: 75 }); await wait(80);
const code = host.last('joined')!.code;
check(/^[A-Z]{4}$/.test(code), `room created (${code})`);
check(host.state?.room.drawStyle === 'reel', 'new rooms draw with the reel by default');
host.send({ t: 'drawStyle', style: 'cage' }); await wait(50);
check(host.state?.room.drawStyle === 'cage', 'host can switch to the cage');
host.send({ t: 'drawStyle', style: 'reel' }); await wait(50);

const pip = new Client(); await pip.ready;
pip.send({ t: 'join', code, name: 'Pip' }); await wait(80);
check(pip.state?.room.players.length === 2, 'second player joined');
pip.send({ t: 'join', code: 'ZZZZ', name: 'x' }); await wait(50);
check(pip.last('error')?.message.includes('No room'), 'bad code rejected');

// Custom card: invalid then valid.
pip.send({ t: 'setCard', numbers: [1, 2, 3] }); await wait(50);
check(pip.last('error')?.message.includes('24'), 'incomplete card rejected');
const mine = [1, 2, 3, 4, 5, 16, 17, 18, 19, 20, 31, 32, 33, 34, 46, 47, 48, 49, 50, 61, 62, 63, 64, 65];
pip.send({ t: 'setCard', numbers: mine }); await wait(50);
check(pip.state?.you.card && cardNumbers(pip.state.you.card).sort((a, b) => a - b).join() === mine.join(), 'custom card accepted');

// Non-host can't draw; host can. Players without a card get one dealt.
pip.send({ t: 'draw' }); await wait(50);
check(pip.last('error')?.message.includes('host'), 'non-host draw refused');
host.send({ t: 'draw' }); await wait(80);
check(host.state?.you.card !== null, 'host without a card was dealt one at first draw');
pip.send({ t: 'setCard', numbers: mine }); await wait(50);
check(pip.last('error')?.message.includes('locked'), 'cards locked after first ball');

// Reconnect with the token keeps the seat + card.
const token = pip.last('joined')!.token;
const pip2 = new Client(); await pip2.ready;
pip2.send({ t: 'join', code, token }); await wait(80);
check(pip2.state?.you.id === pip.state?.you.id && pip2.state?.room.players.length === 2, 'rejoin with token keeps same seat');

// Everyone can see everyone's card, and dabs reach the others as small updates.
const pipInfo = host.state!.room.players.find((p) => p.name === 'Pip')!;
check(JSON.stringify(pipInfo.card) === JSON.stringify(pip.state!.you.card!.grid), "other players' cards are visible");
const firstCalled = host.state!.room.called[0] ?? -1;
const onPipCard = cardNumbers(pip.state!.you.card!).includes(firstCalled) ? firstCalled : cardNumbers(pip.state!.you.card!)[0];
pip.send({ t: 'mark', n: onPipCard, on: true }); await wait(60);
check(host.last('marks')?.playerId === pipInfo.id && host.last('marks')!.marks.includes(onPipCard), 'dabs are shared live with the room');
pip.send({ t: 'mark', n: onPipCard, on: false }); await wait(40);

// Play: Pip dabs only called numbers on their card and claims as soon as a line exists.
let won = false, falseCalls = 0;
for (let i = 0; i < 75 && !won; i++) {
  host.send({ t: 'draw' }); await wait(60);
  const st = pip.state!;
  const called = new Set(st.room.called);
  for (const n of cardNumbers(st.you.card!)) if (called.has(n) && !st.you.marks.includes(n)) pip.send({ t: 'mark', n, on: true });
  await wait(20);
  const line = checkCard(st.you.card!, new Set([...called].filter((n) => cardNumbers(st.you.card!).includes(n))))[0].achieved;
  if (line) { pip.send({ t: 'claim' }); await wait(60); won = !!pip.last('winner'); }
  else if (i === 3) { pip.send({ t: 'claim' }); await wait(60); if (host.last('falseCall')) falseCalls++; }
}
check(falseCalls === 1, 'early claim broadcast as a false call');
check(won && host.last('winner')?.name === 'Pip', `valid line claim wins (after ${host.state?.room.called.length} balls)`);
check(host.state?.room.players.find((p) => p.name === 'Pip')?.wins.includes('Line'), 'winner recorded on player');

// Marks on numbers that aren't called don't count.
host.send({ t: 'target', pattern: 'Full house' }); await wait(50);
pip.send({ t: 'claim' }); await wait(2700);
for (const n of cardNumbers(pip.state!.you.card!)) pip.send({ t: 'mark', n, on: true });
await wait(50);
pip.send({ t: 'claim' }); await wait(80);
const lastEvt = [...pip.msgs].reverse().find((m) => m.t === 'winner' || m.t === 'falseCall');
check(lastEvt?.t === 'falseCall' || host.state!.room.called.length === 75, 'dabbing uncalled numbers does not fake a full house');

// Leaving: the host's role passes on at once; a player who leaves is gone from the list.
const extra = new Client(); await extra.ready;
extra.send({ t: 'join', code, name: 'Extra' }); await wait(80);
host.send({ t: 'leave' }); await wait(80);
check(pip.state?.room.hostId !== host.state?.you.id && pip.state?.room.players.every((p) => p.name !== 'Hana'), 'host leaving hands host role on and removes them');
const newHost = pip.state!.room.hostId === pip.state!.you.id ? pip : extra;

// New game resets (sent by whoever is host now).
newHost.send({ t: 'newGame', mode: 90 }); await wait(80);
const r = newHost.state!.room;
check(r.mode === 90 && r.called.length === 0 && !r.locked && r.gameId === 2 && newHost.state!.you.card === null, 'new 90-ball game resets room and clears 75-ball cards');

extra.send({ t: 'leave' }); await wait(80);
check(pip.state?.room.players.length === 1, 'player leaving is removed from the room');
pip.send({ t: 'leave' }); await wait(50);
const probe = new Client(); await probe.ready;
probe.send({ t: 'join', code, name: 'Late' }); await wait(80);
check(probe.last('error')?.message.includes('No room'), 'room closes when the last player leaves');

for (const c of [host, pip, pip2, extra, probe]) c.ws.close();
server.close();
console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
