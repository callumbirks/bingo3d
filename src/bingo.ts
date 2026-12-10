// Pure bingo rules: modes, ball labels/colours, traditional calls, seeded cards, card checking.

export type Mode = 75 | 90;

const LETTERS = 'BINGO';

export function letterFor(mode: Mode, n: number): string {
  return mode === 75 ? LETTERS[Math.floor((n - 1) / 15)] : '';
}

export function labelFor(mode: Mode, n: number): string {
  return mode === 75 ? `${letterFor(mode, n)}-${n}` : `${n}`;
}

const COLORS_75 = ['#2c6be0', '#e23b3b', '#f4f1ea', '#2eaa52', '#f5a623'];
const COLORS_90 = ['#e23b3b', '#f5a623', '#f2d22e', '#2eaa52', '#1fb5b0', '#2c6be0', '#7b4ae2', '#e04aa8', '#f4f1ea'];

export function ballColor(mode: Mode, n: number): string {
  if (mode === 75) return COLORS_75[Math.floor((n - 1) / 15)];
  return COLORS_90[Math.min(8, Math.floor(n / 10))];
}

/** Traditional (UK-style) bingo calls. */
export const NICKNAMES: Record<number, string> = {
  1: "Kelly's eye", 2: 'One little duck', 3: 'Cup of tea', 4: 'Knock at the door', 5: 'Man alive',
  6: 'Half a dozen', 7: 'Lucky seven', 8: 'Garden gate', 9: "Doctor's orders", 10: 'Cock and hen',
  11: 'Legs eleven', 12: 'One dozen', 13: 'Unlucky for some', 14: "Valentine's Day", 15: 'Young and keen',
  16: 'Sweet sixteen', 17: 'Dancing queen', 18: 'Coming of age', 19: 'Goodbye teens', 20: 'One score',
  21: 'Key of the door', 22: 'Two little ducks', 23: 'Thee and me', 24: 'Two dozen', 25: 'Duck and dive',
  26: 'Pick and mix', 27: 'Gateway to heaven', 28: 'Overweight', 29: 'Rise and shine', 30: 'Dirty Gertie',
  31: 'Get up and run', 32: 'Buckle my shoe', 33: 'All the threes', 34: 'Ask for more', 35: 'Jump and jive',
  36: 'Three dozen', 37: 'More than eleven', 38: 'Christmas cake', 39: 'Steps', 40: 'Naughty forty',
  41: 'Time for fun', 42: 'Winnie the Pooh', 43: 'Down on your knees', 44: 'Droopy drawers', 45: 'Halfway there',
  46: 'Up to tricks', 47: 'Four and seven', 48: 'Four dozen', 49: 'Rise and shine again', 50: 'Half a century',
  51: 'Tweak of the thumb', 52: 'Deck of cards', 53: 'Stuck in the tree', 54: 'Clean the floor', 55: 'Snakes alive',
  56: 'Was she worth it?', 57: 'Heinz varieties', 58: 'Make them wait', 59: 'Brighton line', 60: 'Five dozen',
  61: "Baker's bun", 62: 'Tickety-boo', 63: 'Tickle me', 64: 'Red raw', 65: 'Old age pension',
  66: 'Clickety click', 67: 'Stairway to heaven', 68: 'Saving grace', 69: 'Either way up', 70: 'Three score and ten',
  71: 'Bang on the drum', 72: 'Six dozen', 73: 'Queen bee', 74: 'Candy store', 75: 'Strive and strive',
  76: 'Trombones', 77: 'Sunset strip', 78: "Heaven's gate", 79: 'One more time', 80: 'Eight and blank',
  81: 'Stop and run', 82: 'Straight on through', 83: 'Time for tea', 84: 'Seven dozen', 85: 'Staying alive',
  86: 'Between the sticks', 87: 'Torquay in Devon', 88: 'Two fat ladies', 89: 'Nearly there', 90: 'Top of the shop',
};

/** What the caller says: the nickname (optional) and the number. No letters. */
export function spokenCall(n: number, withNickname: boolean): string {
  return withNickname ? `${NICKNAMES[n]}... ${n}.` : `${n}.`;
}

// ---------- seeded randomness ----------

