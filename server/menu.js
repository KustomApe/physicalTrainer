// 今日のメニュー。ルールで作り、AIが使えるときはAIに作らせる。1日1回作って保存する。

import { CATALOG, MAIN_PARTS, partOf } from './exercises.js';
import { toSet } from './trainer.js';

const DAY = 24 * 60 * 60 * 1000;

export function localDate(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export async function getMenu(db, { llm = null, now = new Date(), force = false } = {}) {
  const date = localDate(now);
  if (!force) {
    const saved = db.prepare('SELECT json FROM menus WHERE date = ?').get(date);
    if (saved) return JSON.parse(saved.json);
  }
  const summary = trainingSummary(db, now);
  let menu = null;
  if (llm?.enabled) {
    try {
      menu = await llm.suggestMenu(summary, date);
    } catch (err) {
      console.error('[ai] メニュー作成に失敗。ルールで作ります:', err.message);
    }
  }
  menu ??= ruleMenu(summary, date);
  db.prepare('INSERT OR REPLACE INTO menus (date, json, source, created_at) VALUES (?, ?, ?, ?)')
    .run(date, JSON.stringify(menu), menu.source, now.toISOString());
  return menu;
}

// 過去のログの要約：部位ごとの最終実施日と、種目ごとの前回記録
export function trainingSummary(db, now = new Date()) {
  const since = new Date(now - 60 * DAY).toISOString();
  const rows = db.prepare('SELECT * FROM sets WHERE created_at >= ? ORDER BY id').all(since).map(toSet);
  const partLast = {};
  const exercises = {};
  for (const s of rows) {
    partLast[s.part] = s.createdAt;
    const e = (exercises[s.exercise] ??= { exercise: s.exercise, part: s.part, count: 0, lastSession: null, lastSets: [] });
    e.count++;
    if (e.lastSession !== s.sessionId) { e.lastSession = s.sessionId; e.lastSets = []; }
    e.lastSets.push({ reps: s.reps, weight: s.weight, perHand: s.perHand, seconds: s.seconds });
    e.lastDate = s.createdAt;
  }
  const daysSince = {};
  for (const p of [...MAIN_PARTS, '腹']) {
    daysSince[p] = partLast[p] ? Math.floor((now - new Date(partLast[p])) / DAY) : null;
  }
  return { daysSince, exercises: Object.values(exercises), today: localDate(now) };
}

export function ruleMenu(summary, date) {
  // 前回から一番日が空いている部位を3つ（一度もやっていない部位を優先）
  const gap = (p) => summary.daysSince[p] ?? 999;
  const parts = [...MAIN_PARTS].sort((a, b) => gap(b) - gap(a) || MAIN_PARTS.indexOf(a) - MAIN_PARTS.indexOf(b)).slice(0, 3);

  const items = [];
  for (const part of parts) {
    const done = summary.exercises.filter((e) => e.part === part).sort((a, b) => b.count - a.count).map((e) => e.exercise);
    const defaults = CATALOG.filter((e) => e.part === part).map((e) => e.name);
    const picks = [...new Set([...done, ...defaults])].slice(0, 2);
    for (const name of picks) {
      const hist = summary.exercises.find((e) => e.exercise === name);
      items.push({ exercise: name, part: partOf(name), sets: 3, ...target(hist) });
    }
  }
  const neverDone = parts.filter((p) => summary.daysSince[p] == null);
  const comment = neverDone.length === parts.length
    ? 'まだ記録がないので、基本の種目から始めましょう'
    : `${parts.map((p) => `${p}${summary.daysSince[p] == null ? '（未実施）' : `（${summary.daysSince[p]}日ぶり）`}`).join('・')}`;
  return { date, parts, items, comment, source: 'rule' };
}

// 前回の記録から今日の目標を決める：全セット12回以上できていたら少し重くする
function target(hist) {
  if (!hist || hist.lastSets.length === 0) return { last: null, note: '' };
  const top = hist.lastSets.reduce((a, b) => ((b.weight ?? 0) > (a.weight ?? 0) ? b : a));
  const last = { weight: top.weight, perHand: top.perHand, reps: top.reps, seconds: top.seconds, sets: hist.lastSets.length };
  const allHigh = hist.lastSets.every((s) => (s.reps ?? 0) >= 12);
  if (allHigh && top.weight != null) {
    const step = top.weight >= 40 ? 2.5 : top.perHand || top.weight < 20 ? 1 : 2;
    return { last, weight: top.weight + step, perHand: top.perHand, reps: 8, note: '前回は全セット12回以上。重量を上げましょう' };
  }
  return { last, weight: top.weight, perHand: top.perHand, reps: top.reps, note: '' };
}
