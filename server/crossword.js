// 毎日のクロスワード。日付から決まった盤面を作り、解いた途中経過と連続日数を保存する。
// 答えはサーバー側だけが持ち、画面には升目とカギだけを渡す。

import { WORDS } from './crossword-words.js';
import { toKatakana } from './exercises.js';
import { localDate } from './menu.js';

const SMALL = { ァ: 'ア', ィ: 'イ', ゥ: 'ウ', ェ: 'エ', ォ: 'オ', ッ: 'ツ', ャ: 'ヤ', ュ: 'ユ', ョ: 'ヨ', ヮ: 'ワ', ヵ: 'カ', ヶ: 'ケ' };

// ひらがな→カタカナ、小さい字→大きい字（クロスワードの決まり）。カナと長音以外は捨てる。
export function normalizeKana(s) {
  return [...toKatakana(String(s ?? ''))]
    .map((c) => SMALL[c] ?? c)
    .filter((c) => /[\u30A1-\u30FAー]/.test(c))
    .join('');
}

// 日付の文字列から同じ乱数列を作る（同じ日なら何度作っても同じ盤面）
function rng(seedText) {
  let h = 1779033703 ^ seedText.length;
  for (const c of seedText) {
    h = Math.imul(h ^ c.charCodeAt(0), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(list, rand) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const DIRS = { across: [0, 1], down: [1, 0] };

// 一回分の組み立て。言葉を1つずつ、既にある字と交差する場所に置いていく。
function build(pool, rand, { maxSize, target }) {
  const cells = new Map(); // "r,c" → { ch, across, down }
  const placed = [];
  const bounds = { r0: 0, r1: -1, c0: 0, c1: -1 };
  const key = (r, c) => `${r},${c}`;

  const fits = (word, r, c, dir) => {
    const [dr, dc] = DIRS[dir];
    const len = word.length;
    const r0 = Math.min(bounds.r0, r), r1 = Math.max(bounds.r1, r + dr * (len - 1));
    const c0 = Math.min(bounds.c0, c), c1 = Math.max(bounds.c1, c + dc * (len - 1));
    if (r1 - r0 + 1 > maxSize || c1 - c0 + 1 > maxSize) return -1;
    if (cells.has(key(r - dr, c - dc)) || cells.has(key(r + dr * len, c + dc * len))) return -1;
    let crossings = 0;
    for (let i = 0; i < len; i++) {
      const rr = r + dr * i, cc = c + dc * i;
      const cell = cells.get(key(rr, cc));
      if (cell) {
        if (cell.ch !== word[i] || cell[dir]) return -1;
        crossings++;
      } else if (cells.has(key(rr + dc, cc + dr)) || cells.has(key(rr - dc, cc - dr))) {
        return -1; // 横に並ぶ字とくっついて、意図しない言葉ができてしまう
      }
    }
    return crossings;
  };

  const put = (entry) => {
    const [dr, dc] = DIRS[entry.dir];
    for (let i = 0; i < entry.answer.length; i++) {
      const r = entry.row + dr * i, c = entry.col + dc * i;
      const k = key(r, c);
      const cell = cells.get(k) ?? { ch: entry.answer[i] };
      cell[entry.dir] = true;
      cells.set(k, cell);
      bounds.r0 = Math.min(bounds.r0, r); bounds.r1 = Math.max(bounds.r1, r);
      bounds.c0 = Math.min(bounds.c0, c); bounds.c1 = Math.max(bounds.c1, c);
    }
    placed.push(entry);
  };

  const first = pool.find((w) => w.answer.length >= 5 && w.answer.length <= 7) ?? pool[0];
  put({ ...first, row: 0, col: 0, dir: rand() < 0.5 ? 'across' : 'down' });
  const used = new Set([first.answer]);

  for (let pass = 0; pass < 2 && placed.length < target; pass++) {
    for (const w of pool) {
      if (placed.length >= target) break;
      if (used.has(w.answer)) continue;
      let best = null;
      for (const [k, cell] of cells) {
        const [r, c] = k.split(',').map(Number);
        for (let i = 0; i < w.answer.length; i++) {
          if (w.answer[i] !== cell.ch) continue;
          for (const dir of ['across', 'down']) {
            if (cell[dir]) continue;
            const [dr, dc] = DIRS[dir];
            const row = r - dr * i, col = c - dc * i;
            const crossings = fits(w.answer, row, col, dir);
            if (crossings < 1) continue;
            const score = crossings * 10 + rand() * 5;
            if (!best || score > best.score) best = { ...w, row, col, dir, score };
          }
        }
      }
      if (best) {
        delete best.score;
        put(best);
        used.add(w.answer);
      }
    }
  }

  const crossings = [...cells.values()].filter((c) => c.across && c.down).length;
  return { placed, bounds, crossings };
}

// 日付からその日の盤面を作る。何通りか組んで、言葉が多く交差の多いものを選ぶ。
export function generateCrossword(date, { words = WORDS, avoid = [], maxSize = 11, target = 14, tries = 24 } = {}) {
  const seen = new Set();
  let pool = [];
  for (const [raw, clue] of words) {
    const answer = normalizeKana(raw);
    if (answer.length < 2 || answer.length > maxSize || seen.has(answer)) continue;
    seen.add(answer);
    pool.push({ answer, clue });
  }
  // 最近出た言葉はなるべく避ける（言葉が足りなくなるなら避けない）
  const avoidSet = new Set(avoid.map(normalizeKana));
  const fresh = pool.filter((w) => !avoidSet.has(w.answer));
  if (fresh.length >= 60) pool = fresh;

  const rand = rng(`crossword:${date}`);
  let best = null;
  for (let t = 0; t < tries; t++) {
    // 長い言葉を少し先に試すと、交差しやすい骨組みができる
    const order = shuffle(pool, rand).sort((a, b) => (b.answer.length > 4) - (a.answer.length > 4));
    const result = build(order, rand, { maxSize, target });
    const area = (result.bounds.r1 - result.bounds.r0 + 1) * (result.bounds.c1 - result.bounds.c0 + 1);
    const score = result.placed.length * 100 + result.crossings * 20 - area;
    if (!best || score > best.score) best = { ...result, score };
  }
  return finish(date, best);
}

// 盤面を左上に詰め、番号を振る
function finish(date, { placed, bounds }) {
  const rows = bounds.r1 - bounds.r0 + 1;
  const cols = bounds.c1 - bounds.c0 + 1;
  const solution = Array.from({ length: rows }, () => Array(cols).fill(null));
  const entries = placed.map((e) => ({ ...e, row: e.row - bounds.r0, col: e.col - bounds.c0 }));
  for (const e of entries) {
    const [dr, dc] = DIRS[e.dir];
    for (let i = 0; i < e.answer.length; i++) solution[e.row + dr * i][e.col + dc * i] = e.answer[i];
  }
  const starts = [...new Set(entries.map((e) => e.row * cols + e.col))].sort((a, b) => a - b);
  for (const e of entries) e.n = starts.indexOf(e.row * cols + e.col) + 1;
  entries.sort((a, b) => (a.dir === b.dir ? a.n - b.n : a.dir === 'across' ? -1 : 1));
  return { date, rows, cols, solution, entries };
}

// ---------- 保存・答え合わせ ----------

function emptyFilled(puzzle) {
  return puzzle.solution.map((row) => row.map(() => ''));
}

function load(db, date) {
  const row = db.prepare('SELECT * FROM crosswords WHERE date = ?').get(date);
  if (!row) return null;
  return { puzzle: JSON.parse(row.json), filled: JSON.parse(row.filled), solvedAt: row.solved_at, revealed: !!row.revealed };
}

// 画面が開いたまま日付をまたいでも、開いていた日の盤面に書く
function target(db, date, now) {
  return { date: date && load(db, date) ? date : localDate(now) };
}

function ensure(db, date, now) {
  const saved = load(db, date);
  if (saved) return saved;
  const recent = db.prepare('SELECT json FROM crosswords WHERE date < ? ORDER BY date DESC LIMIT 14').all(date);
  const avoid = recent.flatMap((r) => JSON.parse(r.json).entries.map((e) => e.answer));
  const puzzle = generateCrossword(date, { avoid });
  const filled = emptyFilled(puzzle);
  db.prepare('INSERT INTO crosswords (date, json, filled, created_at) VALUES (?, ?, ?, ?)')
    .run(date, JSON.stringify(puzzle), JSON.stringify(filled), now.toISOString());
  return { puzzle, filled, solvedAt: null, revealed: false };
}

// 自力で解いた日が今日（まだなら昨日）から何日続いているか
export function crosswordStreak(db, now = new Date()) {
  const solved = new Set(db.prepare('SELECT date FROM crosswords WHERE solved_at IS NOT NULL AND revealed = 0').all().map((r) => r.date));
  const d = new Date(now);
  if (!solved.has(localDate(d))) d.setDate(d.getDate() - 1);
  let n = 0;
  while (solved.has(localDate(d))) { n++; d.setDate(d.getDate() - 1); }
  return n;
}

// 画面に渡す形（答えは解き終わるか「答えを見る」まで渡さない）
function view(db, saved, now) {
  const { puzzle, filled, solvedAt, revealed } = saved;
  const done = !!solvedAt || revealed;
  return {
    date: puzzle.date,
    rows: puzzle.rows,
    cols: puzzle.cols,
    blocks: puzzle.solution.map((row) => row.map((ch) => ch === null)),
    entries: puzzle.entries.map(({ n, dir, row, col, answer, clue }) => ({ n, dir, row, col, len: answer.length, clue })),
    filled,
    solvedAt,
    revealed,
    solution: done ? puzzle.solution : undefined,
    streak: crosswordStreak(db, now),
  };
}

export function getCrossword(db, { now = new Date() } = {}) {
  return view(db, ensure(db, localDate(now), now), now);
}

// 入力を保存する。全部埋まって正しければ解けたことにする。
export function saveCrossword(db, { date, filled, now = new Date() }) {
  ({ date } = target(db, date, now));
  const saved = ensure(db, date, now);
  if (saved.solvedAt || saved.revealed) return view(db, saved, now);
  const { solution } = saved.puzzle;
  saved.filled = solution.map((row, r) => row.map((ch, c) => (ch === null ? '' : normalizeKana(filled?.[r]?.[c]).slice(0, 1))));
  const correct = solution.every((row, r) => row.every((ch, c) => ch === null || saved.filled[r][c] === ch));
  if (correct) saved.solvedAt = now.toISOString();
  db.prepare('UPDATE crosswords SET filled = ?, solved_at = ? WHERE date = ?')
    .run(JSON.stringify(saved.filled), saved.solvedAt, date);
  return view(db, saved, now);
}

// 答え合わせ：埋めたマスのうち間違っている位置を返す
export function checkCrossword(db, { date, now = new Date() } = {}) {
  const saved = ensure(db, target(db, date, now).date, now);
  const wrong = [];
  saved.puzzle.solution.forEach((row, r) => row.forEach((ch, c) => {
    const v = saved.filled[r][c];
    if (ch !== null && v && v !== ch) wrong.push([r, c]);
  }));
  return { wrong };
}

// あきらめて答えを見る（連続記録には数えない）
export function revealCrossword(db, { date, now = new Date() } = {}) {
  ({ date } = target(db, date, now));
  const saved = ensure(db, date, now);
  if (!saved.solvedAt) {
    saved.revealed = true;
    db.prepare('UPDATE crosswords SET revealed = 1 WHERE date = ?').run(date);
  }
  return view(db, saved, now);
}
