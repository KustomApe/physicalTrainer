// 脳トレパズルの画面。休憩中に開いて、タッチでも声でも遊べる。

import { GAMES, gameById, makeQuestion, checkAnswer, findGame, nextLevel, press } from './puzzles.js';

const $ = (id) => document.getElementById(id);
const kata = (s) => s.normalize('NFKC').replace(/[\u3041-\u3096]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));

const OPEN_WORDS = /(脳トレ|ノウトレ|脳トレーニング|パズル)/;
const CLOSE_WORDS = /(ヤメ|止メ|閉ジ|トジテ|戻ル|モドル|オシマイ|^終ワリ$|^オワリ$|(脳トレ|ノウトレ|パズル)(ヲ)?(終ワ|オワ|終了))/;
// 脳トレ中でも、筋トレの記録らしい発話は記録の方に回す
const TRAINING_WORDS = /(\d+回|セット|kg|キロ|筋トレ|キントレ|トレーニング|イマカラ|今カラ|開始)/;
const SKIP_WORDS = /(パス|スキップ|ワカラナイ|分カラナイ|次ノ問題)/;
const AGAIN_WORDS = /(モウ一回|モウイッカイ|モウ一度|モウイチド|モウ1回|モウ1度|続ケ|ツヅケ|次|ツギ)/;
const RANDOM_WORDS = /(オマカセ|ランダム|ナンデモ|ドレデモ)/;

export function isBrainRequest(text) {
  const t = kata(text);
  return OPEN_WORDS.test(t) && !CLOSE_WORDS.test(t);
}

