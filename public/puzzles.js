// 脳トレパズルの問題づくりと答え合わせ。画面（brain.js）とテストの両方から使う。
// DOM に触らない純粋な関数だけを置く。rng は 0〜1 を返す関数（テストでは固定の乱数を渡す）。

export const GAMES = [
  { id: 'calc', name: '計算', desc: '暗算で答える', rounds: 5, input: 'number', maxLevel: 10, words: ['計算', 'ケイサン', '暗算', 'アンザン'] },
  { id: 'seq', name: '数列', desc: '次に来る数は？', rounds: 4, input: 'number', maxLevel: 8, words: ['数列', 'スウレツ'] },
  { id: 'memory', name: '数字記憶', desc: '一瞬だけ出る数字を覚える', rounds: 4, input: 'digits', maxLevel: 9, words: ['記憶', 'キオク', '覚エ', 'オボエ'] },
  { id: 'stroop', name: '色ことば', desc: '文字の色を答える', rounds: 10, input: 'choice', maxLevel: 6, words: ['色', 'イロ', 'ストループ'] },
  { id: 'order', name: '重さくらべ', desc: 'ヒントから順番を推理', rounds: 3, input: 'choice', maxLevel: 8, words: ['重サ', 'オモサ', '推理', 'スイリ', 'クラベ'] },
  { id: 'schulte', name: '数字タッチ', desc: '1から順にすばやくタッチ', rounds: 1, input: 'grid', maxLevel: 8, words: ['タッチ'] },
  { id: 'lights', name: '反転パズル', desc: '押すと十字に反転。全部消す', rounds: 1, input: 'lights', maxLevel: 9, words: ['反転', 'ハンテン', 'ライト'] },
];

export const gameById = (id) => GAMES.find((g) => g.id === id);

