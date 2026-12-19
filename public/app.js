// 筋トレAIの画面。常に聞き取り、話した内容をサーバーに送って記録する。

import { createBrain, isBrainRequest } from './brain.js';
import { findGame } from './puzzles.js';

const $ = (id) => document.getElementById(id);
let state = { session: null, sets: [] };
let menu = null;
let lastFreshSetId = null;

// ---------- サーバーとのやりとり ----------
async function api(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: { 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (!res.ok) throw new Error(`${res.status}`);
  return res.json();
}

async function refreshState() {
  const s = await api('/api/state');
  $('aiBadge').hidden = !s.ai;
  setState(s);
}

async function loadMenu(refresh = false) {
  $('menuRefresh').disabled = true;
  try {
    menu = await api(`/api/menu${refresh ? '?refresh=1' : ''}`);
    renderMenu();
  } finally {
    $('menuRefresh').disabled = false;
  }
}

async function sendUtterance(text) {
  showHeard(text, false);
  // 脳トレ中は、答えやパズルの操作として先に読む（筋トレの記録らしい発話だけ記録に回す）
  if (brain.isOpen() && brain.handleVoice(text)) return;
  if (!brain.isOpen() && isBrainRequest(text)) {
    speak('脳トレを開きます');
    brain.open(findGame(text)?.id);
    return;
  }
  try {
    const out = await api('/api/utterance', { method: 'POST', body: { text } });
    const before = new Set(state.sets.map((s) => s.id));
    const fresh = out.state.sets.find((s) => !before.has(s.id));
    lastFreshSetId = fresh?.id ?? null;
    setState(out.state);
    showReply(out.reply, out.actions?.every((a) => a.type === 'unknown'));
    speak(out.reply);
    if (out.actions?.some((a) => a.type === 'set_parts' || a.type === 'set_full_body')) loadMenu();
  } catch (err) {
    showReply(`サーバーに届きませんでした (${err.message})`, true);
  }
}

// ---------- 表示 ----------
function setState(s) {
  state = s;
  render();
  renderMenu();
}

function fmtDuration(ms) {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = String(sec % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

function fmtSet(s) {
  const w = s.weight != null ? `${s.perHand ? '片手' : ''}${s.weight}kg × ` : '';
  if (s.seconds != null) return `${w}${s.seconds}秒`;
  return `${w}${s.reps ?? '?'}回`;
}

function render() {
  const { session, sets } = state;
  const card = document.querySelector('.timer-card');
  card.classList.toggle('idle', !session);
  card.classList.toggle('ended', !!session?.endedAt);
  $('statusLabel').textContent = !session ? '開始前' : session.endedAt ? '終了 — お疲れ様でした' : 'トレーニング中';

  const cur = session && !session.endedAt ? session.currentExercise : null;
  $('nowExercise').textContent = cur || '—';
  if (!session) {
    $('nowDetail').textContent = '「今から筋トレ開始します」と話しかけてください';
  } else if (session.endedAt) {
    $('nowDetail').textContent = `${sets.length}セット記録しました`;
  } else if (cur) {
    const done = sets.filter((s) => s.exercise === cur);
    const planned = session.pendingWeight != null ? `${session.pendingPerHand ? '片手' : ''}${session.pendingWeight}kg ・ ` : '';
    $('nowDetail').textContent = done.length
      ? `${planned}${done.length}セット完了（直前 ${fmtSet(done.at(-1))}）— 次は${done.length + 1}セット目`
      : `${planned}1セット目。終わったら「12回」のように回数を言ってください`;
  } else {
    $('nowDetail').textContent = '「今から懸垂します」のように種目を言ってください';
  }

  // 種目ごとにまとめた記録
  const groups = new Map();
  for (const s of sets) {
    if (!groups.has(s.exercise)) groups.set(s.exercise, []);
    groups.get(s.exercise).push(s);
  }
  const log = $('log');
  log.replaceChildren();
  for (const [ex, list] of [...groups].reverse()) {
    const li = document.createElement('li');
    const name = document.createElement('div');
    name.className = 'ex';
    name.textContent = ex;
    const row = document.createElement('div');
    row.className = 'sets';
    for (const s of list) {
      const b = document.createElement('button');
      b.className = 'set' + (s.id === lastFreshSetId ? ' fresh' : '');
      b.innerHTML = `<small>${s.setNo}</small>`;
      b.append(fmtSet(s));
      b.title = 'タップ2回で削除';
      b.onclick = () => confirmDelete(b, s);
      row.append(b);
    }
    li.append(name, row);
    log.append(li);
  }
  if (!sets.length) {
    const li = document.createElement('li');
    li.className = 'muted';
    li.textContent = 'まだ記録がありません';
    log.append(li);
  }
  tick();
}

function confirmDelete(btn, set) {
  if (btn.dataset.armed) {
    api(`/api/sets/${set.id}`, { method: 'DELETE' }).then(setState);
    return;
  }
  btn.dataset.armed = '1';
  const original = btn.innerHTML;
  btn.textContent = 'もう一度タップで削除';
  setTimeout(() => { delete btn.dataset.armed; btn.innerHTML = original; }, 2500);
}

function renderMenu() {
  if (!menu) return;
  renderParts();
  $('menuComment').textContent = menu.comment || '';
  const cur = state.session && !state.session.endedAt ? state.session.currentExercise : null;
  const items = $('menuItems');
  items.replaceChildren();
  for (const it of menu.items) {
    const done = state.sets.filter((s) => s.exercise === it.exercise).length;
    const li = document.createElement('li');
    if (it.exercise === cur) li.className = 'current';
    else if (done >= it.sets) li.className = 'done';
    const pips = Array.from({ length: Math.max(it.sets, done) }, (_, i) => `<i class="${i < done ? 'on' : ''}"></i>`).join('');
    const target = [
      it.weight != null ? `${it.perHand ? '片手' : ''}${it.weight}kg` : null,
      it.reps != null ? `${it.reps}回` : null,
      `${it.sets}セット`,
    ].filter(Boolean).join(' × ');
    const last = it.last ? `（前回 ${fmtSet(it.last)}）` : '';
    li.innerHTML = `<div class="mi-top"><span></span><span class="pips">${pips}</span></div>
      <div class="mi-target"></div>${it.note ? '<div class="mi-note"></div>' : ''}`;
    li.querySelector('.mi-top span').textContent = it.exercise;
    li.querySelector('.mi-target').textContent = `${target}${last}`;
    if (it.note) li.querySelector('.mi-note').textContent = it.note;
    items.append(li);
  }
}

// ---------- 鍛える部位の指定 ----------
const ALL_PARTS = ['胸', '背中', '肩', '脚', '腕', '腹'];

function renderParts() {
  const mode = menu.mode ?? (menu.requestedParts ? 'parts' : 'auto');
  const picked = new Set(mode === 'full' ? [] : menu.parts);
  const full = document.createElement('button');
  full.className = 'part full';
  full.textContent = '全身';
  full.setAttribute('aria-pressed', String(mode === 'full'));
  full.onclick = () => setParts(mode === 'full' ? null : 'full');
  $('menuParts').replaceChildren(full, ...ALL_PARTS.map((p) => {
    const b = document.createElement('button');
    b.className = 'part';
    b.textContent = p;
    b.setAttribute('aria-pressed', String(picked.has(p)));
    b.onclick = () => togglePart(p);
    return b;
  }));
  $('menuMode').textContent = {
    full: '全身モード',
    parts: '部位を指定中',
    auto: 'おまかせ（日が空いた部位）・タップで指定',
  }[mode];
  $('menuAuto').hidden = mode === 'auto';
}

async function togglePart(p) {
  let next;
  if (menu.mode === 'full' || !menu.requestedParts) {
    next = [p]; // おまかせ中・全身モード中に押したら、その部位だけを指定
  } else {
    const set = new Set(menu.requestedParts);
    set.has(p) ? set.delete(p) : set.add(p);
    next = ALL_PARTS.filter((x) => set.has(x));
  }
  await setParts(next.length ? next : null);
}

async function setParts(parts) {
  $('menuParts').classList.add('busy');
  try {
    menu = await api('/api/menu', { method: 'POST', body: { parts } });
    renderMenu();
  } catch (err) {
    showReply(`メニューを作れませんでした (${err.message})`, true);
  } finally {
    $('menuParts').classList.remove('busy');
  }
}
$('menuAuto').onclick = () => setParts(null);

function tick() {
  const { session, sets } = state;
  if (!session) {
    $('elapsed').textContent = '0:00';
    $('rest').textContent = '—';
    return;
  }
  const end = session.endedAt ? new Date(session.endedAt) : new Date();
  $('elapsed').textContent = fmtDuration(end - new Date(session.startedAt));
  const last = sets.at(-1);
  $('rest').textContent = last && !session.endedAt ? fmtDuration(Date.now() - new Date(last.createdAt)) : '—';
}
setInterval(tick, 500);

function showHeard(text, interim) {
  for (const el of [$('heard'), $('brainHeard')]) {
    el.textContent = interim ? `${text}…` : `「${text}」`;
    el.classList.toggle('interim', interim);
    el.classList.remove('muted');
  }
}

// 脳トレを開いている間は、返事を脳トレの画面にも出す
function showReply(text, warn) {
  for (const el of [$('reply'), $('brainReply')]) {
    el.textContent = text || '';
    el.classList.toggle('warn', !!warn);
  }
}

// ---------- 脳トレ ----------
const brain = createBrain({ api, speak: (t) => speak(t), getRest: () => $('rest').textContent, onReply: showReply });
$('brainBtn').onclick = () => brain.open();

// ---------- 読み上げ ----------
let ttsOn = localStorage.getItem('tts') !== 'off';
function renderTts() {
  $('ttsBtn').setAttribute('aria-pressed', String(ttsOn));
  $('ttsBtn').textContent = `読み上げ ${ttsOn ? 'オン' : 'オフ'}`;
}
$('ttsBtn').onclick = () => { ttsOn = !ttsOn; localStorage.setItem('tts', ttsOn ? 'on' : 'off'); renderTts(); };
renderTts();

function speak(text) {
  if (!ttsOn || !text || !('speechSynthesis' in window)) return;
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'ja-JP';
  u.rate = 1.15;
  // 自分の読み上げを聞き取ってしまわないよう、話している間は聞き取りを止める
  u.onstart = () => voice.pause();
  u.onend = u.onerror = () => voice.resume();
  speechSynthesis.cancel();
  speechSynthesis.speak(u);
}

// ---------- 音声認識（常に聞き取る） ----------
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const SILENCE_MS = 1200; // 途中結果がこの時間変わらなければ、言い終わったとみなす

const voice = {
  wanted: false,
  paused: false,
  rec: null,
  debounce: null,
  lastSent: { text: '', at: 0 },

  start() {
    if (!SR) {
      showReply('このブラウザは音声認識に対応していません。iPadのSafariかChromeで開いてください', true);
      return;
    }
    this.wanted = true;
    this.listen();
    keepAwake();
    renderMic();
  },
  stop() {
    this.wanted = false;
    clearTimeout(this.debounce);
    this.rec?.abort();
    renderMic();
  },
  pause() { this.paused = true; this.rec?.abort(); renderMic(); },
  resume() { this.paused = false; setTimeout(() => this.listen(), 300); renderMic(); },

  listen() {
    if (!this.wanted || this.paused || this.rec) return;
    const rec = new SR();
    rec.lang = 'ja-JP';
    rec.continuous = true;
    rec.interimResults = true;
    rec.onresult = (e) => {
      let finalText = '';
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) finalText += r[0].transcript;
        else interim += r[0].transcript;
      }
      clearTimeout(this.debounce);
      if (finalText) return this.commit(finalText);
      if (interim) {
        showHeard(interim, true);
        // iPadのSafariは確定（isFinal）をなかなか出さないので、無音が続いたら確定させる
        this.debounce = setTimeout(() => this.commit(interim), SILENCE_MS);
      }
    };
    rec.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        this.wanted = false;
        showReply('マイクが許可されていません。ブラウザの設定でマイクを許可してください', true);
      }
    };
    rec.onend = () => {
      this.rec = null;
      // 認識は数十秒で止まることがあるので、聞き取り中は自動で再開する
      if (this.wanted && !this.paused) setTimeout(() => this.listen(), 250);
      renderMic();
    };
    this.rec = rec;
    try { rec.start(); } catch { this.rec = null; }
    renderMic();
  },

  commit(text) {
    clearTimeout(this.debounce);
    text = text.trim();
    // 確定した文を取り込んだら、認識をやり直して次の発話を新しく聞く
    if (this.rec) { this.rec.onresult = null; this.rec.abort(); }
    if (!text) return;
    const now = Date.now();
    if (text === this.lastSent.text && now - this.lastSent.at < 3000) return;
    this.lastSent = { text, at: now };
    sendUtterance(text);
  },
};

