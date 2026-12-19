// 食事AIの画面。話す・文字・写真・手入力で記録し、1日の合計と目標までの残りを出す。

const $ = (id) => document.getElementById(id);
const WEEK = '日月火水木金土';
let day = null;
let viewDate = localDate(new Date());
let viewingToday = true; // 今日を見ているあいだは、日付が変わったら翌日に移る

// 画面を開いたまま日付をまたいだら、今日の画面に切り替える
function followToday() {
  const today = localDate(new Date());
  if (viewingToday && viewDate !== today) { viewDate = today; return true; }
  return false;
}
let freshIds = new Set();

function localDate(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

async function api(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: { 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `${res.status}`);
  return body;
}

async function load() {
  followToday();
  setDay(await api(`/api/meals?date=${viewDate}`));
}

function setDay(d) {
  const before = new Set((day?.date === d.date ? day.items : []).map((i) => i.id));
  freshIds = day?.date === d.date ? new Set(d.items.filter((i) => !before.has(i.id)).map((i) => i.id)) : new Set();
  day = d;
  render();
}

// ---------- 表示 ----------
const fmt = (n) => Math.round(n).toLocaleString('ja-JP');

function render() {
  const d = new Date(`${day.date}T12:00:00`);
  const isToday = day.date === localDate(new Date());
  $('date').textContent = `${d.getMonth() + 1}月${d.getDate()}日（${WEEK[d.getDay()]}）${isToday ? '' : ' ・過去の日'}`;
  $('nextDay').disabled = isToday;
  $('aiBadge').hidden = !day.ai;
  $('photoBtn').hidden = !day.ai;

  const { totals, targets } = day;
  $('kcal').textContent = fmt(totals.kcal);
  $('kcalTarget').textContent = targets ? ` / ${fmt(targets.kcal)} kcal` : ' kcal';
  setBar($('kcalBar'), totals.kcal, targets?.kcal);

  const pfc = [['タンパク質', 'protein', 'p'], ['脂質', 'fat', 'f'], ['炭水化物', 'carbs', 'c']];
  $('pfc').replaceChildren(...pfc.map(([label, key, cls]) => {
    const row = document.createElement('div');
    row.className = `pfc-row ${cls}`;
    row.innerHTML = '<div class="pfc-head"><span></span><span class="muted"></span></div><div class="bar-track"><div class="bar-fill"></div></div>';
    row.querySelector('.pfc-head span').textContent = label;
    row.querySelector('.pfc-head .muted').textContent = targets ? `${fmt(totals[key])} / ${targets[key]} g` : `${fmt(totals[key])} g`;
    setBar(row.querySelector('.bar-fill'), totals[key], targets?.[key]);
    return row;
  }));

  const w = day.weight;
  $('weight').textContent = w ? `${w.kg}kg` : '—';
  $('weightDiff').textContent = !w ? '「体重72キロ」で記録'
    : w.date !== day.date ? `${Number(w.date.slice(5, 7))}/${Number(w.date.slice(8))}の記録`
      : w.weekDiff != null ? `1週間で ${w.weekDiff > 0 ? '+' : ''}${w.weekDiff}kg` : '今日の記録';
  $('advice').textContent = day.advice;
  $('goalLine').textContent = targets
    ? `目標: ${{ cut: '減量', keep: '維持', bulk: '増量' }[day.goal]}${day.trained ? '・筋トレした日' : ''}（設定で変更）`
    : '';

  renderMeals();
}

function setBar(el, value, target) {
  if (!target) { el.style.width = '0%'; el.classList.remove('over'); return; }
  el.style.width = `${Math.min(100, (value / target) * 100)}%`;
  el.classList.toggle('over', value > target * 1.05);
}

function renderMeals() {
  const box = $('meals');
  box.replaceChildren();
  for (const meal of day.meals) {
    const list = day.items.filter((i) => i.meal === meal);
    const sec = document.createElement('div');
    sec.className = 'meal';
    const k = list.reduce((s, i) => s + i.kcal, 0);
    const p = list.reduce((s, i) => s + i.protein, 0);
    sec.innerHTML = '<div class="meal-head"><span></span><span class="muted"></span></div><ul></ul>';
    sec.querySelector('.meal-head span').textContent = meal;
    sec.querySelector('.meal-head .muted').textContent = list.length ? `${fmt(k)}kcal・P${fmt(p)}g` : 'まだなし';
    const ul = sec.querySelector('ul');
    for (const it of list) {
      const li = document.createElement('li');
      li.className = 'item' + (freshIds.has(it.id) ? ' fresh' : '');
      li.innerHTML = '<button class="item-btn"><span class="iname"></span><span class="iamt muted"></span><span class="ikcal"></span><span class="ip muted"></span></button>';
      li.querySelector('.iname').textContent = it.name + (it.source === 'ai' || it.source === 'photo' ? ' ✦' : '');
      li.querySelector('.iamt').textContent = it.amount ?? '';
      li.querySelector('.ikcal').textContent = `${fmt(it.kcal)}kcal`;
      li.querySelector('.ip').textContent = `P${it.protein} F${it.fat} C${it.carbs}`;
      const btn = li.querySelector('button');
      btn.title = 'タップ2回で削除';
      btn.onclick = () => confirmDelete(btn, it);
      ul.append(li);
    }
    box.append(sec);
  }
  if (day.items.some((i) => i.source === 'ai' || i.source === 'photo')) {
    const note = document.createElement('p');
    note.className = 'muted small';
    note.textContent = '✦ はAIの見積もり（目安）';
    box.append(note);
  }
}

function confirmDelete(btn, item) {
  if (btn.dataset.armed) {
    api(`/api/meals/items/${item.id}?date=${day.date}`, { method: 'DELETE' }).then(setDay);
    return;
  }
  btn.dataset.armed = '1';
  btn.classList.add('armed');
  const name = btn.querySelector('.iname');
  const original = name.textContent;
  name.textContent = 'もう一度タップで削除';
  setTimeout(() => { delete btn.dataset.armed; btn.classList.remove('armed'); name.textContent = original; }, 2500);
}

function showHeard(text, interim) {
  const el = $('heard');
  el.textContent = interim ? `${text}…` : `「${text}」`;
  el.classList.toggle('interim', interim);
  el.classList.remove('muted');
}

function showReply(text, warn) {
  $('reply').textContent = text || '';
  $('reply').classList.toggle('warn', !!warn);
}

// ---------- 記録 ----------
async function sendText(text) {
  if (followToday()) await load();
  showHeard(text, false);
  showReply('…');
  try {
    const out = await api('/api/meals/utterance', { method: 'POST', body: { text, date: viewDate } });
    setDay(out.day);
    showReply(out.reply, out.action?.type === 'unknown' && out.source !== 'ai');
    // 読めなかった食品は、手入力の名前に入れておく
    const unknown = out.action?.unknown;
    if (!day.ai && unknown?.length) $('manualForm').elements.name.value = unknown[0];
  } catch (err) {
    showReply(`記録できませんでした (${err.message})`, true);
  }
}

$('textForm').onsubmit = (e) => {
  e.preventDefault();
  const text = $('textInput').value.trim();
  if (!text) return;
  $('textInput').value = '';
  sendText(text);
};

// 写真：長い辺1024pxのJPEGに縮めてから送る
$('photoInput').onchange = async () => {
  const file = $('photoInput').files[0];
  $('photoInput').value = '';
  if (!file) return;
  if (followToday()) await load();
  showHeard('写真', false);
  showReply('写真から見積もっています…');
  try {
    const image = await shrink(file, 1024);
    const out = await api('/api/meals/photo', { method: 'POST', body: { image, mediaType: 'image/jpeg', date: viewDate } });
    setDay(out.day);
    showReply(out.reply);
  } catch (err) {
    showReply(`写真から記録できませんでした (${err.message})`, true);
  }
};

async function shrink(file, max) {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.8).split(',')[1];
}