const int = (rng, lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));
const pick = (rng, list) => list[Math.floor(rng() * list.length)];
function shuffle(rng, list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// 前回の結果から、次に遊ぶレベルを決める（全問正解で上げ、半分未満で下げる）
export function nextLevel(game, last) {
  if (!last) return 1;
  const g = gameById(game);
  let lv = last.level;
  if (last.total && last.correct >= last.total) lv += 1;
  else if (last.total && last.correct / last.total < 0.5) lv -= 1;
  return Math.min(Math.max(lv, 1), g?.maxLevel ?? 10);
}

// ---------- 問題づくり ----------

export function makeQuestion(game, level, rng = Math.random) {
  const make = { calc, seq, memory, stroop, order, schulte, lights }[game];
  if (!make) throw new Error(`unknown game: ${game}`);
  return { game, level, ...make(level, rng) };
}

const OP_SAY = { '+': 'たす', '−': 'ひく', '×': 'かける', '÷': 'わる' };
function expr(terms, ops) {
  return {
    text: terms.map((t, i) => (i ? ` ${ops[i - 1]} ${t}` : String(t))).join('') + ' = ?',
    say: terms.map((t, i) => (i ? `${OP_SAY[ops[i - 1]]}${t}` : String(t))).join('') + 'は？',
  };
}

function calc(level, rng) {
  let terms, ops;
  const addSub = (max, min = 1) => {
    const a = int(rng, min, max);
    const b = int(rng, min, max);
    return rng() < 0.5 ? [[a, b], ['+']] : [[Math.max(a, b), Math.min(a, b)], ['−']];
  };
  switch (Math.min(level, 10)) {
    case 1: [terms, ops] = addSub(9); break;
    case 2: [terms, ops] = addSub(30, 5); break;
    case 3: [terms, ops] = addSub(99, 11); break;
    case 4: terms = [int(rng, 2, 9), int(rng, 2, 9)]; ops = ['×']; break;
    case 5: terms = [int(rng, 12, 49), int(rng, 2, 9)]; ops = ['×']; break;
    case 6: {
      const a = int(rng, 20, 90);
      const b = int(rng, 11, 60);
      const c = int(rng, 11, Math.min(99, a + b - 1));
      terms = [a, b, c]; ops = ['+', '−'];
      break;
    }
    case 7: {
      const d = int(rng, 3, 9);
      const q = int(rng, 12, 60);
      terms = [d * q, d]; ops = ['÷'];
      break;
    }
    case 8: terms = [int(rng, 12, 29), int(rng, 12, 19)]; ops = ['×']; break;
    case 9: {
      const a = int(rng, 12, 39);
      const b = int(rng, 3, 9);
      terms = [a, b, int(rng, 11, 99)]; ops = ['×', rng() < 0.5 ? '+' : '−'];
      if (ops[1] === '−') terms[2] = Math.min(terms[2], a * b);
      break;
    }
    default: {
      terms = [int(rng, 3, 9), int(rng, 11, 25), int(rng, 3, 9), int(rng, 2, 9)];
      ops = ['×', '+', '×'];
    }
  }
  return { ...expr(terms, ops), answer: evaluate(terms, ops) };
}

// 掛け算・割り算を先に計算する
export function evaluate(terms, ops) {
  const vals = [terms[0]];
  const rest = [];
  ops.forEach((op, i) => {
    const t = terms[i + 1];
    if (op === '×') vals.push(vals.pop() * t);
    else if (op === '÷') vals.push(vals.pop() / t);
    else { rest.push(op); vals.push(t); }
  });
  return rest.reduce((acc, op, i) => (op === '+' ? acc + vals[i + 1] : acc - vals[i + 1]), vals[0]);
}

function seq(level, rng) {
  const kinds = [
    // [解放レベル, 作り方]
    [1, () => { const a = int(rng, 1, 20); const d = int(rng, 2, 9); return (i) => a + d * i; }],
    [2, () => { const a = int(rng, 60, 120); const d = int(rng, 3, 12); return (i) => a - d * i; }],
    [3, () => { const a = int(rng, 1, 5); const r = int(rng, 2, 3); return (i) => a * r ** i; }],
    [4, () => { const a = int(rng, 1, 10); const d = int(rng, 1, 3); return (i) => a + d * (i * (i + 1)) / 2; }],
    [4, () => {
      const a = int(rng, 1, 10); const b = int(rng, 20, 40); const d = int(rng, 2, 5); const e = int(rng, 2, 5);
      return (i) => (i % 2 === 0 ? a + d * (i / 2) : b - e * ((i - 1) / 2));
    }],
    [5, () => {
      const f = [int(rng, 1, 4), int(rng, 2, 6)];
      return (i) => { while (f.length <= i) f.push(f.at(-1) + f.at(-2)); return f[i]; };
    }],
    [6, () => { const s = int(rng, 1, 4); const c = int(rng, -2, 3); return (i) => (i + s) ** 2 + c; }],
    [6, () => { const a = int(rng, 1, 9); const d = int(rng, 1, 3); return (i) => a + d * (2 ** i - 1); }],
    [7, () => {
      const a = int(rng, 1, 5); const add = int(rng, 1, 4); const mul = int(rng, 2, 3);
      const v = [a];
      return (i) => { while (v.length <= i) v.push(v.length % 2 ? v.at(-1) + add : v.at(-1) * mul); return v[i]; };
    }],
    [8, () => { const s = int(rng, 1, 3); return (i) => (i + s) ** 3 - (i + s); }],
  ].filter(([lv]) => lv <= level);
  // 新しく解放された作り方を少し出やすくする
  const newest = kinds.filter(([lv]) => lv === Math.max(...kinds.map(([l]) => l)));
  const gen = (rng() < 0.4 ? pick(rng, newest) : pick(rng, kinds))[1]();
  const shown = level >= 5 ? 5 : 4;
  const terms = Array.from({ length: shown + 1 }, (_, i) => gen(i));
  return {
    text: `${terms.slice(0, shown).join(', ')}, ?`,
    say: `${terms.slice(0, shown).join('、')}、次は？`,
    terms: terms.slice(0, shown),
    answer: terms[shown],
  };
}

function memory(level, rng) {
  const len = Math.min(3 + level, 12);
  const digits = Array.from({ length: len }, (_, i) => String(i === 0 ? int(rng, 1, 9) : int(rng, 0, 9))).join('');
  const reverse = level >= 5 && rng() < 0.5;
  return {
    digits,
    reverse,
    showMs: 900 + 550 * len,
    text: reverse ? '逆から答えてください' : '出た順に答えてください',
    say: reverse ? '逆から答えてください' : '',
    answer: reverse ? [...digits].reverse().join('') : digits,
  };
}

export const COLORS = [
  { name: '赤', css: '#ff5a5a', words: ['赤', 'アカ', 'レッド'] },
  { name: '青', css: '#4aa8ff', words: ['青', 'アオ', 'ブルー'] },
  { name: '緑', css: '#3fd27a', words: ['緑', 'ミドリ', 'グリーン'] },
  { name: '黄', css: '#ffd84a', words: ['黄', 'キイロ', 'キーロ', 'イエロー'] },
  { name: '紫', css: '#b98cff', words: ['紫', 'ムラサキ', 'パープル'] },
];

function stroop(level, rng) {
  const palette = COLORS.slice(0, level >= 3 ? 5 : 4);
  const word = pick(rng, palette);
  const match = level <= 1 && rng() < 0.3;
  const ink = match ? word : pick(rng, palette.filter((c) => c !== word));
  const askWord = level >= 4 && rng() < 0.4;
  return {
    word: word.name,
    ink: ink.css,
    askWord,
    text: askWord ? '書いてある言葉は？' : '文字の色は？',
    choices: palette.map((c) => c.name),
    answer: askWord ? word.name : ink.name,
  };
}

const NAMES = ['田中', '佐藤', '鈴木', '高橋', '山田', '伊藤', '中村'];
const NAME_WORDS = {
  田中: ['田中', 'タナカ'], 佐藤: ['佐藤', 'サトウ', 'サトー'], 鈴木: ['鈴木', 'スズキ'], 高橋: ['高橋', 'タカハシ'],
  山田: ['山田', 'ヤマダ'], 伊藤: ['伊藤', 'イトウ', 'イトー'], 中村: ['中村', 'ナカムラ'],
};

function order(level, rng) {
  const n = Math.min(3 + Math.floor((level - 1) / 2), 7);
  const ranked = shuffle(rng, NAMES).slice(0, n); // 重い順
  const hints = [];
  for (let i = 0; i < n - 1; i++) {
    const [h, l] = [ranked[i], ranked[i + 1]];
    hints.push(rng() < 0.5 ? `${h}さんは${l}さんより重い` : `${l}さんは${h}さんより軽い`);
  }
  const heavy = rng() < 0.5;
  const k = level >= 3 ? int(rng, 1, Math.min(n, level >= 5 ? n : 2)) : 1;
  const nth = k === 1 ? '一番' : `${k}番目に`;
  const answer = heavy ? ranked[k - 1] : ranked[n - k];
  const question = `${nth}${heavy ? '重い' : '軽い'}のは？`;
  const shown = shuffle(rng, hints);
  return {
    hints: shown,
    text: question,
    say: `${shown.join('。')}。${question}`,
    choices: shuffle(rng, ranked).sort((a, b) => NAMES.indexOf(a) - NAMES.indexOf(b)),
    answer,
  };
}

function schulte(level, rng) {
  const size = level <= 1 ? 3 : level <= 4 ? 4 : 5;
  const cells = shuffle(rng, Array.from({ length: size * size }, (_, i) => i + 1));
  const descending = level >= 4 && level % 2 === 0;
  return {
    size,
    cells,
    descending,
    text: descending ? `${size * size}から1へ、大きい順にタッチ` : `1から${size * size}まで順にタッチ`,
    say: descending ? '大きい順にタッチ' : '1から順にタッチ',
    answer: null,
  };
}

// 押したマスと上下左右を反転する。全部消えたらクリア。
export function press(board, size, idx) {
  const next = [...board];
  const r = Math.floor(idx / size);
  const c = idx % size;
  for (const [dr, dc] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const rr = r + dr;
    const cc = c + dc;
    if (rr >= 0 && rr < size && cc >= 0 && cc < size) next[rr * size + cc] = !next[rr * size + cc];
  }
  return next;
}

function lights(level, rng) {
  const size = level <= 3 ? 3 : level <= 6 ? 4 : 5;
  const presses = Math.min(1 + level, size * size - 2);
  let board = Array(size * size).fill(false);
  // 消えた状態から実際に押して作るので、必ず解ける
  const cells = shuffle(rng, Array.from({ length: size * size }, (_, i) => i)).slice(0, presses);
  for (const i of cells) board = press(board, size, i);
  if (board.every((b) => !b)) board = press(board, size, cells[0]);
  return { size, board, par: presses, text: `全部消してください（目安 ${presses}手）`, say: '全部消してください', answer: null };
}

// ---------- 答えの読み取り（音声・文字入力） ----------

const KANJI = { 〇: 0, 零: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const UNITS = { 十: 10, 百: 100, 千: 1000 };

function kanjiNumber(s) {
  let total = 0;
  let cur = 0;
  let man = 0;
  for (const c of s) {
    if (c in KANJI) cur = cur * 10 + KANJI[c];
    else if (c in UNITS) { total += (cur || 1) * UNITS[c]; cur = 0; }
    else if (c === '万') { man = (total + cur || 1) * 10000; total = 0; cur = 0; }
  }
  return man + total + cur;
}

const toKatakana = (s) => s.replace(/[\u3041-\u3096]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));

function clean(text) {
  return toKatakana(String(text ?? '').normalize('NFKC')).replace(/[\s、。,，!?！？「」]/g, '');
}

// 「答えは42」「マイナス5」「四十二」→ 数。読めなければ null。
export function parseNumber(text) {
  const t = clean(text).replace(/[ー−–]/g, '-').replace(/マイナス/g, '-');
  const digits = [...t.matchAll(/-?\d+/g)];
  if (digits.length) return Number(digits.at(-1)[0]);
  const kanji = [...t.matchAll(/(-?)([〇零一二三四五六七八九十百千万]+)/g)];
  if (kanji.length) {
    const [, minus, body] = kanji.at(-1);
    return (minus ? -1 : 1) * kanjiNumber(body);
  }
  return null;
}

// 数字記憶用：「3 8 1 5」「三八一五」「さんはちいちご」→ '3815'
const READINGS = [
  ['キュウ', 9], ['キュー', 9], ['ナナ', 7], ['シチ', 7], ['ハチ', 8], ['ロク', 6], ['ヨン', 4], ['ゼロ', 0], ['レイ', 0],
  ['イチ', 1], ['サン', 3], ['ニイ', 2], ['ニー', 2], ['ゴー', 5], ['マル', 0], ['ニ', 2], ['シ', 4], ['ゴ', 5], ['ク', 9],
];
export function parseDigits(text) {
  let t = clean(text).replace(/(コタエ|答エ|答え)ハ?|デス$/g, '');
  let out = '';
  while (t) {
    const ch = t[0];
    if (/\d/.test(ch)) { out += ch; t = t.slice(1); continue; }
    if (ch in KANJI) { out += KANJI[ch]; t = t.slice(1); continue; }
    const r = READINGS.find(([w]) => t.startsWith(w));
    if (r) { out += r[1]; t = t.slice(r[0].length); continue; }
    t = t.slice(1);
  }
  return out || null;
}

// 選択肢の中から、話した言葉に入っているものを探す
export function parseChoice(text, q) {
  const t = clean(text);
  const wordsOf = (c) => (q.game === 'stroop' ? COLORS.find((x) => x.name === c).words : NAME_WORDS[c] ?? [c]);
  let best = null;
  let bestPos = -1;
  for (const c of q.choices) {
    for (const w of wordsOf(c)) {
      // 最後に言ったものを採る（「赤…じゃなくて青」）
      const pos = t.lastIndexOf(toKatakana(w));
      if (pos > bestPos) { best = c; bestPos = pos; }
    }
  }
  return best;
}

// 答え合わせ。true / false、読めなかったら null。
export function checkAnswer(q, text) {
  const g = gameById(q.game);
  if (g.input === 'number') {
    const n = parseNumber(text);
    return n == null ? null : n === q.answer;
  }
  if (g.input === 'digits') {
    const d = parseDigits(text);
    return d == null ? null : d === q.answer;
  }
  if (g.input === 'choice') {
    const c = parseChoice(text, q);
    return c == null ? null : c === q.answer;
  }
  return null;
}

// 話した言葉からゲームを探す
export function findGame(text) {
  const t = clean(text);
  return GAMES.find((g) => g.words.some((w) => t.includes(toKatakana(w)))) ?? null;
}
