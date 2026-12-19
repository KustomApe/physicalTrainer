// 脳トレパズルの結果の保存と集計。問題づくりは画面側（public/puzzles.js）で行う。

import { GAMES } from '../public/puzzles.js';

const localDate = (d) => new Date(d).toLocaleDateString('sv'); // YYYY-MM-DD（Macの時刻帯）

export function recordBrain(db, { game, level, correct, total, ms }, now = new Date()) {
  const g = GAMES.find((x) => x.id === game);
  const nums = [level, correct, total, ms].map(Number);
  const [level_, correct_, total_] = nums;
  if (!g || nums.some((n) => !Number.isFinite(n) || n < 0) || ![level_, correct_, total_].every(Number.isInteger)
    || total_ < 1 || total_ > 100 || correct_ > total_ || level_ < 1 || level_ > g.maxLevel) {
    throw Object.assign(new Error('結果の形が正しくありません'), { status: 400 });
  }
  const [lv, c, t, m] = nums.map(Math.round);
  db.prepare('INSERT INTO brain_results (game, level, correct, total, ms, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(game, lv, c, t, Math.min(m, 3_600_000), now.toISOString());
  return brainStats(db, now);
}

export function brainStats(db, now = new Date()) {
  const games = {};
  for (const g of GAMES) {
    const last = db.prepare('SELECT level, correct, total, ms, created_at FROM brain_results WHERE game = ? ORDER BY id DESC LIMIT 1').get(g.id);
    const agg = db.prepare('SELECT COUNT(*) AS plays, MAX(level) AS maxLevel FROM brain_results WHERE game = ?').get(g.id);
    // 自己ベスト：一番高いレベルで全問正解したときの最短タイム
    const best = db.prepare(`SELECT level, ms FROM brain_results WHERE game = ? AND correct = total
      ORDER BY level DESC, ms ASC LIMIT 1`).get(g.id);
    games[g.id] = {
      plays: agg.plays,
      maxLevel: agg.maxLevel,
      last: last ? { level: last.level, correct: last.correct, total: last.total, ms: last.ms, at: last.created_at } : null,
      best: best ? { level: best.level, ms: best.ms } : null,
    };
  }
  const days = new Set(db.prepare('SELECT created_at FROM brain_results').all().map((r) => localDate(r.created_at)));
  const today = localDate(now);
  // 連続日数：今日（まだなら昨日）からさかのぼって、遊んだ日が続いている日数
  let streak = 0;
  const d = new Date(now);
  if (!days.has(today)) d.setDate(d.getDate() - 1);
  while (days.has(localDate(d))) { streak++; d.setDate(d.getDate() - 1); }
  const todayPlays = db.prepare('SELECT created_at FROM brain_results ORDER BY id DESC LIMIT 500').all()
    .filter((r) => localDate(r.created_at) === today).length;
  return { games, todayPlays, streak };
}
