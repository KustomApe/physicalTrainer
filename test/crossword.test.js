import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.js';
import { generateCrossword, normalizeKana, getCrossword, saveCrossword, checkCrossword, revealCrossword } from '../server/crossword.js';

// 盤面のタテ・ヨコに並んだ2文字以上の並びが、すべてカギのある言葉になっているか
function runs(p) {
  const found = [];
  for (const dir of ['across', 'down']) {
    const [outer, inner] = dir === 'across' ? [p.rows, p.cols] : [p.cols, p.rows];
    for (let a = 0; a < outer; a++) {
      let word = '', start = 0;
      for (let b = 0; b <= inner; b++) {
        const ch = b < inner ? (dir === 'across' ? p.solution[a][b] : p.solution[b][a]) : null;
        if (ch) { if (!word) start = b; word += ch; continue; }
        if (word.length >= 2) found.push(dir === 'across' ? `${dir}:${a},${start}:${word}` : `${dir}:${start},${a}:${word}`);
        word = '';
      }
    }
  }
  return found.sort();
}

test('答えの表記をそろえる（ひらがな・小さい字）', () => {
  assert.equal(normalizeKana('すくわっと'), 'スクワツト');
  assert.equal(normalizeKana('プロテイン '), 'プロテイン');
  assert.equal(normalizeKana('ちょーく'), 'チヨーク');
});

test('日付ごとに同じ盤面ができ、並んだ字はすべてカギのある言葉になる', () => {
  assert.deepEqual(generateCrossword('2026-12-20'), generateCrossword('2026-12-20'));
  assert.notDeepEqual(generateCrossword('2026-12-20').entries, generateCrossword('2026-12-21').entries);
  for (let d = 1; d <= 31; d++) {
    const p = generateCrossword(`2027-01-${String(d).padStart(2, '0')}`);
    assert.ok(p.entries.length >= 10, `${p.date}: ${p.entries.length}語`);
    assert.ok(p.rows <= 11 && p.cols <= 11);
    const expected = p.entries.map((e) => `${e.dir}:${e.row},${e.col}:${e.answer}`).sort();
    assert.deepEqual(runs(p), expected, p.date);
    assert.equal(new Set(p.entries.map((e) => e.answer)).size, p.entries.length);
  }
});

function setup() {
  const db = openDb(':memory:');
  return { db, at: (iso) => new Date(iso) };
}

test('答えは解くまで画面に渡さず、全部埋めて正しければクリア', () => {
  const { db, at } = setup();
  const now = at('2026-12-20T21:00:00+09:00');
  const cw = getCrossword(db, { now });
  assert.equal(cw.solution, undefined);
  assert.equal(JSON.stringify(cw).includes(cw.entries[0].answer ?? '\u0000'), false);

  const { solution } = JSON.parse(db.prepare('SELECT json FROM crosswords').get().json);
  // ひらがなで1マス間違える
  const filled = solution.map((row) => row.map((ch) => ch ?? ''));
  const [r, c] = [cw.entries[0].row, cw.entries[0].col];
  filled[r][c] = filled[r][c] === 'ア' ? 'イ' : 'ア';
  let out = saveCrossword(db, { date: cw.date, filled, now });
  assert.equal(out.solvedAt, null);
  assert.deepEqual(checkCrossword(db, { now }).wrong, [[r, c]]);

  filled[r][c] = solution[r][c];
  out = saveCrossword(db, { date: cw.date, filled, now });
  assert.ok(out.solvedAt);
  assert.deepEqual(out.solution, solution);
  assert.equal(out.streak, 1);
});

test('連続日数：自力で解いた日だけ数え、答えを見た日で途切れる', () => {
  const { db, at } = setup();
  const solve = (iso) => {
    const now = at(iso);
    const cw = getCrossword(db, { now });
    const { solution } = JSON.parse(db.prepare('SELECT json FROM crosswords WHERE date = ?').get(cw.date).json);
    return saveCrossword(db, { date: cw.date, filled: solution.map((row) => row.map((ch) => ch ?? '')), now });
  };
  solve('2026-12-17T20:00:00+09:00');
  solve('2026-12-18T20:00:00+09:00');
  assert.equal(solve('2026-12-19T20:00:00+09:00').streak, 3);
  // 翌日はまだ解いていなくても、昨日までの連続を表示する
  assert.equal(getCrossword(db, { now: at('2026-12-20T08:00:00+09:00') }).streak, 3);
  const revealed = revealCrossword(db, { now: at('2026-12-20T09:00:00+09:00') });
  assert.equal(revealed.revealed, true);
  assert.ok(revealed.solution);
  assert.equal(getCrossword(db, { now: at('2026-12-21T08:00:00+09:00') }).streak, 0);
});

test('日付をまたいで保存しても、開いていた日の盤面に書く', () => {
  const { db, at } = setup();
  const before = getCrossword(db, { now: at('2026-12-20T23:59:00+09:00') });
  const filled = before.filled.map((row) => row.map(() => ''));
  const { row, col } = before.entries[0];
  filled[row][col] = 'あ';
  saveCrossword(db, { date: before.date, filled, now: at('2026-12-21T00:01:00+09:00') });
  const saved = db.prepare('SELECT filled FROM crosswords WHERE date = ?').get('2026-12-20');
  assert.equal(JSON.parse(saved.filled)[row][col], 'ア');
});
