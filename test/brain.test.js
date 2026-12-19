import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  GAMES, makeQuestion, checkAnswer, parseNumber, parseDigits, findGame, nextLevel, press, evaluate,
} from '../public/puzzles.js';
import { openDb } from '../server/db.js';
import { recordBrain, brainStats } from '../server/brain.js';

// 毎回同じ問題になる乱数
function seeded(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

test('どのゲームのどのレベルでも、答えが整数の問題を作れる', () => {
  for (const g of GAMES) {
    for (let lv = 1; lv <= g.maxLevel; lv++) {
      for (let i = 0; i < 40; i++) {
        const q = makeQuestion(g.id, lv, seeded(lv * 1000 + i));
        if (g.input === 'number') assert.ok(Number.isInteger(q.answer) && q.answer >= 0, `${g.id} Lv${lv}: ${q.text} = ${q.answer}`);
        if (g.input === 'digits') assert.match(q.answer, /^\d{4,}$/);
        if (g.input === 'choice') assert.ok(q.choices.includes(q.answer));
      }
    }
  }
});

test('計算は掛け算を先にする', () => {
  assert.equal(evaluate([3, 12, 4, 5], ['×', '+', '×']), 56);
  assert.equal(evaluate([20, 4, 3], ['÷', '−']), 2);
});

test('数列は表示した項から次の数が決まる', () => {
  for (let i = 0; i < 30; i++) {
    const q = makeQuestion('seq', 1, seeded(i));
    const d = q.terms[1] - q.terms[0];
    assert.equal(q.answer, q.terms.at(-1) + d);
  }
});

test('重さくらべはヒントから答えが一つに決まる', () => {
  for (let i = 0; i < 50; i++) {
    const q = makeQuestion('order', 1 + (i % 8), seeded(i));
    // ヒントから全体の順番を組み立てる
    const heavier = new Map(q.choices.map((c) => [c, new Set()]));
    for (const h of q.hints) {
      const [, a, b, rel] = h.match(/^(.+?)さんは(.+?)さんより(重い|軽い)$/);
      if (rel === '重い') heavier.get(b).add(a); else heavier.get(a).add(b);
    }
    const rank = (c) => { let n = 0; const seen = new Set(); const st = [...heavier.get(c)]; while (st.length) { const x = st.pop(); if (!seen.has(x)) { seen.add(x); n++; st.push(...heavier.get(x)); } } return n; };
    const sorted = [...q.choices].sort((a, b) => rank(a) - rank(b)); // 重い順
    const m = q.text.match(/^(一番|(\d+)番目に)(重い|軽い)/);
    const k = m[2] ? Number(m[2]) : 1;
    const expect = m[3] === '重い' ? sorted[k - 1] : sorted[sorted.length - k];
    assert.equal(q.answer, expect, `${q.hints.join(' / ')} ${q.text}`);
  }
});

test('反転パズルは必ず解ける形で出る', () => {
  const q = makeQuestion('lights', 1, seeded(3));
  assert.ok(q.board.some(Boolean));
  // 同じマスを2回押すと元に戻る
  assert.deepEqual(press(press(q.board, q.size, 4), q.size, 4), q.board);
});

test('声の答えを読める', () => {
  assert.equal(parseNumber('答えは42です'), 42);
  assert.equal(parseNumber('四十二'), 42);
  assert.equal(parseNumber('百二十'), 120);
  assert.equal(parseNumber('マイナス5'), -5);
  assert.equal(parseNumber('えーっと'), null);
  assert.equal(parseDigits('3 8 1 5'), '3815');
  assert.equal(parseDigits('三八一五'), '3815');
  assert.equal(parseDigits('さんはちいちご'), '3815');
  assert.equal(parseDigits('ゼロなな'), '07');
});

test('答え合わせ（数・色・名前）', () => {
  assert.equal(checkAnswer({ game: 'calc', answer: 12 }, '12'), true);
  assert.equal(checkAnswer({ game: 'calc', answer: 12 }, '13'), false);
  assert.equal(checkAnswer({ game: 'calc', answer: 12 }, 'うーん'), null);
  const stroop = { game: 'stroop', choices: ['赤', '青', '緑', '黄'], answer: '青' };
  assert.equal(checkAnswer(stroop, 'あお'), true);
  assert.equal(checkAnswer(stroop, '赤じゃなくて青'), true);
  assert.equal(checkAnswer(stroop, 'きいろ'), false);
  const order = { game: 'order', choices: ['田中', '佐藤', '鈴木'], answer: '佐藤' };
  assert.equal(checkAnswer(order, 'さとうさん'), true);
  assert.equal(checkAnswer(order, '鈴木'), false);
});

test('話した言葉からゲームを選ぶ', () => {
  assert.equal(findGame('計算やる')?.id, 'calc');
  assert.equal(findGame('きおく')?.id, 'memory');
  assert.equal(findGame('重さくらべ')?.id, 'order');
  assert.equal(findGame('脳トレ'), null);
});

test('全問正解でレベルが上がり、半分未満で下がる', () => {
  assert.equal(nextLevel('calc', null), 1);
  assert.equal(nextLevel('calc', { level: 3, correct: 5, total: 5 }), 4);
  assert.equal(nextLevel('calc', { level: 3, correct: 3, total: 5 }), 3);
  assert.equal(nextLevel('calc', { level: 3, correct: 2, total: 5 }), 2);
  assert.equal(nextLevel('calc', { level: 10, correct: 5, total: 5 }), 10);
  assert.equal(nextLevel('calc', { level: 1, correct: 0, total: 5 }), 1);
});

test('結果を保存して、前回・自己ベスト・連続日数を出す', () => {
  const db = openDb(':memory:');
  const day = (d, h = 7) => new Date(`2026-12-${d}T0${h}:00:00+09:00`);
  recordBrain(db, { game: 'calc', level: 2, correct: 5, total: 5, ms: 30000 }, day(18));
  recordBrain(db, { game: 'calc', level: 3, correct: 5, total: 5, ms: 41000 }, day(19));
  recordBrain(db, { game: 'calc', level: 3, correct: 5, total: 5, ms: 35000 }, day(20));
  const s = recordBrain(db, { game: 'calc', level: 4, correct: 2, total: 5, ms: 50000 }, day(20, 8));
  assert.deepEqual(s.games.calc.last, { level: 4, correct: 2, total: 5, ms: 50000, at: day(20, 8).toISOString() });
  assert.deepEqual(s.games.calc.best, { level: 3, ms: 35000 });
  assert.equal(s.games.calc.plays, 4);
  assert.equal(s.todayPlays, 2);
  assert.equal(s.streak, 3);
  assert.equal(brainStats(db, day(22)).streak, 0);
  assert.throws(() => recordBrain(db, { game: 'calc', level: 1, correct: 6, total: 5, ms: 1 }), /正しくありません/);
  assert.throws(() => recordBrain(db, { game: 'nope', level: 1, correct: 1, total: 1, ms: 1 }));
});
