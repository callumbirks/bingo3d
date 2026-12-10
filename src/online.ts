// Online rooms: lobby, the player's own card (dabbing + BINGO claims), number picker, host controls.
import {
  ballColor, CARD_SIZE, cardFromNumbers, dabsToGo, patternPhrase, winningNumbers, columnCapacity, columnCount, columnOf, columnRange, fillRandom,
  validatePicks, type Card, type Mode,
} from './bingo';
import type { Sfx } from './audio';
import type { DrawStyle, RoomState, ServerMsg } from './protocol';
import type { ReelRun } from './reel';
import { Net } from './net';
import { $, toast } from './ui';

/** The parts of the 3D caller app that online play drives. */
export interface AppApi {
  sfx: Sfx;
  online: boolean;
  drawHandler: (() => void) | null;
  externalBusy: boolean;
  readonly busy: boolean;
  netDraw(n: number): void;
  drawStyle: DrawStyle;
  reelContext: (() => Pick<ReelRun, 'mine' | 'hot' | 'me'>) | null;
  syncFromServer(mode: Mode, gameId: number, called: number[]): void;
  celebrate(sub: string): void;
  updateDrawButton(): void;
}

const NAME_KEY = 'bingo-name';
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export class Online {
  private net = new Net();
  private room: RoomState | null = null;
  private you: { id: string; card: Card | null; marks: number[] } | null = null;
  private marks = new Set<number>();
  private cardKey = '';
  private knownPlayers = new Set<string>();
  private picks: number[] = [];
  private claimCooldown = 0;
  private winTimer = 0;

  constructor(private app: AppApi) {
    this.net.onMessage = (m) => this.onMessage(m);
    this.net.onStatus = (ok) => $('rb-conn').classList.toggle('ok', ok);
    this.bindStart();
    this.bindRoomUI();

    // Back in a room we were already in (refresh / reconnect)?
    if (this.net.session) {
      $('start').classList.remove('open');
      this.enter();
      this.net.connect();
    }
  }

  private isHost() {
    return !!this.room && !!this.you && this.room.hostId === this.you.id;
  }

  // ------------------------------------------------------------ start screen

  private bindStart() {
    const name = $<HTMLInputElement>('st-name');
    const code = $<HTMLInputElement>('st-code');
    name.value = localStorage.getItem(NAME_KEY) || '';
    const fromUrl = new URLSearchParams(location.search).get('room');
    if (fromUrl) code.value = fromUrl.toUpperCase().slice(0, 4);

    const go = (kind: 'create' | 'join') => {
      this.app.sfx.unlock();
      const n = name.value.trim();
      if (!n) {
        $('st-error').textContent = 'Pop your name in first.';
        name.focus();
        return;
      }
      localStorage.setItem(NAME_KEY, n);
      this.net.name = n;
      $('st-error').textContent = '';
      if (kind === 'create') {
        this.net.send({ t: 'create', name: n, mode: Number($<HTMLSelectElement>('st-mode').value) === 90 ? 90 : 75 });
      } else {
        const c = code.value.trim().toUpperCase();
        if (c.length !== 4) {
          $('st-error').textContent = 'Room codes are 4 letters.';
          code.focus();
          return;
        }
        this.net.send({ t: 'join', code: c, name: n });
      }
    };
    $('st-create').onclick = () => go('create');
    $('st-join').onclick = () => go('join');
    // (Block bodies on purpose: an on* handler that returns false cancels the keypress.)
    code.onkeydown = (e) => {
      if (e.key === 'Enter') go('join');
    };
    name.onkeydown = (e) => {
      if (e.key === 'Enter') go(code.value.trim() ? 'join' : 'create');
    };
    if (fromUrl && !this.net.session) setTimeout(() => (name.value ? $('st-join') : name).focus(), 50);
  }

  /** Switch the page into online mode. */
  private enter() {
    if (this.app.online) return;
    this.app.online = true;
    document.body.classList.add('online');
    this.app.reelContext = () => this.reelContext();
    this.app.drawHandler = () => {
      if (this.isHost() && !this.room?.drawing) this.net.send({ t: 'draw' });
    };
  }

  // ------------------------------------------------------------ room UI

  private bindRoomUI() {
    $('rb-copy').onclick = async () => {
      const url = `${location.origin}${location.pathname}?room=${this.room?.code ?? ''}`;
      try {
        await navigator.clipboard.writeText(url);
        toast('Invite link copied. Send it to your friends.');
      } catch {
        prompt('Copy this invite link:', url);
      }
    };

    // Dabbing: tap a number on your card.
    $('mc-card').addEventListener('click', (e) => {
      const td = (e.target as HTMLElement).closest('td[data-n]') as HTMLElement | null;
      if (!td || !this.room?.locked) {
        if (td && !this.room?.locked) toast('Dabbing starts once the first ball is drawn.');
        return;
      }
      this.app.sfx.unlock();
      const n = Number(td.dataset.n);
      const on = !this.marks.has(n);
      if (on) this.marks.add(n);
      else this.marks.delete(n);
      td.classList.toggle('dab', on);
      if (on) this.app.sfx.dab();
      this.net.send({ t: 'mark', n, on });
    });

    $('mc-bingo').onclick = () => {
      this.app.sfx.unlock();
      this.claimCooldown = Date.now() + 2600;
      $<HTMLButtonElement>('mc-bingo').disabled = true;
      setTimeout(() => this.renderCardPanel(), 2700);
      this.net.send({ t: 'claim' });
    };

    $('mc-edit').onclick = () => this.openPicker();
    $('others').addEventListener('scroll', () => this.updateOthersFade(), { passive: true });
    addEventListener('resize', () => this.updateOthersFade());

    // After-win choices (host)
    $('win-again').onclick = () => {
      this.net.send({ t: 'newGame', mode: $<HTMLSelectElement>('win-mode').value === '90' ? 90 : 75 });
      $('modal-win').classList.remove('open');
    };
    $('win-keep').onclick = () => {
      const pattern = $<HTMLSelectElement>('win-pattern').value;
      if (pattern !== this.room?.target) this.net.send({ t: 'target', pattern });
      $('modal-win').classList.remove('open');
    };

    // Host controls reuse the caller's control panel.
    const auto = $<HTMLInputElement>('opt-auto');
    const delay = $<HTMLInputElement>('opt-delay');
    const sendAuto = () => this.net.send({ t: 'auto', on: auto.checked, delay: Number(delay.value) || 8 });
    auto.onchange = () => this.room && sendAuto();
    delay.onchange = () => this.room && auto.checked && sendAuto();
    $<HTMLSelectElement>('opt-pattern').onchange = (e) =>
      this.net.send({ t: 'target', pattern: (e.target as HTMLSelectElement).value });

    // Picker modal
    $('pick-clear').onclick = () => { this.picks = []; this.renderPicker(); };
    $('pick-fill').onclick = () => { this.picks = fillRandom(this.mode(), this.picks); this.renderPicker(); };
    $('pick-random').onclick = () => { this.picks = fillRandom(this.mode(), []); this.renderPicker(); };
    $('pick-save').onclick = () => {
      this.net.send({ t: 'setCard', numbers: this.picks });
      $('modal-card').classList.remove('open');
    };
    $('pick-grid').addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest('button[data-n]') as HTMLElement | null;
      if (!btn) return;
      const n = Number(btn.dataset.n);
      if (this.picks.includes(n)) this.picks = this.picks.filter((x) => x !== n);
      else {
        const bad = validatePicks(this.mode(), [...this.picks, n]);
        if (bad) return toast(bad === 'Too many numbers' ? 'Your card is full. Tap a number to take it off.' : `${bad}.`);
        this.picks = [...this.picks, n];
      }
      this.renderPicker();
    });
  }

  /** Host only: after a win, play a new round or keep this one going. */
  private openWinDialog(name: string, pattern: string, me: boolean) {
    const room = this.room;
    if (!room || !this.isHost()) return;
    $('win-title').textContent = `${me ? 'You have' : `${name} has`} ${patternPhrase(pattern)}`;
    $<HTMLSelectElement>('win-mode').value = String(room.mode);
    // Default to the next pattern up (a line, then full house); stay on the last one.
    const i = room.patterns.indexOf(room.target);
    const next = room.patterns[Math.min(i + 1, room.patterns.length - 1)];
    $('win-pattern').innerHTML = room.patterns.map((p) => `<option${p === next ? ' selected' : ''}>${esc(p)}</option>`).join('');
    $('modal-win').classList.add('open');
  }

  setDrawStyle(style: DrawStyle) {
    this.net.send({ t: 'drawStyle', style });
  }

  /** For the reel: numbers on my card, and who would win with which number. */
  private reelContext(): Pick<ReelRun, 'mine' | 'hot' | 'me'> {
    const room = this.room;
    const mine = new Set(this.you?.card ? this.you.card.grid.flat().filter((v): v is number => v !== null) : []);
    const hot = new Map<number, string[]>();
    if (room) {
      const called = new Set(room.called);
      for (const p of room.players) {
        if (!p.card) continue;
        const name = p.id === this.you?.id ? 'You' : p.name;
        for (const n of winningNumbers(room.mode, p.card, called, room.target)) hot.set(n, [...(hot.get(n) ?? []), name]);
      }
    }
    return { mine, hot, me: 'You' };
  }

  /** Exit game, online: leave the room for good. The game carries on for everyone else. */
  exitRoom() {
    const others = (this.room?.players.length ?? 1) - 1;
    const msg = this.isHost() && others > 0
      ? 'Leave this room? The game carries on for everyone else, and someone else takes over drawing the balls.'
      : others > 0
        ? 'Leave this room? The game carries on without you. You can rejoin with the code, but you’ll get a new card.'
        : 'Leave this room? You’re the only one here, so the room will close.';
    if (!confirm(msg)) return;
    this.net.leave();
    // Give the leave message a moment to go out before the page reloads.
    setTimeout(() => (location.href = location.pathname), 150);
  }

  private mode(): Mode {
    return this.room?.mode ?? 75;
  }

  // ------------------------------------------------------------ messages

  private onMessage(m: ServerMsg) {
    switch (m.t) {
      case 'joined':
        $('start').classList.remove('open');
        history.replaceState(null, '', `${location.pathname}?room=${m.code}`);
        this.enter();
        break;
      case 'state':
        this.onState(m.room, m.you);
        break;
      case 'draw':
        if (this.room && m.gameId === this.room.gameId) this.app.netDraw(m.n);
        break;
      case 'winner': {
        const me = m.playerId === this.you?.id;
        this.app.celebrate(me ? `You have ${patternPhrase(m.pattern)}!` : `${m.name} has ${patternPhrase(m.pattern)}`);
        // Once the celebration has had its moment, ask the host what happens next.
        clearTimeout(this.winTimer);
        this.winTimer = window.setTimeout(() => this.openWinDialog(m.name, m.pattern, me), 4200);
        break;
      }
      case 'marks': {
        const p = this.room?.players.find((x) => x.id === m.playerId);
        if (p) {
          p.marks = m.marks;
          this.renderOthers();
        }
        break;
      }
      case 'falseCall': {
        const me = m.playerId === this.you?.id;
        this.app.sfx.sad();
        setTimeout(() => this.app.sfx.say('false.mp3', ''), 1800);
        toast(me ? 'Not a winner yet. Check your dabs against the board.' : `${m.name} called bingo too soon`);
        break;
      }
      case 'error':
        if ($('start').classList.contains('open')) $('st-error').textContent = m.message;
        else if (/no room/i.test(m.message) && !this.room) {
          // Our saved room is gone (e.g. the server restarted).
          this.net.leave();
          $('start').classList.add('open');
          $('st-error').textContent = 'That room has closed. Start a new one?';
          document.body.classList.remove('online');
          this.app.online = false;
          this.app.drawHandler = null;
        } else toast(m.message);
        break;
    }
  }

  private onState(room: RoomState, you: { id: string; card: Card | null; marks: number[] }) {
    const firstState = !this.room;
    const newRound = !firstState && room.gameId !== this.room!.gameId;
    this.room = room;
    if (newRound) {
      clearTimeout(this.winTimer);
      $('modal-win').classList.remove('open');
      toast(`New round of ${room.mode}-ball. ${you.card ? 'You can change your numbers until the first ball.' : 'Choose your numbers.'}`);
      this.app.sfx.blip(true);
    }
    this.you = you;
    this.marks = new Set(you.marks);
    document.body.classList.toggle('host', room.hostId === you.id);

    this.app.externalBusy = room.drawing;
    this.app.drawStyle = room.drawStyle;
    $<HTMLSelectElement>('opt-style').value = room.drawStyle;
    this.app.syncFromServer(room.mode, room.gameId, room.called);
    this.app.updateDrawButton();

    // Host controls
    const sel = $<HTMLSelectElement>('opt-pattern');
    const opts = room.patterns.join('|');
    if (sel.dataset.opts !== opts) {
      sel.innerHTML = room.patterns.map((p) => `<option>${esc(p)}</option>`).join('');
      sel.dataset.opts = opts;
    }
    sel.value = room.target;
    $<HTMLInputElement>('opt-auto').checked = room.auto;
    $<HTMLInputElement>('opt-delay').value = String(room.autoDelay);

    // Room bar
    $('rb-code').textContent = room.code;
    $('rb-target').textContent = room.target;
    this.renderOthers();
    // A little blip when someone joins.
    const ids = new Set(room.players.map((p) => p.id));
    if (!firstState && [...ids].some((i) => !this.knownPlayers.has(i))) this.app.sfx.blip(true);
    this.knownPlayers = ids;

    this.renderCardPanel();
    // First time in a fresh room with no card yet: open the picker so people see the choice.
    if ((firstState || newRound) && !you.card && !room.locked) this.openPicker();
  }

  // ------------------------------------------------------------ everyone else's cards

  private renderOthers() {
    const room = this.room;
    const me = this.you?.id;
    if (!room) return;
    const others = room.players.filter((p) => p.id !== me);
    $('others-title').textContent = others.length ? `Other players (${others.length})` : 'Other players';
    const el = $('others');
    if (!others.length) {
      el.innerHTML = '<p class="others-empty">Nobody else is here yet. Send them the invite link.</p>';
      this.updateOthersFade();
      return;
    }
    const called = new Set(room.called);
    el.innerHTML = others
      .map((p) => {
        // Only dabs on called numbers count, same as when the server checks a claim.
        const marked = new Set(p.marks.filter((n) => called.has(n)));
        const toGo = p.card && room.locked ? dabsToGo(room.mode, p.card, marked, room.target) : null;
        const tags = [
          p.id === room.hostId ? 'host' : '',
          !p.connected ? 'away' : '',
          p.wins.length ? `<span class="won">won ${p.wins.map((w) => esc(patternPhrase(w))).join(', ')}</span>` : '',
          toGo !== null && toGo > 0 ? `<span class="${toGo === 1 ? 'close' : ''}">${toGo} to go</span>` : '',
        ].filter(Boolean).join(', ');
        const cls = ['mini', p.connected ? '' : 'off', toGo === 1 ? 'near' : ''].join(' ');
        const body = p.card
          ? miniCard(room.mode, p.card, new Set(p.marks))
          : `<div class="mini-empty">${room.locked ? 'No card' : 'Choosing numbers'}</div>`;
        return `<div class="${cls}"><div class="mini-head"><span class="mini-name">${esc(p.name)}</span><span class="mini-tags">${tags}</span></div>${body}</div>`;
      })
      .join('');
    this.updateOthersFade();
  }

  /** Fade the bottom edge while there are more cards to scroll to. */
  private updateOthersFade() {
    const el = $('others');
    el.classList.toggle('more', el.scrollHeight - el.scrollTop - el.clientHeight > 4);
  }

  // ------------------------------------------------------------ my card

  private renderCardPanel() {
    const room = this.room;
    const card = this.you?.card ?? null;
    if (!room) return;
    $('mc-edit').style.display = room.locked ? 'none' : '';
    const bingo = $<HTMLButtonElement>('mc-bingo');
    bingo.disabled = !room.locked || !card || Date.now() < this.claimCooldown;
    $('mc-hint').textContent = !card
      ? ''
      : room.locked
        ? `Tap a number when it's called to dab it. Playing for ${patternPhrase(room.target)}.`
        : 'You can change your numbers until the first ball is drawn.';

    const el = $('mc-card');
    if (!card) {
      this.cardKey = '';
      el.innerHTML = `<div class="mc-empty">You don't have a card yet.<br>
        <button class="primary" id="mc-choose">Choose numbers</button></div>`;
      $('mc-choose').onclick = () => this.openPicker();
      return;
    }
    // Only rebuild the table when the card itself changes (so dab animations don't replay).
    const key = JSON.stringify(card.grid);
    if (key !== this.cardKey) {
      this.cardKey = key;
      el.innerHTML = cardTable(card, null);
    }
    el.querySelectorAll<HTMLElement>('td[data-n]').forEach((td) => {
      td.classList.toggle('dab', this.marks.has(Number(td.dataset.n)));
    });
  }

  // ------------------------------------------------------------ number picker

  private openPicker() {
    if (!this.room || this.room.locked) return;
    this.picks = this.you?.card ? cardNumbersOf(this.you.card) : [];
    $('modal-card').classList.add('open');
    this.renderPicker();
  }

  private renderPicker() {
    const mode = this.mode();
    const grid = $('pick-grid');
    const cols = columnCount(mode);
    const count = (c: number) => this.picks.filter((n) => columnOf(mode, n) === c).length;
    let html = '';
    for (let c = 0; c < cols; c++) {
      const [lo, hi] = columnRange(mode, c);
      const head = mode === 75 ? 'BINGO'[c] : `${lo}+`;
      html += `<div class="prow"><div class="ph">${head}<small>${count(c)}/${columnCapacity(mode, c)}</small></div>`;
      const full = count(c) >= columnCapacity(mode, c);
      for (let n = lo; n <= hi; n++) {
        const on = this.picks.includes(n);
        const col = ballColor(mode, n);
        const light = parseInt(col.slice(1), 16) < 0x999999 && col !== '#f5a623' ? 'light' : '';
        html += `<button data-n="${n}" class="${on ? 'on' : ''} ${full ? 'full' : ''} ${light}" style="--c:${col}">${n}</button>`;
      }
      html += '</div>';
    }
    grid.innerHTML = html;

    const need = CARD_SIZE[mode];
    const done = this.picks.length === need;
    const preview = done ? cardFromNumbers(mode, this.picks) : null;
    $('pick-preview').innerHTML = cardTable(
      preview && typeof preview !== 'string' ? preview : partialCard(mode, this.picks),
      null,
      true,
    );
    $('pick-status').innerHTML = done
      ? (typeof preview === 'string' ? esc(preview) : `<b>All ${need}</b> numbers chosen.`)
      : `<b>${this.picks.length}</b> of ${need} numbers chosen`;
    $<HTMLButtonElement>('pick-save').disabled = !done || typeof preview === 'string';
    $<HTMLButtonElement>('pick-fill').disabled = done;
  }
}