// ---------- 手入力 ----------
const mealSelect = $('manualForm').elements.meal;
function openManual() {
  if (!mealSelect.options.length) {
    for (const m of day.meals) mealSelect.append(new Option(m, m));
  }
  const h = new Date().getHours() + new Date().getMinutes() / 60;
  mealSelect.value = h >= 4 && h < 10.5 ? '朝食' : h < 15 && h >= 10.5 ? '昼食' : h >= 15 && h < 17.5 ? '間食' : '夕食';
  $('manualDialog').showModal();
}
$('manualBtn').onclick = openManual;
$('manualClose').onclick = () => $('manualDialog').close();
$('manualForm').onsubmit = async (e) => {
  e.preventDefault();
  if (followToday()) await load();
  const f = $('manualForm').elements;
  const body = {
    date: viewDate, meal: f.meal.value, name: f.name.value, amount: f.amount.value,
    kcal: Number(f.kcal.value), protein: Number(f.protein.value), fat: Number(f.fat.value), carbs: Number(f.carbs.value),
    save: f.save.checked,
  };
  try {
    setDay(await api('/api/meals/items', { method: 'POST', body }));
    showReply(`${body.meal}に${body.name}（${Math.round(body.kcal)}kcal）を記録しました`);
    $('manualForm').reset();
    $('manualDialog').close();
  } catch (err) {
    showReply(`記録できませんでした (${err.message})`, true);
  }
};

