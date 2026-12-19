// 自宅Macで動かすサーバー。画面（public/）とAPIを配信する。

import { createServer as createHttp } from 'node:http';
import { createServer as createHttps } from 'node:https';
import { readFile } from 'node:fs/promises';
import { readFileSync, existsSync } from 'node:fs';
import { join, extname, dirname, normalize as normPath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from './db.js';
import { Trainer } from './trainer.js';
import { getMenu } from './menu.js';
import { createLlm } from './llm.js';
import { getCrossword, saveCrossword, checkCrossword, revealCrossword } from './crossword.js';
import { recordBrain, brainStats } from './brain.js';
import { createMealApi } from './mealRoutes.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '127.0.0.1';
const DB_FILE = process.env.TRAINER_DB || join(root, 'data', 'trainer.db');

const db = openDb(DB_FILE);
const llm = createLlm();
const trainer = new Trainer(db, { llm, setMenuParts: (parts) => getMenu(db, { llm, parts }) });
const mealApi = createMealApi(db);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

async function handler(req, res) {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    return await serveStatic(res, url.pathname);
  } catch (err) {
    if (!err.status) console.error(err);
    send(res, err.status || 500, { error: err.message });
  }
}

async function api(req, res, url) {
  if (await mealApi(req, res, url)) return;
  const route = `${req.method} ${url.pathname}`;
  if (route === 'GET /api/state') {
    return send(res, 200, { ...trainer.state(), ai: llm.enabled });
  }
  if (route === 'POST /api/utterance') {
    const { text } = await readJson(req);
    const out = await trainer.handleUtterance(text);
    console.log(`[voice] 「${text}」 → (${out.source}) ${out.reply}`);
    return send(res, 200, out);
  }
  if (route === 'GET /api/menu') {
    const menu = await getMenu(db, { llm, force: url.searchParams.get('refresh') === '1' });
    return send(res, 200, menu);
  }
  if (route === 'POST /api/menu') {
    const { parts = null } = await readJson(req); // 部位の配列 / null（おまかせ）/ 'full'（全身）
    return send(res, 200, await getMenu(db, { llm, parts }));
  }
  if (route === 'GET /api/brain') {
    return send(res, 200, brainStats(db));
  }
  if (route === 'POST /api/brain') {
    return send(res, 200, recordBrain(db, await readJson(req)));
  }
  if (route === 'GET /api/crossword') {
    return send(res, 200, getCrossword(db));
  }
  if (route === 'POST /api/crossword') {
    const { date, filled } = await readJson(req);
    return send(res, 200, saveCrossword(db, { date, filled }));
  }
  if (route === 'POST /api/crossword/check') {
    return send(res, 200, checkCrossword(db, { date: (await readJson(req)).date }));
  }
  if (route === 'POST /api/crossword/reveal') {
    return send(res, 200, revealCrossword(db, { date: (await readJson(req)).date }));
  }
  if (route === 'GET /api/history') {
    return send(res, 200, trainer.history());
  }
  const del = url.pathname.match(/^\/api\/sets\/(\d+)$/);
  if (req.method === 'DELETE' && del) {
    trainer.deleteSet(Number(del[1]));
    return send(res, 200, trainer.state());
  }
  send(res, 404, { error: 'not found' });
}

async function serveStatic(res, pathname) {
  if (pathname === '/') pathname = '/index.html';
  const file = normPath(join(root, 'public', pathname));
  if (!file.startsWith(join(root, 'public'))) return send(res, 403, { error: 'forbidden' });
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(body);
  } catch {
    send(res, 404, { error: 'not found' });
  }
}

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 100_000) throw new Error('body too large');
  }
  return raw ? JSON.parse(raw) : {};
}

// TLS_CERT / TLS_KEY があれば HTTPS で待ち受ける（iPadからLAN越しにマイクを使うには HTTPS が必要）
const cert = process.env.TLS_CERT;
const key = process.env.TLS_KEY;
const useTls = cert && key && existsSync(cert) && existsSync(key);
const server = useTls ? createHttps({ cert: readFileSync(cert), key: readFileSync(key) }, handler) : createHttp(handler);

server.listen(PORT, HOST, () => {
  console.log(`筋トレAI: ${useTls ? 'https' : 'http'}://${HOST}:${PORT}  (AI補助: ${llm.enabled ? 'Claude Haiku 5.5' : 'オフ・ルールのみ'})`);
});
