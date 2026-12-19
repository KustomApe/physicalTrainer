// 食事の言い方を、ルールだけで記録の操作に変える（無料・すぐ反応）。
// 「朝ごはん 納豆ご飯と味噌汁」「鶏むね肉200グラム」「体重72.5キロ」「取り消し」「あと何食べたらいい？」

import { foodKey, scaleFood } from './foods.js';

export const MEALS = ['朝食', '昼食', '夕食', '間食'];

const MEAL_WORDS = [
  ['朝食', /(朝食|朝(?:ゴハン|ゴ飯|メシ|飯)|アサ(?:ゴハン|メシ)|モーニング|朝ニ|朝ハ|^朝)/],
  ['昼食', /(昼食|昼(?:ゴハン|ゴ飯|メシ|飯)|ヒル(?:ゴハン|メシ)|ランチ|昼ニ|昼ハ|^昼)/],
  ['夕食', /(夕食|夕飯|晩飯|(?:夕|晩|夜)(?:ゴハン|ゴ飯|メシ|飯)|(?:バン|ヨル)(?:ゴハン|メシ)|ディナー|夜ニ|夜ハ|^夜|^晩)/],
  ['間食', /(間食|カンショク|オヤツ|補食|ホショク|オ菓子)/],
];
// 食事の区切りを表す言葉は、食品名と取り違えないよう先に消す（「朝ごはん」の「ごはん」など）
const MEAL_STRIP = /(朝食|昼食|夕食|夕飯|晩飯|間食|(?:朝|昼|夕|晩|夜|アサ|ヒル|バン|ヨル)(?:ゴハン|ゴ飯|メシ|飯)|モーニング|ランチ|ディナー|オヤツ|補食)/g;

const UNDO = /(取リ消|取消|トリケシ|キャンセル|削除|サクジョ|ナシデ|ヤッパリナシ)/;
const ADVICE = /(何ヲ?食ベ|ナニヲ?タベ|何食ベ|ナニタベ|アト何|アトナニ|残リ|ノコリ|オススメ|足リナイ|タリナイ|アドバイス)/;
const WEIGHT = /(?:体重|タイジュウ)[ハガ]?(\d+(?:\.\d+)?)(?:kg|キロ)?/;

