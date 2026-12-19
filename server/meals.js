// 食事の記録と、目標・アドバイスの計算。ルールだけで動き、AIが使えるときは読めない食事と写真をAIに任せる。

import { FOODS, buildFoodIndex, scaleFood, foodKey } from './foods.js';
import { parseMealUtterance, normalizeMeal, MEALS, mealByTime } from './mealParser.js';
import { localDate } from './menu.js';

const DAY = 24 * 60 * 60 * 1000;

export const GOALS = {
  cut: { label: '減量', kcalFactor: 0.85, proteinPerKg: 2.0 },
  keep: { label: '維持', kcalFactor: 1, proteinPerKg: 1.6 },
  bulk: { label: '増量', kcalFactor: 1.1, proteinPerKg: 1.8 },
};

export function ensureMealTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS meal_items (
      id INTEGER PRIMARY KEY,
      date TEXT NOT NULL,
      meal TEXT NOT NULL,
      name TEXT NOT NULL,
      amount TEXT,
      kcal REAL NOT NULL,
      protein REAL NOT NULL,
      fat REAL NOT NULL,
      carbs REAL NOT NULL,
      source TEXT NOT NULL,
      entry_id INTEGER,
      raw_text TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS meal_items_date ON meal_items(date);
    CREATE TABLE IF NOT EXISTS custom_foods (
      name TEXT PRIMARY KEY,
      unit TEXT NOT NULL,
      kcal REAL NOT NULL,
      protein REAL NOT NULL,
      fat REAL NOT NULL,
      carbs REAL NOT NULL,
      source TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS body_weights (
      date TEXT PRIMARY KEY,
      kg REAL NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS meal_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);
}

// 体重と目標から、1日の目標カロリーとPFCを決める
export function dailyTargets(kg, goal = 'keep', trainedToday = false) {
  if (!kg) return null;
  const g = GOALS[goal] ?? GOALS.keep;
  const kcal = Math.round((kg * 33 * g.kcalFactor + (trainedToday ? 150 : 0)) / 10) * 10;
  const protein = Math.round(kg * g.proteinPerKg);
  const fat = Math.round((kcal * 0.25) / 9);
  const carbs = Math.max(0, Math.round((kcal - protein * 4 - fat * 9) / 4));
  return { kcal, protein, fat, carbs };
}

// タンパク質の多い食品。足りないときの提案に使う（1単位あたり）
const PROTEIN_PICKS = ['プロテイン', 'サラダチキン', 'ギリシャヨーグルト', 'ツナ缶（ノンオイル）', '刺身', '納豆', '卵', 'ささみ', '豆腐']
  .map((n) => FOODS.find((f) => f.name === n));

export function advise(totals, targets, trainedToday = false) {
  if (!targets) return '「体重72キロ」のように体重を言うと、1日の目標が出ます';
  const kcalLeft = Math.round(targets.kcal - totals.kcal);
  const pLeft = Math.round(targets.protein - totals.protein);
  const post = trainedToday ? 'トレーニングした日なので、' : '';
  if (kcalLeft < 0 && pLeft <= 0) return `目標を${-kcalLeft}kcal超えています。今日はここまでにしましょう`;
  if (pLeft <= 0) return `タンパク質は目標達成。残り${kcalLeft}kcalは${post}ご飯などの炭水化物と野菜で`;
  // 1回で取れるタンパク質が多いものから、目標に届くまで最大3つ選ぶ
  const picks = [];
  let p = 0;
  let k = 0;
  const pool = [...PROTEIN_PICKS].sort((a, b) => b.p - a.p);
  for (const f of pool) {
    if (p >= pLeft || picks.length >= 3) break;
    if (kcalLeft > 0 && k + f.kcal > Math.max(kcalLeft, 150)) continue;
    picks.push(f);
    p += f.p;
    k += f.kcal;
  }
  const head = kcalLeft >= 0 ? `あとタンパク質${pLeft}g・${kcalLeft}kcal` : `カロリーは${-kcalLeft}kcal超過、タンパク質はあと${pLeft}g`;
  if (!picks.length) return head;
  const list = picks.map((f) => `${f.name}1${f.unit}`).join('＋');
  return `${head}。${post}たとえば ${list}（P${Math.round(p)}g・${k}kcal）`;
}

export class MealLog {
  constructor(db, { llm = null, now = () => new Date() } = {}) {
    this.db = db;
    this.llm = llm;
    this.now = now;
    ensureMealTables(db);
  }

  customFoods() {
    return this.db.prepare('SELECT * FROM custom_foods ORDER BY created_at DESC').all().map((r) => {
      // unit は「1個」のような1単位、または「150g」のような重さ。栄養はその量あたり
      const grams = Number(r.unit.match(/^(\d+(?:\.\d+)?)g$/)?.[1]) || 0;
      const unit = grams ? 'g' : r.unit.match(/^1([^\d.]{1,4})$/)?.[1] ?? '人前';
      return { name: r.name, aliases: [], unit, g: grams, def: grams, kcal: r.kcal, p: r.protein, f: r.fat, c: r.carbs, source: r.source };
    });
  }

  setting(key, fallback = null) {
    return this.db.prepare('SELECT value FROM meal_settings WHERE key = ?').get(key)?.value ?? fallback;
  }

  saveSettings({ goal }) {
    if (goal && GOALS[goal]) this.db.prepare('INSERT OR REPLACE INTO meal_settings (key, value) VALUES (?, ?)').run('goal', goal);
  }

  latestWeight(date) {
    return this.db.prepare('SELECT * FROM body_weights WHERE date <= ? ORDER BY date DESC LIMIT 1').get(date) || null;
  }

  weightInfo(date) {
    const last = this.latestWeight(date);
    if (!last) return null;
    // 1週間前に近い記録（5〜10日前）があるときだけ差を出す。古すぎる記録とは比べない
    const daysAgo = (n) => localDate(new Date(new Date(`${last.date}T12:00:00`) - n * DAY));
    const before = this.db.prepare('SELECT * FROM body_weights WHERE date <= ? AND date >= ? ORDER BY date DESC LIMIT 1').get(daysAgo(5), daysAgo(10));
    const recent = this.db.prepare('SELECT date, kg FROM body_weights WHERE date <= ? ORDER BY date DESC LIMIT 30').all(date).reverse();
    return { kg: last.kg, date: last.date, weekDiff: before ? Math.round((last.kg - before.kg) * 10) / 10 : null, recent };
  }

  trainedOn(date) {
    // 筋トレの記録（sets テーブル）がその日にあるか。テーブルがなければ false
    try {
      // created_at はUTCなので、前後1日を取り出してから現地の日付で比べる
      const from = new Date(new Date(`${date}T00:00:00`) - DAY).toISOString();
      const to = new Date(new Date(`${date}T00:00:00`).getTime() + 2 * DAY).toISOString();
      const rows = this.db.prepare('SELECT created_at FROM sets WHERE created_at >= ? AND created_at < ?').all(from, to);
      return rows.some((r) => localDate(new Date(r.created_at)) === date);
    } catch {
      return false;
    }
  }

  items(date) {
    return this.db.prepare('SELECT * FROM meal_items WHERE date = ? ORDER BY id').all(date).map(toItem);
  }

  // 画面に出す1日分
  day(date = localDate(this.now())) {
    const items = this.items(date);
    const totals = sum(items);
    const weight = this.weightInfo(date);
    const goal = this.setting('goal', 'keep');
    const trained = this.trainedOn(date);
    const targets = dailyTargets(weight?.kg, goal, trained);
    return {
      date, items, totals, targets, goal, trained, weight,
      advice: advise(totals, targets, trained),
      meals: MEALS,
      ai: !!this.llm?.enabled,
    };
  }

  addItems(date, meal, items, { source, rawText = null }) {
    // 1回の発話・写真で記録した品目をまとめる番号（「取り消し」でまとめて消す）
    const entry = (this.db.prepare('SELECT MAX(entry_id) AS m FROM meal_items').get().m ?? 0) + 1;
    const stmt = this.db.prepare(`INSERT INTO meal_items (date, meal, name, amount, kcal, protein, fat, carbs, source, entry_id, raw_text, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const it of items) {
      stmt.run(date, meal, it.name, it.amount ?? null, num(it.kcal), num(it.protein), num(it.fat), num(it.carbs), source, entry, rawText, this.now().toISOString());
    }
  }

  // AIや手入力で分かった食品を登録して、次からはルールで読めるようにする
  rememberFood(it, source) {
    const name = String(it.name || '').trim();
    if (!name || name.length > 30 || FOODS.some((f) => foodKey(f.name) === foodKey(name))) return;
    const { unit, per } = perUnit(it.amount);
    this.db.prepare(`INSERT OR REPLACE INTO custom_foods (name, unit, kcal, protein, fat, carbs, source, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(name, unit, num(num(it.kcal) / per), num(num(it.protein) / per), num(num(it.fat) / per), num(num(it.carbs) / per), source, this.now().toISOString());
  }

  deleteFood(name) {
    this.db.prepare('DELETE FROM custom_foods WHERE name = ?').run(name);
  }

  deleteItem(id) {
    this.db.prepare('DELETE FROM meal_items WHERE id = ?').run(id);
  }

  addManual(date = localDate(this.now()), { meal, name, amount, kcal, protein, fat, carbs, save }) {
    const it = { name: String(name || '').trim(), amount: amount || null, kcal, protein, fat, carbs };
    if (!it.name) throw badRequest('名前がありません');
    if (!(Number(kcal) >= 0)) throw badRequest('カロリーを数字で入れてください');
    this.addItems(date, MEALS.includes(meal) ? meal : mealByTime(this.now()), [it], { source: 'manual' });
    if (save) this.rememberFood(it, 'manual');
    return this.day(date);
  }

  async handleUtterance(text, date = localDate(this.now())) {
    text = String(text || '').trim();
    if (!text) throw badRequest('何も聞き取れませんでした');
    const index = buildFoodIndex(this.customFoods());
    const a = parseMealUtterance(text, { index, now: this.now() });
    let reply;
    let source = 'rule';

    if (a.type === 'weight' && (a.kg < 20 || a.kg > 300)) {
      // 聞き間違いの体重で目標が大きくずれないよう、ありえない値は記録しない
      reply = `体重${a.kg}kgは聞き間違いかもしれないので記録しませんでした。もう一度言ってください`;
    } else if (a.type === 'weight') {
      this.db.prepare('INSERT OR REPLACE INTO body_weights (date, kg, created_at) VALUES (?, ?, ?)').run(date, a.kg, this.now().toISOString());
      const w = this.weightInfo(date);
      reply = `体重${a.kg}kgを記録しました${w.weekDiff != null ? `（1週間前から${w.weekDiff > 0 ? '+' : ''}${w.weekDiff}kg）` : ''}`;
    } else if (a.type === 'undo') {
      const last = this.db.prepare('SELECT entry_id FROM meal_items WHERE date = ? ORDER BY id DESC LIMIT 1').get(date);
      if (!last) reply = '取り消す記録がありません';
      else {
        const names = this.db.prepare('SELECT name FROM meal_items WHERE entry_id = ?').all(last.entry_id).map((r) => r.name);
        this.db.prepare('DELETE FROM meal_items WHERE entry_id = ?').run(last.entry_id);
        reply = `${names.join('・')}を取り消しました`;
      }
    } else if (a.type === 'advice') {
      reply = this.day(date).advice;
    } else if (a.type === 'add' && !a.unknown.length) {
      this.addItems(date, a.meal, a.items, { source: 'rule', rawText: text });
      reply = `${a.meal}に${describe(a.items)}を記録しました`;
    } else if (this.llm?.enabled) {
      // ルールで読めない食品がある：発話まるごとAIに見積もってもらう
      try {
        const est = await this.llm.estimateMeal(text);
        const meal = a.meal ?? est.meal ?? mealByTime(this.now());
        if (!est.items.length) {
          reply = est.comment || `食事として読めませんでした「${text}」`;
        } else {
          this.addItems(date, meal, est.items, { source: 'ai', rawText: text });
          for (const it of est.items) if (!index.some((x) => foodKey(x.food.name) === foodKey(it.name))) this.rememberFood(it, 'ai');
          reply = `${meal}に${describe(est.items)}を記録しました（AIの目安）`;
          source = 'ai';
        }
      } catch (err) {
        console.error('[ai] 食事の見積もりに失敗:', err.message);
        reply = this.fallback(a, date, text);
      }
    } else {
      reply = this.fallback(a, date, text);
    }
    return { reply, action: a, source, day: this.day(date) };
  }

  // AIなしで読めなかったとき：分かった分だけ記録して、残りは手入力を案内する
  fallback(a, date, text) {
    if (a.type === 'add') {
      this.addItems(date, a.meal, a.items, { source: 'rule', rawText: text });
      return `${describe(a.items)}を記録しました。「${a.unknown.join('、')}」は分からないので「手で入力」から登録してください`;
    }
    return `分かりませんでした「${text}」。「手で入力」から登録すると、次から話すだけで記録できます`;
  }

  async handlePhoto(base64, mediaType, date = localDate(this.now()), meal = null) {
    if (!this.llm?.enabled) throw badRequest('写真から記録するにはAI補助をオンにしてください');
    if (!base64) throw badRequest('写真がありません');
    const est = await this.llm.estimateMealPhoto(base64, mediaType);
    const m = MEALS.includes(meal) ? meal : est.meal ?? mealByTime(this.now());
    if (est.items.length) this.addItems(date, m, est.items, { source: 'photo', rawText: '写真' });
    const reply = est.items.length
      ? `${m}に${describe(est.items)}を記録しました（写真からの目安）${est.comment ? `。${est.comment}` : ''}`
      : est.comment || '写真から食事を読み取れませんでした';
    return { reply, source: 'ai', day: this.day(date) };
  }
}

function badRequest(message) {
  return Object.assign(new Error(message), { status: 400 });
}

function describe(items) {
  const k = Math.round(items.reduce((s, i) => s + num(i.kcal), 0));
  return `${items.map((i) => i.name).join('・')}（${k}kcal）`;
}

function num(x) {
  const n = Number(x);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 10) / 10 : 0;
}

function sum(items) {
  const t = { kcal: 0, protein: 0, fat: 0, carbs: 0 };
  for (const i of items) for (const k of Object.keys(t)) t[k] += i[k];
  for (const k of Object.keys(t)) t[k] = Math.round(t[k] * 10) / 10;
  t.kcal = Math.round(t.kcal);
  return t;
}

function toItem(r) {
  return {
    id: r.id, date: r.date, meal: r.meal, name: r.name, amount: r.amount,
    kcal: r.kcal, protein: r.protein, fat: r.fat, carbs: r.carbs, source: r.source, createdAt: r.created_at,
  };
}

export { scaleFood };

// 登録する食品の量を、1単位あたりにそろえる。「8個」→ 1個あたり（栄養を8で割る）、「200g」はその重さのまま、
// 「1.5kg」→ 1500g。数で表せない量（「並」など）は1人前として扱う
export function perUnit(amount) {
  const a = normalizeMeal(String(amount ?? '')).replace(/\s/g, '');
  const weight = a.match(/^(\d+(?:\.\d+)?)(k?)g$/);
  if (weight && Number(weight[1]) > 0) return { unit: `${Number(weight[1]) * (weight[2] ? 1000 : 1)}g`, per: 1 };
  const count = a.match(/^(\d+(?:\.\d+)?)([^\d./]{1,4})$/);
  if (count && Number(count[1]) > 0) return { unit: `1${count[2]}`, per: Number(count[1]) };
  return { unit: a ? a : '1人前', per: 1 };
}
