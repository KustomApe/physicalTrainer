// 決まった言い方を、ルールだけで記録の操作に変える（無料・すぐ反応）。
// 読めなかったときは { type: 'unknown' } を返し、設定があればAIに回す。

import { normalize, findExercise } from './exercises.js';

const UNDO = /(取リ消|取消|トリケシ|キャンセル|削除|サクジョ|間違エ|マチガエ|ナシデ)/;
const CORRECT = /(サッキ|ヤッパ|訂正|テイセイ|ジャナクテ|ジャナカッタ|直シテ|ナオシテ|修正|間違エ|マチガエ)/;
const SESSION_WORD = /(筋トレ|キントレ|トレーニング|ワークアウト)/;
const START = /(開始|スタート|始メ|ハジメ)/;
const END = /(終了|終ワ|オワ|オシマイ|完了)/;

// 部位の言い方 → 部位名
const PART_WORDS = [
  ['胸', /(胸|ムネ|大胸筋)/],
  ['背中', /(背中|セナカ|広背筋)/],
  ['肩', /(肩|カタ(?!テ)|三角筋)/],
  ['脚', /(脚|足|アシ|下半身|太モモ|太腿|お尻|オ尻)/],
  ['腕', /(腕(?!立)|ウデ(?!タテ)|二頭|三頭)/],
  ['腹', /(腹|ハラ|オナカ|体幹)/],
];
const MENU_INTENT = /(今日ハ|キョウハ|メニュー|部位|鍛エタイ|キタエタイ|ヤリタイ|ニシテ|ニスル|中心|メイン)/;
const AUTO_MENU = /(オマカセ|自動|オート)/;
// 「前進」は「全身」の誤変換が多いので、メニューの話のときだけ全身として扱う
const FULL_BODY = /(全身|ゼンシン|フルボディ|全部位|全部ノ部位|前進)/;

export function findParts(t) {
  return PART_WORDS.filter(([, re]) => re.test(t)).map(([p]) => p);
}

// 1つの発話を、操作の配列にする。
export function parseUtterance(text, { customNames = [] } = {}) {
  const t = normalize(text);
  if (!t) return [{ type: 'unknown' }];

  const ex = findExercise(t, customNames);
  const reps = matchLast(t, /(\d+)回/g);
  const weight = matchLast(t, /(\d+(?:\.\d+)?)kg/g);
  const setNo = matchNumber(t, /(?:第)?(\d+)セット目/);
  const seconds = matchSeconds(t);
  const perHand = /(片手|カタテ)/.test(t) ? true : undefined;

  // 言い直し：「さっきの12回じゃなくて11回」→ 直前の記録を直す（数字は最後に言ったものを使う）
  if ((CORRECT.test(t) || UNDO.test(t)) && (reps != null || weight != null || seconds != null)) {
    return [{ type: 'edit_last', reps: reps ?? undefined, weight: weight ?? undefined, perHand, seconds: seconds ?? undefined }];
  }
  if (UNDO.test(t)) return [{ type: 'undo' }];
  // 数字のない言い直しはルールでは読めないので、AIに回す
  if (CORRECT.test(t)) return [{ type: 'unknown' }];

  // 回数（または秒数で記録する種目の秒数）があれば、セットの記録
  if (reps != null || (seconds != null && (ex?.timed || !ex))) {
    return [{
      type: 'log',
      exercise: ex?.name,
      reps: reps ?? undefined,
      weight: weight ?? undefined,
      perHand,
      seconds: reps == null ? seconds ?? undefined : undefined,
      setNo: setNo ?? undefined,
    }];
  }

  // 「今日は全身」「全身モード」→ 全身をバランスよく
  if (FULL_BODY.test(t) && (MENU_INTENT.test(t) || /モード|バランス/.test(t) || t.length <= 6)) {
    return [{ type: 'set_full_body' }];
  }

  // 「今日は胸と背中」「メニューは脚にして」→ 今日のメニューの部位を指定
  if (MENU_INTENT.test(t) || AUTO_MENU.test(t)) {
    if (/メニュー/.test(t) && AUTO_MENU.test(t)) return [{ type: 'set_parts', parts: null }];
    const parts = findParts(t);
    if (parts.length) return [{ type: 'set_parts', parts }];
  }

  // 種目名なしで「開始」「終わり」
  if (!ex) {
    if (/セット/.test(t)) return [{ type: 'unknown' }];
    if (END.test(t) && (SESSION_WORD.test(t) || t.length <= 10)) return [{ type: 'end' }];
    if (START.test(t) && (SESSION_WORD.test(t) || t.length <= 10)) return [{ type: 'start' }];
    // 「今からXXします」でカタログにない種目 → 新しい種目として扱う
    const custom = t.match(/^(?:イマカラ|今カラ|次ハ|ツギハ)(.+?)(?:ヲ)?(?:シマス|シマース|ヤリマス|ヤリマース|イキマス|イキマース)$/);
    if (custom && custom[1].length <= 20) return [{ type: 'begin', exercise: custom[1], custom: true }];
    return [{ type: 'unknown' }];
  }

  // 種目名つき：「サイドレイズ終わり」はその種目を終える
  if (END.test(t)) return [{ type: 'finish_exercise', exercise: ex.name }];

  // 種目名つきで回数なし：これから始める（重量の予告があれば覚えておく）
  return [{ type: 'begin', exercise: ex.name, weight: weight ?? undefined, perHand, setNo: setNo ?? undefined }];
}

function matchNumber(t, re) {
  const m = t.match(re);
  return m ? Number(m[1]) : null;
}

function matchLast(t, re) {
  const all = [...t.matchAll(re)];
  return all.length ? Number(all.at(-1)[1]) : null;
}

function matchSeconds(t) {
  const min = matchNumber(t, /(\d+)分/);
  const sec = matchNumber(t, /(\d+)秒/);
  if (min == null && sec == null) return null;
  return (min ?? 0) * 60 + (sec ?? 0);
}