function cardNumbersOf(card: Card): number[] {
  return card.grid.flat().filter((v): v is number => v !== null);
}

/** A small read-only copy of someone's card, with their dabs. */
function miniCard(mode: Mode, grid: (number | null)[][], marks: Set<number>): string {
  const head = mode === 75 ? `<tr>${[...'BINGO'].map((l) => `<th>${l}</th>`).join('')}</tr>` : '';
  const rows = grid
    .map(
      (row) =>
        `<tr>${row
          .map((v) => {
            if (v === null) return mode === 75 ? '<td class="free dab"></td>' : '<td class="blank"></td>';
            return `<td class="${marks.has(v) ? 'dab' : ''}">${v}</td>`;
          })
          .join('')}</tr>`,
    )
    .join('');
  return `<div class="card mini-card ${mode === 90 ? 'c90' : ''}"><table>${head}${rows}</table></div>`;
}

/** Preview grid for an unfinished pick list (numbers stacked in their columns). */
function partialCard(mode: Mode, picks: number[]): Card {
  const rows = mode === 75 ? 5 : 3;
  const cols = columnCount(mode);
  const grid: (number | null | undefined)[][] = Array.from({ length: rows }, () => Array(cols).fill(undefined));
  for (let c = 0; c < cols; c++) {
    const nums = picks.filter((n) => columnOf(mode, n) === c).sort((a, b) => a - b);
    let r = 0;
    for (const n of nums) {
      if (mode === 75 && c === 2 && r === 2) r++;
      grid[r++][c] = n;
    }
  }
  if (mode === 75) grid[2][2] = null;
  return { mode, deck: '', id: 0, grid: grid as (number | null)[][] };
}

/** Card markup. `undefined` cells render as empty slots (picker preview). */
function cardTable(card: Card, _marks: Set<number> | null, preview = false): string {
  const head =
    card.mode === 75
      ? `<tr>${[...'BINGO'].map((l) => `<th>${l}</th>`).join('')}</tr>`
      : '';
  const rows = card.grid
    .map(
      (row) =>
        `<tr>${row
          .map((v) => {
            if (v === undefined) return '<td class="empty">·</td>';
            if (v === null) return card.mode === 75 ? '<td class="free dab">FREE</td>' : '<td class="blank"></td>';
            const rot = (v * 47) % 360;
            return preview ? `<td>${v}</td>` : `<td data-n="${v}" style="--rot:${rot}deg">${v}</td>`;
          })
          .join('')}</tr>`,
    )
    .join('');
  return `<div class="card ${card.mode === 90 ? 'c90' : ''}"><table>${head}${rows}</table></div>`;
}
