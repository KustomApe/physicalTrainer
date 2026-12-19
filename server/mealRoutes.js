// 食事管理のAPI（/api/meals/...）。index.js から呼ぶ。扱ったら true を返す。

import { MealLog } from './meals.js';
import { createMealLlm } from './mealLlm.js';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function createMealApi(db, { llm = createMealLlm() } = {}) {
  const meals = new MealLog(db, { llm });

  return async function mealApi(req, res, url) {
    if (!url.pathname.startsWith('/api/meals')) return false;
    const route = `${req.method} ${url.pathname}`;
    const qDate = url.searchParams.get('date');
    const pickDate = (d) => (DATE.test(d ?? '') ? d : undefined);

    if (route === 'GET /api/meals') {
      send(res, 200, meals.day(pickDate(qDate)));
    } else if (route === 'POST /api/meals/utterance') {
      const { text, date } = await readJson(req);
      const out = await meals.handleUtterance(text, pickDate(date));
      console.log(`[meal] 「${text}」 → (${out.source}) ${out.reply}`);
      send(res, 200, out);
    } else if (route === 'POST /api/meals/photo') {
      // 写真は画面側で縮小してから送る（数百KB）
      const { image, mediaType = 'image/jpeg', date, meal } = await readJson(req, 6_000_000);
      if (!/^image\/(jpeg|png|webp|gif)$/.test(mediaType)) return send(res, 400, { error: '画像の形式が違います' }), true;
      const out = await meals.handlePhoto(String(image || ''), mediaType, pickDate(date), meal);
      console.log(`[meal] 写真 → ${out.reply}`);
      send(res, 200, out);
    } else if (route === 'POST /api/meals/items') {
      const body = await readJson(req);
      send(res, 200, meals.addManual(pickDate(body.date), body));
    } else if (route === 'POST /api/meals/settings') {
      const body = await readJson(req);
      meals.saveSettings(body);
      send(res, 200, meals.day(pickDate(body.date)));
    } else if (route === 'GET /api/meals/foods') {
      send(res, 200, meals.customFoods().map(({ name, unit, kcal, p, f, c, source }) => ({ name, unit, kcal, protein: p, fat: f, carbs: c, source })));
    } else if (req.method === 'DELETE' && url.pathname === '/api/meals/foods') {
      meals.deleteFood(url.searchParams.get('name') ?? '');
      send(res, 200, { ok: true });
    } else if (req.method === 'DELETE' && /^\/api\/meals\/items\/\d+$/.test(url.pathname)) {
      meals.deleteItem(Number(url.pathname.split('/').at(-1)));
      send(res, 200, meals.day(pickDate(qDate)));
    } else {
      send(res, 404, { error: 'not found' });
    }
    return true;
  };
}

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

async function readJson(req, limit = 100_000) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > limit) throw Object.assign(new Error('送るデータが大きすぎます'), { status: 413 });
  }
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    throw Object.assign(new Error('JSONを読めませんでした'), { status: 400 });
  }
}