export function createBrain({ api, speak, getRest, onReply }) {
  const dialog = $('brainDialog');
  const body = $('brainBody');
  let stats = null;
  let view = 'home';
  let run = null; // { game, level, index, correct, startedAt, q, locked, misses, ... }
  let restTimer = null;
  let lastGame = null; // 結果画面の「もう一回」用

  const say = (text, warn = false) => onReply(text, warn);

  async function loadStats() {
    try { stats = await api('/api/brain'); } catch { stats = stats ?? { games: {}, todayPlays: 0, streak: 0 }; }
  }

  async function open(gameId = null) {
    if (!dialog.open) dialog.showModal();
    restTimer ??= setInterval(() => { $('brainRest').textContent = getRest(); }, 500);
    await loadStats();
    if (gameId) start(gameId);
    else home();
  }

  function close() {
    clearInterval(restTimer);
    restTimer = null;
    clearTimeout(run?.timer);
    run = null;
    view = 'home';
    if (dialog.open) dialog.close();
  }
  dialog.addEventListener('close', () => { if (run || restTimer) close(); });
  $('brainClose').onclick = close;

  // ---------- ホーム（パズルを選ぶ） ----------
  function home() {
    view = 'home';
    clearTimeout(run?.timer);
    run = null;
    $('brainTitle').textContent = '脳トレ';
    $('brainInfo').textContent = stats ? `今日 ${stats.todayPlays}回${stats.streak ? `・${stats.streak}日連続` : ''}` : '';
    const grid = el('div', 'brain-games');
    for (const g of GAMES) {
      const s = stats?.games?.[g.id];
      const b = el('button', 'brain-game');
      b.append(el('div', 'bg-name', g.name), el('div', 'bg-desc muted', g.desc));
      const meta = [`Lv${nextLevel(g.id, s?.last)}`];
      if (s?.last) meta.push(`前回 ${resultText(g, s.last)}`);
      b.append(el('div', 'bg-meta', meta.join(' ・ ')));
      b.onclick = () => start(g.id);
      grid.append(b);
    }
    body.replaceChildren(grid, el('p', 'muted brain-hint', '「計算」「重さくらべ」のようにパズルの名前を話しても始められます。答えも声で言えます（「パス」で飛ばす、「やめる」で閉じる）'));
    say('');
  }

  function resultText(g, r) {
    // 時間を競うパズルは、最後までできたら正解数が1以上（ミスがあっても）、ギブアップは0
    if (g.input === 'grid' || g.input === 'lights') return r.correct > 0 ? fmtSec(r.ms) : 'ギブアップ';
    return `${r.correct}/${r.total}`;
  }

  // ---------- 1回分（数問）を遊ぶ ----------
  function start(gameId) {
    const g = gameById(gameId);
    if (!g) return home();
    lastGame = g.id;
    clearTimeout(run?.timer);
    run = { g, level: nextLevel(g.id, stats?.games?.[g.id]?.last), index: 0, correct: 0, total: g.rounds, startedAt: Date.now() };
    view = 'play';
    $('brainTitle').textContent = g.name;
    nextQuestion();
  }

  function nextQuestion() {
    const { g, level } = run;
    const q = makeQuestion(g.id, level);
    run.q = q;
    run.locked = false;
    $('brainInfo').textContent = `Lv${level}${g.rounds > 1 ? ` ・ ${run.index + 1} / ${g.rounds}問` : ''}`;
    say('');
    const render = { number: renderTyped, digits: renderMemory, choice: renderChoice, grid: renderSchulte, lights: renderLights }[g.input];
    render(q);
  }

  function renderTyped(q) {
    const prompt = el('div', 'bq-prompt', q.text);
    body.replaceChildren(prompt, answerForm());
    speak(q.say);
  }

  function renderMemory(q) {
    run.locked = true; // 表示中は答えを受け付けない
    const show = el('div', 'bq-prompt bq-digits', q.digits);
    const bar = el('div', 'bq-bar');
    bar.style.animationDuration = `${q.showMs}ms`;
    body.replaceChildren(el('div', 'bq-sub muted', '覚えてください'), show, bar);
    run.timer = setTimeout(() => {
      run.locked = false;
      body.replaceChildren(el('div', 'bq-prompt', q.reverse ? '逆から？' : '何でしたか？'), el('div', 'bq-sub muted', q.text), answerForm(true));
      speak(q.say || '何でしたか？');
    }, q.showMs);
  }

  function answerForm(digits = false) {
    const form = el('form', 'bq-form');
    const input = el('input');
    input.inputMode = digits ? 'numeric' : 'text';
    input.autocomplete = 'off';
    input.placeholder = '答えを入力・または声で';
    const ok = el('button', 'chip', '答える');
    const skip = el('button', 'chip', 'パス');
    skip.type = 'button';
    skip.onclick = () => answer(false, true);
    form.onsubmit = (e) => {
      e.preventDefault();
      const v = input.value.trim();
      if (!v) return;
      input.value = '';
      submit(v);
    };
    form.append(input, ok, skip);
    // iPadではキーボードが画面をふさぐので、自動では開かない
    if (!matchMedia('(pointer: coarse)').matches) setTimeout(() => input.focus(), 50);
    return form;
  }

  function renderChoice(q) {
    const parts = [];
    if (q.game === 'stroop') {
      const w = el('div', 'bq-prompt bq-stroop', q.word);
      w.style.color = q.ink;
      parts.push(el('div', 'bq-sub', q.text), w);
    } else {
      const hints = el('ul', 'bq-hints');
      for (const h of q.hints) hints.append(el('li', '', h));
      parts.push(hints, el('div', 'bq-prompt bq-question', q.text));
      speak(q.say || q.text); // 画面を見なくても解けるよう、ヒントごと読み上げる
    }
    const choices = el('div', 'bq-choices');
    for (const c of q.choices) {
      const b = el('button', 'chip bq-choice', c);
      b.onclick = () => submit(c);
      choices.append(b);
    }
    const skip = el('button', 'link', 'パス');
    skip.onclick = () => answer(false, true);
    body.replaceChildren(...parts, choices, skip);
  }

  function renderSchulte(q) {
    run.next = q.descending ? q.cells.length : 1;
    run.misses = 0;
    const grid = el('div', 'bq-grid');
    grid.style.gridTemplateColumns = `repeat(${q.size}, 1fr)`;
    const status = el('div', 'bq-sub muted', q.text);
    for (const n of q.cells) {
      const b = el('button', 'bq-cell', String(n));
      b.onclick = () => {
        if (n !== run.next) {
          run.misses++;
          b.classList.remove('miss');
          void b.offsetWidth;
          b.classList.add('miss');
          return;
        }
        b.classList.add('hit');
        b.disabled = true;
        run.next += q.descending ? -1 : 1;
        const left = q.descending ? run.next : q.cells.length - run.next + 1;
        status.textContent = left ? `次は ${run.next}（ミス ${run.misses}）` : '';
        // ミスが多くても最後まで押せたらクリア（0はギブアップの印なので1は残す）
        if (!left) finish(Math.max(1, q.cells.length - run.misses), q.cells.length);
      };
      grid.append(b);
    }
    body.replaceChildren(status, grid);
    speak(q.say);
  }

  function renderLights(q) {
    run.board = q.board;
    run.moves = 0;
    const status = el('div', 'bq-sub muted', q.text);
    const grid = el('div', 'bq-grid bq-lights');
    grid.style.gridTemplateColumns = `repeat(${q.size}, 1fr)`;
    const draw = () => {
      grid.replaceChildren(...run.board.map((on, i) => {
        const b = el('button', `bq-cell${on ? ' on' : ''}`);
        b.setAttribute('aria-label', on ? '点灯' : '消灯');
        b.onclick = () => {
          run.board = press(run.board, q.size, i);
          run.moves++;
          status.textContent = `${run.moves}手（目安 ${q.par}手）`;
          draw();
          if (run.board.every((x) => !x)) finish(1, 1);
        };
        return b;
      }));
    };
    draw();
    const giveUp = el('button', 'link', 'ギブアップ');
    giveUp.onclick = () => finish(0, 1);
    body.replaceChildren(status, grid, giveUp);
    speak(q.say);
  }

  // ---------- 答え合わせ ----------
  function submit(text) {
    if (!run || run.locked) return;
    const ok = checkAnswer(run.q, text);
    if (ok == null) return say(`「${text}」は答えとして読めませんでした`, true);
    answer(ok);
  }

  function answer(ok, skipped = false) {
    if (!run || run.locked) return;
    run.locked = true;
    if (ok) run.correct++;
    const ans = run.q.answer;
    const msg = ok ? '正解！' : `${skipped ? 'パス。' : '残念。'}正解は ${ans}`;
    say(msg, !ok);
    speak(ok ? '正解' : `正解は${ans}`);
    run.index++;
    run.timer = setTimeout(() => {
      if (run.index >= run.g.rounds) finish(run.correct, run.g.rounds);
      else nextQuestion();
    }, ok ? 800 : 1800);
  }

  async function finish(correct, total) {
    const { g, level, startedAt, misses = 0 } = run;
    clearTimeout(run.timer);
    const ms = Date.now() - startedAt;
    const result = { game: g.id, level, correct, total, ms };
    run = null;
    view = 'result';
    try {
      stats = await api('/api/brain', { method: 'POST', body: result });
    } catch (err) {
      say(`結果を保存できませんでした (${err.message})`, true);
    }
    const next = nextLevel(g.id, result);
    const timed = g.input === 'grid' || g.input === 'lights';
    const headline = timed
      ? (correct ? `クリア ${fmtSec(ms)}` : 'ギブアップ')
      : `${correct} / ${total} 正解`;
    const sub = [
      timed ? (g.input === 'grid' ? `ミス ${misses}` : null) : `${fmtSec(ms)}`,
      next > level ? `次は Lv${next} に上がります` : next < level ? `次は Lv${next} で練習` : `次も Lv${next}`,
    ].filter(Boolean).join(' ・ ');
    const best = stats?.games?.[g.id]?.best;
    const again = el('button', 'chip', 'もう一回');
    again.onclick = () => start(g.id);
    const back = el('button', 'chip', 'ほかのパズル');
    back.onclick = home;
    $('brainInfo').textContent = `Lv${level}`;
    body.replaceChildren(
      el('div', 'bq-prompt', headline),
      el('div', 'bq-sub muted', sub),
      ...(best ? [el('div', 'bq-sub muted', `自己ベスト Lv${best.level} ・ ${fmtSec(best.ms)}`)] : []),
      el('div', 'bq-actions', again, back),
    );
    speak(`${headline}。${next > level ? 'レベルアップです' : ''}`);
  }

  // ---------- 声での操作 ----------
  function handleVoice(text) {
    const t = kata(text).replace(/[\s、。]/g, '');
    if (CLOSE_WORDS.test(t)) { close(); onReply('脳トレを閉じました'); return true; }
    if (TRAINING_WORDS.test(t)) return false;
    if (view !== 'play') {
      const g = findGame(text);
      if (g) { start(g.id); return true; }
      if (RANDOM_WORDS.test(t)) { start(GAMES[Math.floor(Math.random() * GAMES.length)].id); return true; }
      if (view === 'result' && AGAIN_WORDS.test(t)) { start(lastGame ?? GAMES[0].id); return true; }
      say('「計算」のようにパズルの名前を言ってください', true);
      return true;
    }
    if (run.g.input === 'grid' || run.g.input === 'lights') {
      if (/ギブアップ|アキラメ|諦メ/.test(t) || SKIP_WORDS.test(t)) finish(0, run.g.input === 'grid' ? run.q.cells.length : 1);
      else say('このパズルはタッチで遊びます', true);
      return true;
    }
    if (SKIP_WORDS.test(t)) { answer(false, true); return true; }
    submit(text);
    return true;
  }

  return { open, close, handleVoice, isOpen: () => dialog.open };
}

function el(tag, className = '', text = null) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text != null) e.textContent = text;
  return e;
}

function fmtSec(ms) {
  const s = ms / 1000;
  return s < 60 ? `${s.toFixed(1)}秒` : `${Math.floor(s / 60)}分${String(Math.round(s % 60)).padStart(2, '0')}秒`;
}