const KANJI_DIGITS = { 〇: 0, 零: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const COUNT_UNITS = '個|コ|杯|ハイ|枚|マイ|本|ホン|切レ|切|キレ|パック|皿|人前|缶|袋|貫|玉|丁|片|房|ツ|カップ|食|膳|大サジ|小サジ|粒|切';
const WORD_COUNTS = { ヒトツ: 1, フタツ: 2, ミッツ: 3, ヨッツ: 4, イッコ: 1, ニコ: 2, サンコ: 3, イッパイ: 1, ニハイ: 2, イッポン: 1, ニホン: 2, イチマイ: 1, ニマイ: 2 };

function kanjiToNumber(s) {
  let total = 0;
  let current = 0;
  for (const c of s) {
    if (c in KANJI_DIGITS) current = current * 10 + KANJI_DIGITS[c];
    else if (c === '十') { total += (current || 1) * 10; current = 0; }
    else if (c === '百') { total += (current || 1) * 100; current = 0; }
  }
  return total + current;
}

export function normalizeMeal(text) {
  let t = foodKey(text);
  // キログラムを先に置き換える（グラムを先にすると「キロg」が残る）
  t = t.replace(/キログラム|KG|Kg/g, 'kg').replace(/グラム/g, 'g');
  t = t.replace(new RegExp(`([〇零一二三四五六七八九十百]+)(?=g|kg|キロ|${COUNT_UNITS})`, 'g'), (m) => String(kanjiToNumber(m)));
  // 数字のすぐ後ろの「キロ」は重さ（「キロカロリー」は除く）
  t = t.replace(/(\d+(?:\.\d+)?)キロ(?!カロリ)/g, '$1kg');
  t = t.replace(/(\d+)点(\d+)/g, '$1.$2');
  return t;
}

export function mealOf(t) {
  for (const [meal, re] of MEAL_WORDS) if (re.test(t)) return meal;
  return null;
}

// 時刻から食事の区分を決める（言わなかったとき）
export function mealByTime(d) {
  const h = d.getHours() + d.getMinutes() / 60;
  if (h >= 4 && h < 10.5) return '朝食';
  if (h >= 10.5 && h < 15) return '昼食';
  if (h >= 15 && h < 17.5) return '間食';
  return '夕食';
}

// 量の言い方：「200g」「2個」「大盛り」「半分」「1/2丁」
export function parseAmount(region, food) {
  let units = null;
  let label = null;
  const grams = food.g > 0 && region.match(/(\d+(?:\.\d+)?)(k?)g/);
  if (grams) {
    const g = Number(grams[1]) * (grams[2] ? 1000 : 1);
    units = g / food.g;
    label = grams[2] ? `${Number(grams[1])}kg` : `${g}g`;
  } else {
    const frac = region.match(new RegExp(`(\\d+)/(\\d+)(${COUNT_UNITS})?`));
    const count = region.match(new RegExp(`(\\d+(?:\\.\\d+)?)(${COUNT_UNITS})`));
    const word = Object.keys(WORD_COUNTS).find((w) => region.includes(w));
    const unitWord = (spoken) => (spoken && !/^[ァ-ヶー]+$/.test(spoken) ? spoken : food.unit === 'g' ? '人前' : food.unit);
    if (frac && Number(frac[2])) {
      units = Number(frac[1]) / Number(frac[2]);
      label = `${frac[1]}/${frac[2]}${unitWord(frac[3])}`;
    } else if (count) {
      units = Number(count[1]);
      label = `${fmtNum(units)}${unitWord(count[2])}`;
    } else if (word) {
      units = WORD_COUNTS[word];
      label = `${units}${unitWord(null)}`;
    }
  }
  let mult = 1;
  let multLabel = '';
  if (/(特盛|トクモリ)/.test(region)) { mult = 2; multLabel = '特盛'; }
  else if (/(大盛|オオモリ)/.test(region)) { mult = 1.5; multLabel = '大盛り'; }
  else if (/(小盛|コモリ|少ナメ|スクナメ)/.test(region)) { mult = 0.7; multLabel = '少なめ'; }
  else if (/(半分|ハンブン|ハーフ)/.test(region)) { mult = 0.5; multLabel = '半分'; }
  if (units == null) {
    units = food.g > 0 ? food.def / food.g : 1;
    label = food.unit === 'g' || food.def !== food.g ? `${Math.round(food.def * mult)}g` : `1${food.unit}`;
    if (mult !== 1 && !(food.unit === 'g' || food.def !== food.g)) label = multLabel;
  } else if (multLabel) {
    label += multLabel;
  }
  return { units: units * mult, label };
}

function fmtNum(n) {
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
}

// 文中の食品を、位置の順に重ならないよう探す（長い言い方を優先）
export function findFoods(t, index) {
  const taken = new Array(t.length).fill(false);
  const hits = [];
  for (const { key, food } of index) {
    let from = 0;
    while (true) {
      const at = t.indexOf(key, from);
      if (at < 0) break;
      const end = at + key.length;
      if (!taken.slice(at, end).some(Boolean)) {
        for (let i = at; i < end; i++) taken[i] = true;
        hits.push({ at, end, food });
      }
      from = at + 1;
    }
  }
  return hits.sort((a, b) => a.at - b.at);
}

// 食品でも量でもない言葉が残っていたら、ルールで読めていない食品があるとみなす
const FILLER = new RegExp([
  '\\d+(?:\\.\\d+)?(?:g|kg)?(?:' + COUNT_UNITS + ')?', '特盛', '大盛リ?', '小盛リ?', '少ナメ', '半分', 'ハーフ', '/',
  '食ベ(?:マシタ|タ|マス|ル)?', 'タベ(?:マシタ|タ)?', '飲ミ(?:マシタ)?', '飲ン(?:ダ|デ)?', 'ノミ(?:マシタ)?', 'ノン(?:ダ)?',
  'デス', 'マシタ', 'マス', 'ダケ', 'モウ', 'マタ', 'サッキ', '今', 'イマ', 'チョット', 'スコシ', '少シ', 'カルク', '軽ク',
  'ツメタイ', '冷タイ', 'アタタカイ', '温カイ', 'アツイ', '熱イ', 'イツモノ', 'フツウノ', '普通ノ', 'ゼンブ', '全部', 'アト', 'ソレト', 'ソレカラ', '今日', 'キョウ', '朝', '昼', '夜', '晩', '夕', '記録', 'キロク', '追加', 'ツイカ', '入レテ', 'イレテ',
  ...Object.keys(WORD_COUNTS),
].join('|'), 'g');
const PARTICLES = /^[トヲニノデハモガヤカヨネオゴ、]*$/;

const isUnknown = (s) => s.length >= 2 && !PARTICLES.test(s);

export function leftoverText(t, hits) {
  const chunks = [];
  let pos = 0;
  for (const h of hits) { chunks.push(t.slice(pos, h.at)); pos = h.end; }
  chunks.push(t.slice(pos));
  // 食品のすぐ後ろの「と」「を」などのつなぎは除く
  const last = chunks.length - 1;
  return chunks
    .map((s, i) => (i > 0 ? s.replace(/^[トヲニノデモヤ]/, '') : s))
    .map((s, i) => (i < last ? s.replace(/[トヲニノデモヤ]$/, '') : s))
    .map((s) => s.replace(FILLER, ''))
    .filter(isUnknown);
}

// 知らない言葉が食品名に直接くっついていたら（「麻婆豆腐」の「麻婆」）、その食品ごと知らない料理とみなす
export function dropCompounds(t, hits) {
  return hits.filter((h, i) => {
    const before = t.slice(hits[i - 1]?.end ?? 0, h.at);
    const word = before.match(/[^トヲニノデモガ]+$/)?.[0] ?? '';
    return !(word && word === before.slice(-word.length) && isUnknown(word.replace(FILLER, '')) && !/\d/.test(word));
  });
}

// 1つの発話を操作にする。index は buildFoodIndex の結果。
export function parseMealUtterance(text, { index, now = new Date() } = {}) {
  const raw = normalizeMeal(text);
  if (!raw) return { type: 'unknown', unknown: [] };

  const w = raw.match(WEIGHT);
  if (w) return { type: 'weight', kg: Number(w[1]) };

  const meal = mealOf(raw);
  const t = raw.replace(MEAL_STRIP, ' ').replace(/ /g, '');
  const hits = dropCompounds(t, findFoods(t, index));

  if (!hits.length) {
    if (UNDO.test(t)) return { type: 'undo' };
    if (ADVICE.test(t)) return { type: 'advice' };
  }

  const items = hits.map((h, i) => {
    const region = t.slice(h.end, hits[i + 1]?.at ?? t.length);
    const { units, label } = parseAmount(region, h.food);
    return { name: h.food.name, amount: label, ...scaleFood(h.food, units) };
  });
  const unknown = leftoverText(t, hits);
  if (!items.length) return { type: 'unknown', meal: meal ?? mealByTime(now), items, unknown };
  return { type: 'add', meal: meal ?? mealByTime(now), items, unknown };
}