function hashString(s: string): number {
  let h = 1779033703 ^ s.length;
  for (let i = 0; i < s.length; i++) {
    h = Math.imul(h ^ s.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  h = Math.imul(h ^ (h >>> 16), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return (h ^ (h >>> 16)) >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pickDistinct(rng: () => number, lo: number, hi: number, count: number): number[] {
  const pool: number[] = [];
  for (let i = lo; i <= hi; i++) pool.push(i);
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, count).sort((a, b) => a - b);
}

export function randomDeckCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  let s = '';
  for (let i = 0; i < 4; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}

// ---------- cards ----------

/** grid[row][col]; null = FREE (75) or blank (90). */
export interface Card {
  mode: Mode;
  deck: string;
  id: number;
  grid: (number | null)[][];
}

export function makeCard(mode: Mode, deck: string, id: number): Card {
  const rng = mulberry32(hashString(`${deck}|${mode}|${id}`));
  if (mode === 75) {
    const cols = [0, 1, 2, 3, 4].map((c) => pickDistinct(rng, c * 15 + 1, c * 15 + 15, 5));
    const grid: (number | null)[][] = [];
    for (let r = 0; r < 5; r++) grid.push(cols.map((col, c) => (r === 2 && c === 2 ? null : col[r])));
    return { mode, deck, id, grid };
  }
  // 90-ball ticket: 3 rows x 9 columns, 5 numbers per row, every column used.
  let mask: boolean[][];
  for (;;) {
    mask = [0, 1, 2].map(() => {
      const cols = pickDistinct(rng, 0, 8, 5);
      return Array.from({ length: 9 }, (_, c) => cols.includes(c));
    });
    let ok = true;
    for (let c = 0; c < 9; c++) if (!mask[0][c] && !mask[1][c] && !mask[2][c]) ok = false;
    if (ok) break;
  }
  const grid: (number | null)[][] = [[], [], []].map(() => Array(9).fill(null));
  for (let c = 0; c < 9; c++) {
    const lo = c === 0 ? 1 : c * 10;
    const hi = c === 8 ? 90 : c * 10 + 9;
    const rows = [0, 1, 2].filter((r) => mask[r][c]);
    const nums = pickDistinct(rng, lo, hi, rows.length);
    rows.forEach((r, i) => (grid[r][c] = nums[i]));
  }
  return { mode, deck, id, grid };
}

export interface PatternResult {
  name: string;
  achieved: boolean;
}

export function checkCard(card: Card, called: Set<number>): PatternResult[] {
  const hit = (v: number | null) => v === null || called.has(v);
  const g = card.grid;
  if (card.mode === 75) {
    const lines: (number | null)[][] = [];
    for (let i = 0; i < 5; i++) {
      lines.push(g[i]);
      lines.push(g.map((row) => row[i]));
    }
    lines.push(g.map((row, i) => row[i]));
    lines.push(g.map((row, i) => row[4 - i]));
    const anyLine = lines.some((l) => l.every(hit));
    const corners = [g[0][0], g[0][4], g[4][0], g[4][4]].every(hit);
    const full = g.every((row) => row.every(hit));
    return [
      { name: 'Line', achieved: anyLine },
      { name: 'Four corners', achieved: corners },
      { name: 'Full house', achieved: full },
    ];
  }
  const rowsDone = g.filter((row) => row.every(hit)).length;
  return [
    { name: 'One line', achieved: rowsDone >= 1 },
    { name: 'Two lines', achieved: rowsDone >= 2 },
    { name: 'Full house', achieved: rowsDone === 3 },
  ];
}

/** How a pattern reads in a sentence: "Sam has a full house". */
export function patternPhrase(pattern: string): string {
  const p = pattern.toLowerCase();
  return p === 'line' || p === 'one line' || p === 'full house' ? `a ${p.replace('one ', '')}` : p;
}

/** How many more dabs a card needs to complete a pattern (0 = it's complete). */
export function dabsToGo(mode: Mode, grid: (number | null)[][], marked: Set<number>, pattern: string): number {
  const left = (cells: (number | null)[]) => cells.filter((v) => v !== null && !marked.has(v)).length;
  const all = grid.flat();
  if (pattern === 'Full house') return left(all);
  if (mode === 75) {
    if (pattern === 'Four corners') return left([grid[0][0], grid[0][4], grid[4][0], grid[4][4]]);
    const lines: (number | null)[][] = [];
    for (let i = 0; i < 5; i++) {
      lines.push(grid[i]);
      lines.push(grid.map((row) => row[i]));
    }
    lines.push(grid.map((row, i) => row[i]));
    lines.push(grid.map((row, i) => row[4 - i]));
    return Math.min(...lines.map(left));
  }
  const rows = grid.map(left).sort((a, b) => a - b);
  return pattern === 'Two lines' ? rows[0] + rows[1] : rows[0];
}

/**
 * Numbers that would complete the pattern for this card if drawn next, judged on the
 * numbers already called (not on dabs). Empty if the card has already won or is further away.
 */
export function winningNumbers(mode: Mode, grid: (number | null)[][], called: Set<number>, pattern: string): number[] {
  if (dabsToGo(mode, grid, called, pattern) !== 1) return [];
  const out: number[] = [];
  for (const n of grid.flat()) {
    if (n === null || called.has(n)) continue;
    if (dabsToGo(mode, grid, new Set([...called, n]), pattern) === 0) out.push(n);
  }
  return out;
}

export function patternNames(mode: Mode): string[] {
  return mode === 75 ? ['Line', 'Four corners', 'Full house'] : ['One line', 'Two lines', 'Full house'];
}

// ---------- player-chosen cards ----------

export const CARD_SIZE: Record<Mode, number> = { 75: 24, 90: 15 };

/** Column index of a number: B/I/N/G/O (75) or tens (90). */
export function columnOf(mode: Mode, n: number): number {
  return mode === 75 ? Math.floor((n - 1) / 15) : Math.min(8, Math.floor(n / 10));
}

export function columnRange(mode: Mode, c: number): [number, number] {
  if (mode === 75) return [c * 15 + 1, c * 15 + 15];
  return [c === 0 ? 1 : c * 10, c === 8 ? 90 : c * 10 + 9];
}

export function columnCapacity(mode: Mode, c: number): number {
  return mode === 75 ? (c === 2 ? 4 : 5) : 3;
}

export const columnCount = (mode: Mode) => (mode === 75 ? 5 : 9);

function counts(mode: Mode, nums: number[]): number[] {
  const c = Array(columnCount(mode)).fill(0);
  for (const n of nums) c[columnOf(mode, n)]++;
  return c;
}

/** Error message, or null if these picks could still become a valid card. */
export function validatePicks(mode: Mode, picks: number[]): string | null {
  if (!Array.isArray(picks)) return 'Bad numbers';
  if (new Set(picks).size !== picks.length) return 'Duplicate numbers';
  if (picks.some((n) => !Number.isInteger(n) || n < 1 || n > mode)) return 'Number out of range';
  if (picks.length > CARD_SIZE[mode]) return 'Too many numbers';
  const c = counts(mode, picks);
  if (c.some((k, i) => k > columnCapacity(mode, i))) return 'Too many numbers in one column';
  return null;
}

/** A 90-ball ticket needs a 3x9 layout with 5 per row: possible iff these hold (Gale–Ryser). */
function feasible90(c: number[]): boolean {
  const total = c.reduce((a, b) => a + b, 0);
  return total === 15 && c.every((k) => k <= 3) && c.filter((k) => k > 0).length >= 5 &&
    c.reduce((a, k) => a + Math.min(k, 2), 0) >= 10;
}

/** Complete a partial pick list with random numbers. */
export function fillRandom(mode: Mode, picks: number[], rng: () => number = Math.random): number[] {
  const rand = (lo: number, hi: number) => lo + Math.floor(rng() * (hi - lo + 1));
  for (let attempt = 0; attempt < 200; attempt++) {
    const nums = [...picks];
    const used = new Set(nums);
    const c = counts(mode, nums);
    const add = (col: number) => {
      const [lo, hi] = columnRange(mode, col);
      for (;;) {
        const n = rand(lo, hi);
        if (!used.has(n)) { used.add(n); nums.push(n); c[col]++; return; }
      }
    };
    if (mode === 75) {
      for (let col = 0; col < 5; col++) while (c[col] < columnCapacity(75, col)) add(col);
      return nums.sort((a, b) => a - b);
    }
    // 90: one in every empty column first (traditional tickets use all nine), then anywhere.
    const empty = c.map((k, i) => (k === 0 ? i : -1)).filter((i) => i >= 0).sort(() => rng() - 0.5);
    for (const col of empty) if (nums.length < 15) add(col);
    while (nums.length < 15) {
      const open = c.map((k, i) => (k < 3 ? i : -1)).filter((i) => i >= 0);
      add(open[Math.floor(rng() * open.length)]);
    }
    if (feasible90(c)) return nums.sort((a, b) => a - b);
  }
  return picks;
}

/** Build a card from a complete list of numbers, or return an error message. */
export function cardFromNumbers(mode: Mode, nums: number[], deck = '', id = 0, rng: () => number = Math.random): Card | string {
  const err = validatePicks(mode, nums);
  if (err) return err;
  if (nums.length !== CARD_SIZE[mode]) return `A card needs ${CARD_SIZE[mode]} numbers`;
  const cols: number[][] = Array.from({ length: columnCount(mode) }, () => []);
  for (const n of [...nums].sort((a, b) => a - b)) cols[columnOf(mode, n)].push(n);
  if (mode === 75) {
    const grid: (number | null)[][] = [];
    for (let r = 0; r < 5; r++) {
      grid.push(cols.map((col, c) => (c === 2 ? (r === 2 ? null : col[r < 2 ? r : r - 1]) : col[r])));
    }
    return { mode, deck, id, grid };
  }
  const c = cols.map((col) => col.length);
  if (!feasible90(c)) return 'Those numbers can’t fit on a ticket (each row needs 5)';
  // Fill columns (most numbers first) into the rows with the most room left.
  const room = [5, 5, 5];
  const grid: (number | null)[][] = [0, 1, 2].map(() => Array(9).fill(null));
  const order = [...Array(9).keys()].sort((a, b) => c[b] - c[a] || rng() - 0.5);
  for (const col of order) {
    const rows = [0, 1, 2].sort((a, b) => room[b] - room[a] || rng() - 0.5).slice(0, c[col]).sort((a, b) => a - b);
    if (rows.some((r) => room[r] <= 0)) return 'Those numbers can’t fit on a ticket';
    rows.forEach((r, i) => { grid[r][col] = cols[col][i]; room[r]--; });
  }
  return { mode, deck, id, grid };
}

/** Numbers on a card (excluding FREE/blank). */
export function cardNumbers(card: Card): number[] {
  return card.grid.flat().filter((v): v is number => v !== null);
}
