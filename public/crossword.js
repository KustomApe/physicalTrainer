// 毎日のクロスワード。マスかカギを選び、答えを文字で入れる（iPadの日本語入力のまま打てる）。

const $ = (id) => document.getElementById(id);
let cw = null;          // サーバーから受け取った今日の盤面
let sel = null;         // 選んでいるカギ { n, dir }
let wrong = new Set();  // 答え合わせで間違っていたマス "r,c"

async function api(path, body) {
  const res = await fetch(path, body === undefined ? {} : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${res.status}`);
  return res.json();
}

const SMALL = { ァ: 'ア', ィ: 'イ', ゥ: 'ウ', ェ: 'エ', ォ: 'オ', ッ: 'ツ', ャ: 'ヤ', ュ: 'ユ', ョ: 'ヨ', ヮ: 'ワ', ヵ: 'カ', ヶ: 'ケ' };
function kana(s) {
  return [...s.replace(/[\u3041-\u3096]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60))]
    .map((c) => SMALL[c] ?? c)
    .filter((c) => /[\u30A1-\u30FAー]/.test(c));
}

const done = () => !!(cw?.solvedAt || cw?.revealed);
const cellsOf = (e) => Array.from({ length: e.len }, (_, i) => e.dir === 'across' ? [e.row, e.col + i] : [e.row + i, e.col]);
const selected = () => cw?.entries.find((e) => e.n === sel?.n && e.dir === sel?.dir);
const label = (e) => `${e.dir === 'across' ? 'ヨコ' : 'タテ'}${e.n}`;

// ---------- 表示 ----------
function renderMark() {
  const mark = $('crosswordMark');
  mark.textContent = cw?.solvedAt ? '✓' : cw?.streak ? `${cw.streak}日` : '';
  mark.title = cw?.streak ? `${cw.streak}日連続で解いています` : '';
}

function render() {
  renderMark();
  $('cwStatus').textContent = cw.solvedAt
    ? `クリア！ ${cw.streak}日連続`
    : cw.revealed ? '答えを表示中' : cw.streak ? `${cw.streak}日連続中` : '';

  const sel_ = selected();
  const active = new Set(sel_ ? cellsOf(sel_).map(([r, c]) => `${r},${c}`) : []);
  const numbers = new Map(cw.entries.map((e) => [`${e.row},${e.col}`, e.n]));
  const grid = $('cwGrid');
  grid.style.setProperty('--cols', cw.cols);
  grid.replaceChildren();
  for (let r = 0; r < cw.rows; r++) {
    for (let c = 0; c < cw.cols; c++) {
      const div = document.createElement('div');
      const k = `${r},${c}`;
      if (cw.blocks[r][c]) {
        div.className = 'cw-cell block';
      } else {
        div.className = 'cw-cell' + (active.has(k) ? ' active' : '') + (wrong.has(k) ? ' wrong' : '');
        const n = numbers.get(k);
        if (n) div.innerHTML = `<small>${n}</small>`;
        const mine = cw.filled[r][c];
        const answer = cw.solution?.[r][c];
        const span = document.createElement('span');
        span.textContent = mine || (cw.revealed ? answer : '');
        if (cw.revealed && mine !== answer) span.className = 'shown';
        div.append(span);
        div.onclick = () => pickCell(r, c);
      }
      grid.append(div);
    }
  }

  for (const dir of ['across', 'down']) {
    const list = $(dir === 'across' ? 'cwAcross' : 'cwDown');
    list.replaceChildren();
    for (const e of cw.entries.filter((x) => x.dir === dir)) {
      const li = document.createElement('li');
      const full = cellsOf(e).every(([r, c]) => cw.filled[r][c]);
      li.className = (sel_ === e ? 'active' : '') + (full ? ' filled' : '');
      li.innerHTML = '<b></b><span></span>';
      li.querySelector('b').textContent = e.n;
      li.querySelector('span').textContent = `${e.clue}（${e.len}文字）`;
      li.onclick = () => select(e);
      list.append(li);
    }
  }

  $('cwClue').textContent = sel_ ? `${label(sel_)}：${sel_.clue}（${sel_.len}文字）` : 'マスかカギをタップして選んでください';
  for (const id of ['cwInput', 'cwErase', 'cwCheck', 'cwReveal']) $(id).disabled = done();
  $('cwForm').querySelector('button:not([type])').disabled = done();
}

function message(text, warn = false) {
  $('cwMessage').textContent = text;
  $('cwMessage').classList.toggle('warn', warn);
}

// ---------- 選ぶ ----------
function select(e) {
  sel = { n: e.n, dir: e.dir };
  $('cwInput').value = '';
  render();
  if (!done()) $('cwInput').focus({ preventScroll: true });
}

// 同じマスをもう一度タップすると、ヨコとタテを切り替える
function pickCell(r, c) {
  const here = cw.entries.filter((e) => cellsOf(e).some(([rr, cc]) => rr === r && cc === c));
  if (!here.length) return;
  const cur = here.findIndex((e) => e.n === sel?.n && e.dir === sel?.dir);
  select(here[(cur + 1) % here.length]);
}

// 次のまだ埋まっていないカギへ
function nextEntry(from) {
  const i = cw.entries.indexOf(from);
  const order = [...cw.entries.slice(i + 1), ...cw.entries.slice(0, i)];
  return order.find((e) => cellsOf(e).some(([r, c]) => !cw.filled[r][c]));
}

// ---------- 入れる・消す ----------
// 保存は1つずつ順に送る（前の返事が後から届いて、その間に入れたマスを消さないように）
let saving = Promise.resolve();
function save() {
  saving = saving.then(saveNow, saveNow);
  return saving;
}

async function saveNow() {
  const wasSolved = !!cw.solvedAt;
  const sent = JSON.stringify(cw.filled);
  try {
    const res = await api('/api/crossword', { date: cw.date, filled: JSON.parse(sent) });
    // 返事を待つ間に入力が進んでいたら、手元の入力を残す（次の保存で送られる）
    if (JSON.stringify(cw.filled) !== sent) res.filled = cw.filled;
    cw = res;
  } catch (err) {
    message(`保存できませんでした (${err.message})`, true);
  }
  if (cw.solvedAt && !wasSolved) {
    sel = null;
    message(`クリア！ ${cw.streak}日連続です`);
  } else if (!cw.solvedAt && cw.filled.every((row, r) => row.every((v, c) => v || cw.blocks[r][c]))) {
    message('全部埋まりましたが、どこか違うようです。「答え合わせ」で確かめられます', true);
  }
  render();
}

$('cwForm').onsubmit = async (ev) => {
  ev.preventDefault();
  const e = selected();
  if (!e || done()) return;
  const chars = kana($('cwInput').value);
  if (!chars.length) return message('ひらがなかカタカナで入れてください', true);
  if (chars.length !== e.len) message(`${e.len}文字の言葉です（${chars.length}文字入れました）`, true);
  else message('');
  cellsOf(e).forEach(([r, c], i) => {
    if (chars[i]) { cw.filled[r][c] = chars[i]; wrong.delete(`${r},${c}`); }
  });
  $('cwInput').value = '';
  const next = chars.length === e.len ? nextEntry(e) : null;
  if (next) sel = { n: next.n, dir: next.dir };
  await save();
  if (selected() && !done()) $('cwInput').focus({ preventScroll: true });
};

$('cwErase').onclick = async () => {
  const e = selected();
  if (!e) return;
  for (const [r, c] of cellsOf(e)) { cw.filled[r][c] = ''; wrong.delete(`${r},${c}`); }
  message('');
  await save();
};

$('cwCheck').onclick = async () => {
  let list;
  try {
    ({ wrong: list } = await api('/api/crossword/check', { date: cw.date }));
  } catch (err) {
    return message(`答え合わせができませんでした (${err.message})`, true);
  }
  wrong = new Set(list.map(([r, c]) => `${r},${c}`));
  const empty = cw.filled.flat().filter((v, i) => !v && !cw.blocks.flat()[i]).length;
  message(wrong.size
    ? `${wrong.size}マス違っています（赤いマス）`
    : empty ? `ここまでは全部合っています（残り${empty}マス）` : '全部合っています', !!wrong.size);
  render();
};

// 押し間違えないよう、2回タップで答えを出す
$('cwReveal').onclick = async () => {
  const btn = $('cwReveal');
  if (!btn.dataset.armed) {
    btn.dataset.armed = '1';
    btn.textContent = 'もう一度タップで表示';
    setTimeout(() => { delete btn.dataset.armed; btn.textContent = '答えを見る'; }, 2500);
    return;
  }
  delete btn.dataset.armed;
  btn.textContent = '答えを見る';
  try {
    cw = await api('/api/crossword/reveal', { date: cw.date });
  } catch (err) {
    return message(`答えを出せませんでした (${err.message})`, true);
  }
  sel = null;
  wrong = new Set();
  message('薄い字が正解です。また明日挑戦しましょう');
  render();
};

// ---------- 開く・閉じる ----------
async function load() {
  cw = await api('/api/crossword');
  return cw;
}

$('crosswordBtn').onclick = async () => {
  const before = cw?.date;
  try {
    await load();
  } catch (err) {
    return;
  }
  if (cw.date !== before) { sel = null; wrong = new Set(); message(''); }
  render();
  $('crosswordDialog').showModal();
  if (!sel && !done()) select(cw.entries[0]);
};
$('cwClose').onclick = () => $('crosswordDialog').close();

load().then(renderMark).catch(() => {});