function renderMic() {
  const btn = $('micBtn');
  btn.setAttribute('aria-pressed', String(voice.wanted));
  btn.classList.toggle('paused', voice.wanted && voice.paused);
  $('micLabel').textContent = !voice.wanted ? '聞き取りを開始' : voice.paused ? '読み上げ中…' : '聞き取り中（タップで停止）';
}
$('micBtn').onclick = () => (voice.wanted ? voice.stop() : voice.start());

// 画面を消さない
let wakeLock = null;
async function keepAwake() {
  try {
    if ('wakeLock' in navigator && !wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    }
  } catch { /* 対応していない端末では何もしない */ }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    refreshState();
    if (voice.wanted) { keepAwake(); voice.listen(); }
  }
});

// ---------- 文字入力・履歴 ----------
$('textForm').onsubmit = (e) => {
  e.preventDefault();
  const text = $('textInput').value.trim();
  if (!text) return;
  $('textInput').value = '';
  sendUtterance(text);
};

$('menuRefresh').onclick = () => loadMenu(true);

$('historyBtn').onclick = async () => {
  const list = await api('/api/history');
  const box = $('historyList');
  box.replaceChildren();
  if (!list.length) box.textContent = 'まだ記録がありません';
  for (const s of list) {
    const d = new Date(s.startedAt);
    const div = document.createElement('div');
    div.className = 'h-session';
    const byEx = new Map();
    for (const x of s.sets) {
      if (!byEx.has(x.exercise)) byEx.set(x.exercise, []);
      byEx.get(x.exercise).push(fmtSet(x));
    }
    div.innerHTML = '<div class="h-head"><span></span><span class="muted"></span></div><div class="h-body"></div>';
    div.querySelector('.h-head span').textContent =
      `${d.getMonth() + 1}/${d.getDate()}（${'日月火水木金土'[d.getDay()]}） ${s.parts.join('・') || '記録なし'}`;
    div.querySelector('.h-head .muted').textContent = s.minutes != null ? `${s.minutes}分・${s.sets.length}セット` : '実施中';
    div.querySelector('.h-body').textContent = [...byEx].map(([ex, v]) => `${ex}: ${v.join(' / ')}`).join('\n');
    div.querySelector('.h-body').style.whiteSpace = 'pre-line';
    box.append(div);
  }
  $('historyDialog').showModal();
};
$('historyClose').onclick = () => $('historyDialog').close();

// ---------- 起動 ----------
const today = new Date();
$('date').textContent = `${today.getMonth() + 1}月${today.getDate()}日（${'日月火水木金土'[today.getDay()]}）`;
renderMic();
refreshState();
loadMenu();
setInterval(() => { if (!voice.rec) refreshState(); }, 15000);
