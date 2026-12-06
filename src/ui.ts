import { ballColor, labelFor, letterFor, NICKNAMES, makeCard, checkCard, type Card, type Mode } from './bingo';

export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

function textColorFor(bg: string): string {
  const v = parseInt(bg.slice(1), 16);
  const lum = 0.299 * ((v >> 16) & 255) + 0.587 * ((v >> 8) & 255) + 0.114 * (v & 255);
  return lum > 150 ? 'dark-text' : 'light-text';
}

export function buildBoard(mode: Mode) {
  const board = $('board');
  board.innerHTML = '';
  if (mode === 75) {
    for (let r = 0; r < 5; r++) {
      const row = document.createElement('div');
      row.className = 'brow';
      const h = document.createElement('div');
      h.className = 'bh';
      h.textContent = 'BINGO'[r];
      h.style.background = ballColor(75, r * 15 + 1);
      if (r === 2) h.style.color = '#222';
      row.appendChild(h);
      for (let n = r * 15 + 1; n <= r * 15 + 15; n++) row.appendChild(cell(mode, n));
      board.appendChild(row);
    }
  } else {
    for (let r = 0; r < 9; r++) {
      const row = document.createElement('div');
      row.className = 'brow';
      const lo = r === 0 ? 1 : r * 10;
      const hi = r === 8 ? 90 : r * 10 + 9;
      for (let n = lo; n <= hi; n++) row.appendChild(cell(mode, n));
      board.appendChild(row);
    }
  }
  $('total').textContent = String(mode);
  $('mode-label').textContent = `${mode}-ball`;
}

function cell(mode: Mode, n: number) {
  const c = document.createElement('div');
  c.className = 'cell';
  c.id = `cell-${n}`;
  c.textContent = String(n);
  const col = ballColor(mode, n);
  c.style.setProperty('--c', col);
  c.classList.add(textColorFor(col));
  return c;
}

export function markBoard(called: number[]) {
  document.querySelectorAll('#board .cell').forEach((c) => c.classList.remove('called', 'last'));
  called.forEach((n, i) => {
    const c = document.getElementById(`cell-${n}`);
    if (!c) return;
    c.classList.add('called');
    if (i === called.length - 1) c.classList.add('last');
  });
  $('count').textContent = String(called.length);
}

export function setCurrent(mode: Mode, called: number[], showNick: boolean) {
  const el = $('current');
  const n = called[called.length - 1];
  if (n === undefined) {
    el.classList.add('hidden');
    return;
  }
  el.classList.remove('hidden');
  $('cur-ball').style.setProperty('--ballc', ballColor(mode, n));
  $('cur-letter').textContent = letterFor(mode, n);
  $('cur-num').textContent = String(n);
  $('cur-nick').textContent = showNick ? NICKNAMES[n] : '';
  const recent = $('recent');
  recent.innerHTML = '';
  called
    .slice(-6, -1)
    .reverse()
    .forEach((m) => {
      const s = document.createElement('span');
      s.textContent = String(m);
      s.style.setProperty('--c', ballColor(mode, m));
      recent.appendChild(s);
    });
}

export function showReveal(mode: Mode, n: number, showNick: boolean) {
  const el = $('reveal');
  $('reveal-num').textContent = labelFor(mode, n);
  $('reveal-nick').textContent = showNick ? `“${NICKNAMES[n]}”` : '';
  el.style.setProperty('--rc', ballColor(mode, n));
  el.classList.remove('hide');
  void el.offsetWidth;
  el.classList.add('show');
}

export function hideReveal() {
  const el = $('reveal');
  if (!el.classList.contains('show')) return;
  el.classList.remove('show');
  el.classList.add('hide');
}

export function flash() {
  const f = $('flash');
  f.classList.remove('go');
  void f.offsetWidth;
  f.classList.add('go');
}

export function bingoBanner(sub: string) {
  const b = $('bingo-banner');
  $('bingo-sub').textContent = sub;
  b.classList.remove('show');
  void b.offsetWidth;
  b.classList.add('show');
}

let toastTimer = 0;
export function toast(msg: string) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => t.classList.remove('show'), 2600);
}

export function cardHTML(card: Card, called?: Set<number>): string {
  const head =
    card.mode === 75
      ? `<tr>${[...'BINGO'].map((l, i) => `<th style="background:${ballColor(75, i * 15 + 1)};${i === 2 ? 'color:#222' : ''}">${l}</th>`).join('')}</tr>`
      : '';
  const rows = card.grid
    .map(
      (row) =>
        `<tr>${row
          .map((v) => {
            if (v === null) return card.mode === 75 ? `<td class="free${called ? ' hit' : ''}">FREE</td>` : '<td class="blank"></td>';
            return `<td class="${called?.has(v) ? 'hit' : ''}">${v}</td>`;
          })
          .join('')}</tr>`,
    )
    .join('');
  return `<div class="card ${card.mode === 90 ? 'c90' : ''}"><table>${head}${rows}</table>
    <div class="card-foot"><span>Deck ${card.deck}</span><span>${card.mode}-ball</span><span>Card #${card.id}</span></div></div>`;
}

export function printCards(mode: Mode, deck: string, from: number, count: number) {
  const area = $('print-area');
  let html = '';
  for (let i = 0; i < count; i++) html += cardHTML(makeCard(mode, deck, from + i));
  area.innerHTML = html;
  setTimeout(() => window.print(), 50);
}

export { patternNames } from './bingo';

/** Render the result of checking a card against the pattern being played for ('Any' = any pattern). */
export function renderCheck(mode: Mode, deck: string, id: number, called: Set<number>, target: string): string | null {
  const card = makeCard(mode, deck, id);
  const results = checkCard(card, called);
  const achieved = results.filter((r) => r.achieved).map((r) => r.name);
  const win = target === 'Any' ? (achieved[achieved.length - 1] ?? null) : achieved.includes(target) ? target : null;
  const verdict = win
    ? `<div class="verdict win">BINGO! ${win}</div>`
    : `<div class="verdict">Not yet…${achieved.length ? ` <small>(has ${achieved.join(', ')})</small>` : ''}</div>`;
  $('check-result').innerHTML = `${verdict}${cardHTML(card, called)}
    <div class="patterns">${results.map((r) => `<span class="${r.achieved ? 'ok' : ''}">${r.achieved ? '✔' : '✗'} ${r.name}</span>`).join('')}</div>`;
  return win;
}
