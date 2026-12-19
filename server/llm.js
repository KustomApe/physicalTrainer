// Claude Haiku 5.5 を使う補助。ルールで読めない発話の解釈と、今日のメニュー作りだけに使う。
// TRAINER_USE_AI=1 のときだけ有効（未設定なら一切呼ばないので無料）。

import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { CATALOG, PARTS } from './exercises.js';

const MODEL = 'claude-haiku-5-5';

const ActionSchema = z.object({
  type: z.enum(['start', 'end', 'begin', 'finish_exercise', 'log', 'undo', 'edit_last', 'set_parts', 'set_full_body', 'none']),
  exercise: z.string().nullable(),
  reps: z.number().int().nullable(),
  weight: z.number().nullable(),
  perHand: z.boolean().nullable(),
  seconds: z.number().int().nullable(),
  setNo: z.number().int().nullable(),
  parts: z.array(z.enum(PARTS)).nullable(),
});
const ParseSchema = z.object({ actions: z.array(ActionSchema), reply: z.string() });

const MenuSchema = z.object({
  parts: z.array(z.string()),
  items: z.array(z.object({
    exercise: z.string(),
    sets: z.number().int(),
    reps: z.number().int().nullable(),
    weight: z.number().nullable(),
    perHand: z.boolean().nullable(),
    note: z.string(),
  })),
  comment: z.string(),
});

const EXERCISE_LIST = CATALOG.map((e) => `${e.name}（${e.part}）`).join('、');

const PARSE_SYSTEM = `あなたは筋トレ記録アプリの音声コマンド解釈係です。
ユーザーがトレーニング中に話した言葉（音声認識の結果なので誤変換を含む）を、記録の操作に変換します。
操作の種類:
- start: トレーニング開始 / end: トレーニング終了
- begin: これから種目を始める（exercise必須。予告された重量があればweight）
- finish_exercise: 今の種目を終える
- log: 1セットの記録（reps または seconds。言われた項目だけ埋め、他はnull。exerciseを言っていなければnull＝実施中の種目）
- undo: 直前の記録を取り消す
- edit_last: 直前の記録を直す（直す項目だけ埋める）
- set_parts: 今日のメニューで鍛える部位を決める（partsに部位。おまかせに戻すならnull）
- set_full_body: 今日のメニューを全身をバランスよく鍛えるモードにする
- none: トレーニングに関係ない発話
種目名は次の一覧の表記にそろえてください（一覧にない種目はそのまま）: ${EXERCISE_LIST}
weightはkg。「片手」ならperHand=true。replyは画面に出す短い日本語（20字以内）。`;

const MENU_SYSTEM = `あなたは筋トレのパーソナルトレーナーです。過去のトレーニング記録の要約から、今日やるメニューを決めます。
- 部位(parts)は次から2〜3個: ${PARTS.join('、')}。前回から日が空いている部位を優先し、連日同じ部位にならないようにする
- 種目は4〜6個。普段やっている種目を優先し、使える種目の例: ${EXERCISE_LIST}
- 前回の記録があれば、それを元に重量(kg)と回数を決める。全セット12回以上できていれば少し重くする
- noteとcommentは短い日本語。ユーザーが何も考えずに始められるようにする`;

export function createLlm({ enabled = process.env.TRAINER_USE_AI === '1' } = {}) {
  if (!enabled) return { enabled: false };
  const client = new Anthropic();

  async function parse(system, user, schema) {
    const res = await client.messages.parse({
      model: MODEL,
      max_tokens: 4000,
      system,
      messages: [{ role: 'user', content: user }],
      output_config: { effort: 'low', format: zodOutputFormat(schema) },
    });
    if (res.stop_reason === 'refusal' || !res.parsed_output) throw new Error(`AIの応答を読めませんでした (${res.stop_reason})`);
    return res.parsed_output;
  }

  return {
    enabled: true,
    async parseUtterance(text, ctx) {
      const user = `実施中の種目: ${ctx.currentExercise ?? 'なし'}
直近の記録: ${JSON.stringify(ctx.recentSets.map(({ exercise, setNo, reps, weight, perHand, seconds }) => ({ exercise, setNo, reps, weight, perHand, seconds })))}
ユーザーが追加した種目: ${ctx.customNames.join('、') || 'なし'}

発話: 「${text}」`;
      const out = await parse(PARSE_SYSTEM, user, ParseSchema);
      // null を undefined に寄せて、ルールの出力と同じ形にする
      const actions = out.actions.map((a) => Object.fromEntries(Object.entries(a).map(([k, v]) => [k, v ?? undefined])));
      return { actions, reply: out.reply };
    },
    async suggestMenu(summary, date, requestedParts = null) {
      const user = `今日: ${date}
${requestedParts === 'full'
    ? `全身モード: ${PARTS.join('、')}のすべての部位から1種目ずつ（計6種目、各3セット）。大きい筋肉の種目から並べ、普段やっている種目を交互に使って偏らないようにする`
    : requestedParts ? `ユーザーが鍛えたい部位（必ずこの部位だけで組む）: ${requestedParts.join('、')}` : '部位はおまかせ'}
部位ごとの前回からの日数（nullは記録なし）: ${JSON.stringify(summary.daysSince)}
種目ごとの記録（直近60日、lastSetsは前回のセット）: ${JSON.stringify(summary.exercises.map(({ exercise, part, count, lastDate, lastSets }) => ({ exercise, part, count, lastDate, lastSets })))}`;
      const out = await parse(MENU_SYSTEM, user, MenuSchema);
      return {
        date,
        parts: out.parts,
        items: out.items.map((i) => ({ ...i, part: CATALOG.find((e) => e.name === i.exercise)?.part ?? 'その他' })),
        comment: out.comment,
        source: 'ai',
      };
    },
  };
}
