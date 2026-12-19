// 種目カタログと、音声認識の結果から種目名を探すための正規化処理。

export const PARTS = ['胸', '背中', '肩', '脚', '腕', '腹'];
export const MAIN_PARTS = ['胸', '背中', '肩', '脚', '腕'];

// name: 表示名 / part: 部位 / aliases: 言い方のゆれ / timed: 秒数で記録する種目
export const CATALOG = [
  // 胸
  { name: 'ベンチプレス', part: '胸', aliases: ['ベンチ'] },
  { name: 'ダンベルプレス', part: '胸', aliases: [] },
  { name: 'インクラインダンベルプレス', part: '胸', aliases: ['インクラインプレス', 'インクライン'] },
  { name: 'ダンベルフライ', part: '胸', aliases: ['フライ'] },
  { name: '腕立て伏せ', part: '胸', aliases: ['腕立て', 'ウデタテ', 'プッシュアップ'] },
  { name: 'ディップス', part: '胸', aliases: ['ディップ'] },
  // 背中
  { name: '懸垂', part: '背中', aliases: ['ケンスイ', 'チンニング', 'プルアップ', 'チンアップ'] },
  { name: 'ダンベルベントオーバーロー', part: '背中', aliases: ['ベントオーバーロー', 'ベントオーバー', 'ダンベルロー', 'ワンハンドロー'] },
  { name: 'デッドリフト', part: '背中', aliases: ['デッド'] },
  { name: 'ラットプルダウン', part: '背中', aliases: ['ラットプル'] },
  { name: 'シーテッドロー', part: '背中', aliases: ['シーテッドロウ'] },
  // 肩
  { name: 'サイドレイズ', part: '肩', aliases: ['ラテラルレイズ', 'サイドレイズ'] },
  { name: 'ショルダープレス', part: '肩', aliases: ['ショルダー'] },
  { name: 'リアレイズ', part: '肩', aliases: ['リアデルト'] },
  { name: 'フロントレイズ', part: '肩', aliases: [] },
  { name: 'アップライトロー', part: '肩', aliases: [] },
  // 脚
  { name: 'スクワット', part: '脚', aliases: [] },
  { name: 'ブルガリアンスクワット', part: '脚', aliases: ['ブルガリアン'] },
  { name: 'ランジ', part: '脚', aliases: [] },
  { name: 'レッグプレス', part: '脚', aliases: [] },
  { name: 'ルーマニアンデッドリフト', part: '脚', aliases: ['ルーマニアン', 'RDL'] },
  { name: 'カーフレイズ', part: '脚', aliases: ['カーフ'] },
  // 腕
  { name: 'ダンベルカール', part: '腕', aliases: ['アームカール', 'バーベルカール', 'カール'] },
  { name: 'ハンマーカール', part: '腕', aliases: ['ハンマー'] },
  { name: 'フレンチプレス', part: '腕', aliases: ['トライセプスエクステンション', 'エクステンション'] },
  { name: 'キックバック', part: '腕', aliases: [] },
  // 腹
  { name: 'クランチ', part: '腹', aliases: ['腹筋'] },
  { name: 'レッグレイズ', part: '腹', aliases: [] },
  { name: 'プランク', part: '腹', aliases: [], timed: true },
  { name: 'アブローラー', part: '腹', aliases: ['腹筋ローラー', 'アブロ'] },
];

// ひらがな→カタカナ（「けんすい」と「ケンスイ」を同じに扱う）
export function toKatakana(s) {
  return s.replace(/[\u3041-\u3096]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));
}

const KANJI_DIGITS = { 〇: 0, 零: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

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

// 音声認識の結果を、パターンで読みやすい形にそろえる。
export function normalize(text) {
  let t = text.normalize('NFKC');
  t = t.replace(/[\s、。,!?「」]/g, '');
  t = toKatakana(t);
  // 単位の言い方をそろえる
  t = t.replace(/キログラム|キロ|KG|Kg|㎏/g, 'kg');
  t = t.replace(/レップス?|REPS?|reps?/g, '回');
  t = t.replace(/セットメ/g, 'セット目');
  // 漢数字は、単位の直前にあるものだけ数字にする（「上腕三頭筋」などを壊さないため）
  t = t.replace(/([〇零一二三四五六七八九十百]+)(?=回|セット|kg|秒|分|点)/g, (m) => String(kanjiToNumber(m)));
  // 「12点5kg」→「12.5kg」
  t = t.replace(/(\d+)点(\d+)/g, '$1.$2');
  return t;
}

const aliasIndex = (() => {
  const list = [];
  for (const ex of CATALOG) {
    for (const a of [ex.name, ...ex.aliases]) list.push({ key: normalize(a), ex });
  }
  // 長い言い方から先に探す（「ブルガリアンスクワット」を「スクワット」より優先）
  return list.sort((a, b) => b.key.length - a.key.length);
})();

// 文中に出てくる種目を探す。customNames はユーザーが追加した種目名。
export function findExercise(normalizedText, customNames = []) {
  for (const { key, ex } of aliasIndex) {
    if (normalizedText.includes(key)) return ex;
  }
  const custom = [...customNames].sort((a, b) => b.length - a.length);
  for (const name of custom) {
    if (normalizedText.includes(normalize(name))) return { name, part: 'その他', aliases: [] };
  }
  return null;
}

export function lookupExercise(name) {
  return CATALOG.find((e) => e.name === name) || null;
}

export function partOf(name) {
  return lookupExercise(name)?.part || 'その他';
}
