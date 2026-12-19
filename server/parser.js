// 決まった言い方を、ルールだけで記録の操作に変える（無料・すぐ反応）。
// 読めなかったときは { type: 'unknown' } を返し、設定があればAIに回す。

import { normalize, findExercise } from './exercises.js';

const UNDO = /(取リ消|取消|トリケシ|キャンセル|削除|サクジョ|間違エ|マチガエ|ナシデ)/;
const CORRECT = /(サッキ|ヤッパ|訂正|テイセイ|ジャナクテ|ジャナカッタ|直シテ|ナオシテ|修正|間違エ|マチガエ)/;
const SESSION_WORD = /(筋トレ|キントレ|トレーニング|ワークアウト)/;
const START = /(開始|スタート|始メ|ハジメ)/;
const END = /(終了|終ワ|オワ|オシマイ|完了)/;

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
