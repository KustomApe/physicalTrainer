// 今日のメニュー。ルールで作り、AIが使えるときはAIに作らせる。1日1回作って保存する。

import { CATALOG, MAIN_PARTS, PARTS, partOf } from './exercises.js';
import { toSet } from './trainer.js';

const DAY = 24 * 60 * 60 * 1000;

export function localDate(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// parts: 鍛えたい部位の指定。undefined なら保存済みのメニュー（なければおまかせで作成）、
// null なら指定を外しておまかせ、'full' なら全身をバランスよく、部位の配列ならその部位で作り直す。
// 作ったメニューの mode は 'auto'（おまかせ）/ 'parts'（部位を指定）/ 'full'（全身）。
export const FULL_BODY = 'full';

export async function getMenu(db, { llm = null, now = new Date(), force = false, parts } = {}) {
  const date = localDate(now);
  const saved = db.prepare('SELECT json FROM menus WHERE date = ?').get(date);
  if (!force && parts === undefined && saved) return withMode(JSON.parse(saved.json));
  // 「作り直す」だけのときは、その日に選んだモードと部位を引き継ぐ
  let requested;
  if (parts === undefined) {
    const prev = saved ? withMode(JSON.parse(saved.json)) : null;
    requested = prev?.mode === 'full' ? FULL_BODY : prev?.requestedParts ?? null;
  } else {
    requested = parts === FULL_BODY ? FULL_BODY : cleanParts(parts);
  }
  const full = requested === FULL_BODY;
  const summary = trainingSummary(db, now);
  let menu = null;
  if (llm?.enabled) {
    try {
      menu = await llm.suggestMenu(summary, date, requested);
      if (full) menu.parts = [...PARTS];
      else if (requested) menu.parts = requested;
    } catch (err) {
      console.error('[ai] メニュー作成に失敗。ルールで作ります:', err.message);
    }
  }
  menu ??= full ? fullBodyMenu(summary, date) : ruleMenu(summary, date, requested);
  menu.mode = full ? 'full' : requested ? 'parts' : 'auto';
  menu.requestedParts = full ? null : requested;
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

// 古い保存データには mode がない
function withMode(menu) {
  menu.mode ??= menu.requestedParts ? 'parts' : 'auto';
  return menu;
}

export function cleanParts(parts) {
  if (!Array.isArray(parts)) return null;
  const set = new Set(parts);
  const list = PARTS.filter((p) => set.has(p));
  return list.length ? list : null;
}

export function ruleMenu(summary, date, requested = null) {
  // 指定がなければ、前回から一番日が空いている部位を3つ（一度もやっていない部位を優先）
  const gap = (p) => summary.daysSince[p] ?? 999;
  const parts = requested
    ?? [...MAIN_PARTS].sort((a, b) => gap(b) - gap(a) || MAIN_PARTS.indexOf(a) - MAIN_PARTS.indexOf(b)).slice(0, 3);
  // 全体で6種目前後になるよう、部位が少ないほど1部位の種目を増やす
  const perPart = Math.max(1, Math.min(4, Math.round(6 / parts.length)));

  const items = [];
  for (const part of parts) {
    const done = summary.exercises.filter((e) => e.part === part).sort((a, b) => b.count - a.count).map((e) => e.exercise);
    const defaults = CATALOG.filter((e) => e.part === part).map((e) => e.name);
    const picks = [...new Set([...done, ...defaults])].slice(0, perPart);
    for (const name of picks) {
      const hist = summary.exercises.find((e) => e.exercise === name);
      items.push({ exercise: name, part: partOf(name), sets: 3, ...target(hist) });
    }
  }
  const neverDone = parts.filter((p) => summary.daysSince[p] == null);
  const gaps = parts.map((p) => `${p}${summary.daysSince[p] == null ? '（未実施）' : summary.daysSince[p] === 0 ? '（今日もやった）' : `（${summary.daysSince[p]}日ぶり）`}`).join('・');
  const comment = requested
    ? `指定した部位: ${gaps}`
    : neverDone.length === parts.length ? 'まだ記録がないので、基本の種目から始めましょう' : gaps;
  return { date, parts, items, comment, source: 'rule' };
}

// 全身モード：全部位（腹も含む）から1種目ずつ。大きい筋肉から順に、押す・引く・脚のバランスをとる。
// 各部位は、よくやる種目とカタログの基本種目の上位2つを、前回やってから日が空いている方から選ぶ（毎回少し変わる）。
const FULL_BODY_ORDER = ['脚', '背中', '胸', '肩', '腕', '腹'];

export function fullBodyMenu(summary, date) {
  const items = [];
  for (const part of FULL_BODY_ORDER) {
    const done = summary.exercises.filter((e) => e.part === part).sort((a, b) => b.count - a.count).map((e) => e.exercise);
    const defaults = CATALOG.filter((e) => e.part === part).map((e) => e.name);
    const candidates = [...new Set([...done, ...defaults])].slice(0, 2);
    const lastDate = (name) => summary.exercises.find((e) => e.exercise === name)?.lastDate ?? '';
    const name = candidates.reduce((a, b) => (lastDate(b) < lastDate(a) ? b : a));
    const hist = summary.exercises.find((e) => e.exercise === name);
    items.push({ exercise: name, part, sets: 3, ...target(hist) });
  }
  const gaps = FULL_BODY_ORDER.filter((p) => summary.daysSince[p] != null && summary.daysSince[p] >= 7);
  const comment = '全身をバランスよく：各部位1種目×3セット。大きい筋肉から順に'
    + (gaps.length ? `。${gaps.join('・')}は久しぶりです` : '');
  return { date, parts: [...PARTS], items, comment, source: 'rule' };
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
