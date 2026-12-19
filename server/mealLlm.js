// 食事のAI補助（Claude Haiku 5.5）。ルールで読めない食事の見積もりと、写真からの見積もりだけに使う。
// TRAINER_USE_AI=1 のときだけ有効（未設定なら一切呼ばない）。

import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';

const MODEL = 'claude-haiku-5-5';

const EstimateSchema = z.object({
  meal: z.enum(['朝食', '昼食', '夕食', '間食']).nullable(),
  items: z.array(z.object({
    name: z.string(),
    amount: z.string(),
    kcal: z.number(),
    protein: z.number(),
    fat: z.number(),
    carbs: z.number(),
  })),
  comment: z.string(),
});

const SYSTEM = `あなたは管理栄養士です。ユーザーが食べたものから、品目ごとのカロリーとPFC（タンパク質・脂質・炭水化物、g）を見積もります。
- 日本の一般的な1人前の量を前提にし、量が言われていればそれに合わせる。数値は日本食品標準成分表や一般的な外食の値に近い目安
- nameは料理や食品の一般的な名前（例: 麻婆豆腐、ハヤシライス）。amountは「1皿」「200g」「2個」のような短い量
- 定食などは主な品目に分けてよい。飲み物も含める
- mealは朝食・昼食・夕食・間食のどれかが言われていれば入れ、なければnull
- 食事と関係ない内容ならitemsは空にして、commentに短く理由を書く
- commentは日本語で30字以内。ふだんは空でよい（写真のときは、見えている量の前提を一言）`;

export function createMealLlm({ enabled = process.env.TRAINER_USE_AI === '1' } = {}) {
  if (!enabled) return { enabled: false };
  const client = new Anthropic();

  async function estimate(content) {
    const res = await client.messages.parse({
      model: MODEL,
      max_tokens: 4000,
      system: SYSTEM,
      messages: [{ role: 'user', content }],
      output_config: { effort: 'low', format: zodOutputFormat(EstimateSchema) },
    });
    if (res.stop_reason === 'refusal' || !res.parsed_output) throw new Error(`AIの応答を読めませんでした (${res.stop_reason})`);
    return res.parsed_output;
  }

  return {
    enabled: true,
    estimateMeal(text) {
      return estimate(`食べたもの（音声認識の結果なので誤変換を含むことがある）: 「${text}」`);
    },
    estimateMealPhoto(base64, mediaType = 'image/jpeg') {
      return estimate([
        { type: 'image', source: { type: 'base64', media_type: mediaType, data: base64 } },
        { type: 'text', text: 'この写真の食事を見積もってください。' },
      ]);
    },
  };
}