// ---------- 設定 ----------
const GOALS = [['cut', '減量'], ['keep', '維持'], ['bulk', '増量']];
async function openSettings() {
  $('goals').replaceChildren(...GOALS.map(([key, label]) => {
    const b = document.createElement('button');
    b.className = 'part';
    b.textContent = label;
    b.setAttribute('aria-pressed', String(day.goal === key));
    b.onclick = async () => {
      setDay(await api('/api/meals/settings', { method: 'POST', body: { goal: key, date: viewDate } }));
      openSettings();
    };
    return b;
  }));
  const foods = await api('/api/meals/foods');
  const ul = $('foods');
  ul.replaceChildren();
  if (!foods.length) ul.innerHTML = '<li class="muted small">まだありません。手入力やAIで記録した食品がここに増えます</li>';
  for (const f of foods) {
    const li = document.createElement('li');
    li.innerHTML = '<span></span><span class="muted small"></span><button class="link">削除</button>';
    li.querySelector('span').textContent = f.name;
    li.querySelector('.muted').textContent = `1${f.unit} ${Math.round(f.kcal)}kcal・P${f.protein}${f.source === 'ai' ? '（AI）' : ''}`;
    li.querySelector('button').onclick = async () => {
      await api(`/api/meals/foods?name=${encodeURIComponent(f.name)}`, { method: 'DELETE' });
      openSettings();
    };
    ul.append(li);
  }
  if (!$('settingsDialog').open) $('settingsDialog').showModal();
}
$('settingsBtn').onclick = openSettings;
$('settingsClose').onclick = () => $('settingsDialog').close();

// ---------- 日付 ----------
function shiftDay(n) {
  const d = new Date(`${viewDate}T12:00:00`);
  d.setDate(d.getDate() + n);
  const next = localDate(d);
  if (next > localDate(new Date())) return;
  viewDate = next;
  viewingToday = next === localDate(new Date());
  showReply('');
  load();
}
$('prevDay').onclick = () => shiftDay(-1);
$('nextDay').onclick = () => shiftDay(1);

// ---------- 音声（ボタンを押して1回話す） ----------
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec = null;
let silence = null;

function stopListening() {
  clearTimeout(silence);
  if (rec) { rec.onresult = null; rec.onend = null; rec.abort(); rec = null; }
  renderMic();
}

$('micBtn').onclick = () => {
  if (rec) return stopListening();
  if (!SR) return showReply('このブラウザは音声認識に対応していません。文字で入力してください', true);
  rec = new SR();
  rec.lang = 'ja-JP';
  rec.continuous = true;
  rec.interimResults = true;
  let text = '';
  const commit = () => {
    const t = text.trim();
    stopListening();
    if (t) sendText(t);
  };
  rec.onresult = (e) => {
    text = [...e.results].map((r) => r[0].transcript).join('');
    showHeard(text, true);
    clearTimeout(silence);
    // 言い終わって少し黙ったら確定する（iPadのSafariは確定をなかなか出さないため）
    silence = setTimeout(commit, 1500);
  };
  rec.onerror = (e) => {
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed') showReply('マイクが許可されていません', true);
  };
  rec.onend = commit;
  try { rec.start(); } catch { rec = null; }
  renderMic();
};

function renderMic() {
  $('micBtn').setAttribute('aria-pressed', String(!!rec));
  $('micLabel').textContent = rec ? '聞いています（タップで止める）' : '話して記録';
}

// ---------- 起動 ----------
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') load();
});
renderMic();
load();
