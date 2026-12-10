// The Reel: a case-opening style draw. A strip of the balls still in play flies past a marker,
// slows down, crawls, and stops on the drawn ball. The server has already picked the ball; the
// order of the strip is decoration, built so that numbers that matter to this viewer (on their
// card, or that would win for someone) sit right beside the stopping point.
import { ballColor, letterFor, type Mode } from './bingo';
import type { Sfx } from './audio';

export interface ReelRun {
  mode: Mode;
  /** The ball the server drew. */
  target: number;
  /** Balls still in play (including the target). */
  pool: number[];
  /** Numbers on this viewer's card. */
  mine: Set<number>;
  /** Numbers that would complete the pattern for someone, with who. */
  hot: Map<number, string[]>;
  /** The viewer's own name, so their entry reads "You need …". */
  me?: string;
}

const STRIP_LEN = 64;
const TARGET_AT = 52;

const rand = (a: number, b: number) => a + Math.random() * (b - a);
const pick = <T>(xs: T[]) => xs[Math.floor(Math.random() * xs.length)];
const shuffle = <T>(xs: T[]) => {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export class Reel {
  private root = document.getElementById('reel')!;
  private strip = document.getElementById('reel-strip')!;
  private callout = document.getElementById('reel-callout')!;
  private cells: HTMLElement[] = [];
  private raf = 0;

  constructor(private sfx: Sfx) {}

  /** Who needs what, as a short sentence for the callout. */
  static callout(hot: Map<number, string[]>, me?: string): string {
    const byName = new Map<string, number[]>();
    for (const [n, names] of hot) for (const name of names) byName.set(name, [...(byName.get(name) ?? []), n]);
    const lines = [...byName].slice(0, 3).map(([name, nums]) => {
      const s = nums.sort((a, b) => a - b);
      const list = s.length > 1 ? `${s.slice(0, -1).join(', ')} or ${s[s.length - 1]}` : `${s[0]}`;
      return name === me ? `You need ${list}` : `${esc(name)} needs ${list}`;
    });
    if (byName.size > 3) lines.push(`and ${byName.size - 3} more on the edge`);
    return lines.join('<br>');
  }

  private buildStrip(r: ReelRun, edge: 'entry' | 'far'): number[] {
    const pool = r.pool.length ? r.pool : [r.target];
    const others = pool.filter((n) => n !== r.target);
    const filler = () => (others.length ? pick(others) : r.target);
    const items = Array.from({ length: STRIP_LEN }, filler);
    items[TARGET_AT] = r.target;

    // The teasers: winning numbers first, then the viewer's own numbers.
    const hot = shuffle([...r.hot.keys()].filter((n) => n !== r.target && pool.includes(n)));
    const mine = shuffle(others.filter((n) => r.mine.has(n) && !r.hot.has(n)));
    const teasers = [...hot, ...mine];
    const tease = (i: number) => teasers[i % Math.max(1, teasers.length)] ?? filler();
    // Right beside the stop: the one it almost stopped on (entry) or almost reached (far).
    const [nearSide, farSide] = edge === 'entry' ? [TARGET_AT - 1, TARGET_AT + 1] : [TARGET_AT + 1, TARGET_AT - 1];
    if (teasers.length) items[nearSide] = tease(0);
    if (teasers.length > 1) items[farSide] = tease(1);
    // Sprinkle a few more through the slow crawl so it keeps teasing on the way in.
    for (let i = TARGET_AT - 3, k = 2; i > TARGET_AT - 16 && teasers.length; i -= 3, k++) items[i] = tease(k);
    // Don't show the drawn ball anywhere else near the stop.
    for (let i = TARGET_AT - 5; i <= TARGET_AT + 5; i++) if (i !== TARGET_AT && items[i] === r.target) items[i] = filler();
    // Never the same ball twice in a row (it gives the game away), where the pool allows it.
    if (pool.length > 2) {
      for (let i = 1; i < STRIP_LEN; i++) {
        // Left to right, so each ball only has to differ from the one before (and from the drawn ball ahead).
        const clash = items[i] === items[i - 1] || (i + 1 === TARGET_AT && items[i] === r.target);
        if (i === TARGET_AT || !clash) continue;
        const near = (n: number) =>
          n === items[i - 1] || (i + 1 === TARGET_AT && n === r.target) || (Math.abs(i - TARGET_AT) <= 5 && n === r.target);
        const swap = [...teasers, ...others].find((n) => !near(n)) ?? others.find((n) => !near(n));
        if (swap !== undefined) items[i] = swap;
      }
    }
    return items;
  }

  /** Spin the reel and resolve once it has settled on the target (before the reveal). */
  run(r: ReelRun): Promise<void> {
    cancelAnimationFrame(this.raf);
    const edgeMode = r.hot.size > 0;
    const edge: 'entry' | 'far' = Math.random() < 0.5 ? 'entry' : 'far';
    const items = this.buildStrip(r, edge);

    this.strip.innerHTML = items
      .map((n) => {
        const names = r.hot.get(n);
        const cls = ['rb', names ? 'hot' : r.mine.has(n) ? 'mine' : ''].join(' ');
        const tag = names ? `<span class="rb-tag">${esc(names.map((x) => (x === r.me ? 'You' : x)).join(', '))}</span>` : '';
        const letter = letterFor(r.mode, n);
        return `<div class="${cls}" style="--c:${ballColor(r.mode, n)}">${tag}<span class="rb-ball">${letter ? `<i>${letter}</i>` : ''}<b>${n}</b></span></div>`;
      })
      .join('');
    this.cells = [...this.strip.children] as HTMLElement[];
    this.callout.innerHTML = edgeMode ? Reel.callout(r.hot, r.me) : '';
    this.root.classList.toggle('edge', edgeMode);
    this.root.classList.remove('done', 'shake', 'out');
    this.root.classList.add('on');

    const cell = this.cells[0].getBoundingClientRect().width || 120;
    const centre = this.root.getBoundingClientRect().width / 2;
    // Where on the target cell the marker finally rests: just past the one before, or nearly onto the next.
    const rest = edge === 'entry' ? rand(0.07, 0.2) : rand(0.8, 0.93);
    // Sometimes it tips over onto the next ball, then rocks back.
    const teeter = edge === 'far' && Math.random() < 0.6 ? rand(1.03, 1.1) : 0;
    const startPos = rand(1.5, 2.5) * cell;
    const endPos = (TARGET_AT + rest) * cell;
    const overPos = (TARGET_AT + (teeter || rest)) * cell;
    // Ease-out cubic: the last ball takes about 2s (2.5s when someone's on the edge).
    const spinMs = edgeMode ? 9000 : 6500;
    const power = edgeMode ? 3.2 : 3;
    const place = (pos: number) => (this.strip.style.transform = `translate3d(${centre - pos}px,0,0)`);
    place(startPos);

    if (edgeMode) setTimeout(() => this.sfx.drumroll(3.6), spinMs - 3800);
    this.sfx.whoosh(0.8);

    let lastIdx = -1;
    let lastTick = 0;
    const onMove = (pos: number, speed: number) => {
      const idx = Math.floor(pos / cell);
      if (idx !== lastIdx) {
        this.cells[lastIdx]?.classList.remove('under');
        this.cells[idx]?.classList.add('under');
        const now = performance.now();
        if (now - lastTick > 28) {
          this.sfx.tick(Math.min(1, speed / 3));
          lastTick = now;
        }
        lastIdx = idx;
      }
    };

    return new Promise((resolve) => {
      const t0 = performance.now();
      let prev = startPos;
      const spin = (now: number) => {
        const u = Math.min(1, (now - t0) / spinMs);
        const pos = startPos + (overPos - startPos) * (1 - Math.pow(1 - u, power));
        place(pos);
        onMove(pos, Math.abs(pos - prev) / cell);
        prev = pos;
        if (u < 1) return (this.raf = requestAnimationFrame(spin));
        if (!teeter) return finish();
        // Tipped onto the next ball... hold a beat, then roll back.
        if (edgeMode) this.root.classList.add('shake');
        setTimeout(() => {
          const t1 = performance.now();
          const back = (now2: number) => {
            const v = Math.min(1, (now2 - t1) / 520);
            const e = v < 0.5 ? 2 * v * v : 1 - Math.pow(-2 * v + 2, 2) / 2;
            const pos2 = overPos + (endPos - overPos) * e;
            place(pos2);
            onMove(pos2, 0.2);
            if (v < 1) this.raf = requestAnimationFrame(back);
            else finish();
          };
          this.raf = requestAnimationFrame(back);
        }, 260);
      };
      const finish = () => {
        this.cells.forEach((c) => c.classList.remove('under'));
        this.cells[TARGET_AT].classList.add('win');
        this.root.classList.add('done');
        // A near-miss on a number that mattered: shake the reel.
        const nearMiss = r.hot.has(items[TARGET_AT - 1]) || r.hot.has(items[TARGET_AT + 1]);
        if (edgeMode && (r.hot.has(r.target) || nearMiss)) this.root.classList.add('shake');
        if (r.hot.has(r.target)) {
          const names = r.hot.get(r.target)!;
          this.callout.innerHTML = names.includes(r.me ?? '')
            ? "That's yours! Dab it and shout bingo!"
            : `${esc(names.join(' and '))}, check your card!`;
        }
        resolve();
      };
      this.raf = requestAnimationFrame(spin);
    });
  }

  /** Screen position of the marker, for the confetti burst. */
  markerPoint() {
    const r = this.root.querySelector('.reel-window')!.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }

  hide() {
    this.root.classList.add('out');
    setTimeout(() => this.root.classList.remove('on', 'out', 'done', 'edge', 'shake'), 450);
  }
}
