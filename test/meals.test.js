import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.js';
import { buildFoodIndex } from '../server/foods.js';
import { parseMealUtterance } from '../server/mealParser.js';
import { MealLog, dailyTargets, advise } from '../server/meals.js';

const index = buildFoodIndex();
// Macの時刻帯の時刻を、DBに入れるUTCの文字列にする（どの時刻帯でテストしても同じ日になるように）
const local = (s) => new Date(s).toISOString();
const morning = new Date('2026-12-20T08:00:00');
const p = (t) => parseMealUtterance(t, { index, now: morning });
const names = (a) => a.items.map((i) => `${i.name}:${i.amount}`);

test('食事の言い方をルールで読める', () => {
  const a = p('朝ごはん 納豆ご飯と味噌汁');
  assert.equal(a.meal, '朝食');
  assert.deepEqual(names(a), ['納豆:1パック', 'ご飯:1杯', '味噌汁:1杯']); // 「朝ごはん」はご飯にしない
  assert.deepEqual(a.unknown, []);
  assert.deepEqual(names(p('鶏むね肉200グラム')), ['鶏むね肉:200g']);
  assert.equal(p('鶏むね肉200グラム').items[0].protein, 46.6);
  assert.deepEqual(names(p('卵を二個食べました')), ['卵:2個']);
  assert.deepEqual(names(p('昼はラーメン大盛り')), ['ラーメン:大盛り']);
  assert.equal(p('昼はラーメン大盛り').meal, '昼食');
  assert.deepEqual(names(p('豆腐1/2丁')), ['豆腐:1/2丁']);
  assert.equal(p('夜ご飯に唐揚げ6個とビール2杯').meal, '夕食');
  assert.equal(p('おやつにチョコ').meal, '間食');
  assert.equal(p('ゆで卵2個').meal, '朝食'); // 言わなければ時刻で決める
});

test('体重・取り消し・アドバイス・読めない食品', () => {
  assert.deepEqual(p('体重72.5キロ'), { type: 'weight', kg: 72.5 });
  assert.equal(p('取り消し').type, 'undo');
  assert.equal(p('あと何食べたらいい？').type, 'advice');
  assert.deepEqual(p('トマト食べた').unknown, ['トマト']);
  const gapao = p('ガパオライスとスープ');
  assert.deepEqual(gapao.items, []); // 「ライス」だけ拾ってご飯にしない
  assert.equal(gapao.type, 'unknown');
  assert.deepEqual(p('ガパオライスとサラダ').unknown, ['ガパオライス']);
  assert.deepEqual(p('ご飯とトマト').unknown, ['トマト']);
});

test('目標とアドバイス', () => {
  assert.deepEqual(dailyTargets(70, 'keep'), { kcal: 2310, protein: 112, fat: 64, carbs: 322 });
  assert.equal(dailyTargets(70, 'cut').protein, 140);
  assert.equal(dailyTargets(null), null);
  const t = dailyTargets(70, 'keep');
  assert.match(advise({ kcal: 1000, protein: 50 }, t), /あとタンパク質62g・1310kcal。たとえば サラダチキン1個＋プロテイン1杯/);
  assert.match(advise({ kcal: 1500, protein: 120 }, t), /タンパク質は目標達成/);
  assert.match(advise({ kcal: 2500, protein: 120 }, t), /190kcal超えて/);
});

function setup(llm = null) {
  const db = openDb(':memory:');
  const log = new MealLog(db, { llm, now: () => new Date('2026-12-20T12:30:00') });
  return { db, log };
}

test('話して記録し、取り消せる', async () => {
  const { log } = setup();
  const w = await log.handleUtterance('体重70キロ', '2026-12-20');
  assert.match(w.reply, /体重70kg/);
  const out = await log.handleUtterance('ご飯と鮭と味噌汁', '2026-12-20');
  assert.equal(out.day.items.length, 3);
  assert.equal(out.day.items[0].meal, '昼食');
  assert.equal(out.day.totals.kcal, 234 + 99 + 40);
  assert.ok(out.day.targets);
  await log.handleUtterance('プロテイン', '2026-12-20');
  const undo = await log.handleUtterance('取り消し', '2026-12-20');
  assert.match(undo.reply, /プロテインを取り消しました/);
  assert.equal(undo.day.items.length, 3);
});

test('AIなしで読めない食品は手入力を案内し、登録した食品は次から読める', async () => {
  const { log } = setup();
  const out = await log.handleUtterance('ガパオライスとサラダ', '2026-12-20');
  assert.match(out.reply, /サラダ（15kcal）を記録しました。「ガパオライス」は分からない/);
  log.addManual('2026-12-20', { meal: '夕食', name: 'ガパオライス', amount: '1皿', kcal: 650, protein: 25, fat: 22, carbs: 85, save: true });
  const again = await log.handleUtterance('夜 ガパオライス2皿', '2026-12-21');
  assert.deepEqual(again.day.items.map((i) => [i.name, i.amount, i.kcal]), [['ガパオライス', '2皿', 1300]]);
});

test('AIが使えるときは読めない食事をAIに見積もらせ、食品として覚える', async () => {
  let calls = 0;
  const llm = {
    enabled: true,
    async estimateMeal() {
      calls++;
      return { meal: null, comment: '', items: [{ name: 'ガパオライス', amount: '1皿', kcal: 700, protein: 15, fat: 20, carbs: 110 }] };
    },
  };
  const { log } = setup(llm);
  const out = await log.handleUtterance('ガパオライス', '2026-12-20');
  assert.equal(out.source, 'ai');
  assert.equal(out.day.items[0].kcal, 700);
  const again = await log.handleUtterance('ガパオライス', '2026-12-21');
  assert.equal(again.source, 'rule'); // 2回目からはAIを呼ばない
  assert.equal(calls, 1);
});

test('筋トレした日は目標カロリーが少し増える', async () => {
  const { db, log } = setup();
  await log.handleUtterance('体重70キロ', '2026-12-20');
  const before = log.day('2026-12-20').targets.kcal;
  db.prepare(`INSERT INTO sessions (started_at) VALUES ('${local('2026-12-20T12:00:00')}')`).run();
  db.prepare(`INSERT INTO sets (session_id, exercise, part, set_no, reps, created_at) VALUES (1, '懸垂', '背中', 1, 10, '${local('2026-12-20T12:05:00')}')`).run();
  assert.equal(log.day('2026-12-20').targets.kcal, before + 150);
});

test('写真はAIがオンのときだけ。見積もりを指定した食事に記録する', async () => {
  await assert.rejects(setup().log.handlePhoto('x', 'image/jpeg', '2026-12-20'), /AI補助をオン/);
  const llm = {
    enabled: true,
    async estimateMealPhoto(data, type) {
      assert.equal(type, 'image/jpeg');
      return { meal: '昼食', comment: '並盛りとして計算', items: [{ name: '牛丼', amount: '並', kcal: 650, protein: 20, fat: 22, carbs: 90 }] };
    },
  };
  const out = await setup(llm).log.handlePhoto('x', 'image/jpeg', '2026-12-20', '夕食');
  assert.equal(out.day.items[0].meal, '夕食');
  assert.match(out.reply, /写真からの目安）。並盛りとして計算/);
});

test('キロ・キログラムの量を読む', () => {
  assert.deepEqual(names(p('豚肉2kg')), ['豚肉:2kg']);
  assert.equal(p('豚肉2kg').items[0].kcal, 248 * 20);
  assert.deepEqual(names(p('鶏むね肉1キログラム')), ['鶏むね肉:1kg']);
  assert.deepEqual(p('鶏むね肉1キログラム').unknown, []);
  assert.deepEqual(names(p('豚肉1.5キロ')), ['豚肉:1.5kg']);
});

test('数や重さ付きで登録した食品は、1単位あたりにして覚える', async () => {
  const { log } = setup();
  log.addManual('2026-12-20', { name: 'たこ焼き', amount: '8個', kcal: 400, protein: 16, fat: 20, carbs: 44, save: true });
  const tako = await log.handleUtterance('たこ焼き8個', '2026-12-20');
  assert.equal(tako.day.items.at(-1).kcal, 400); // 8×400 にしない
  const one = await log.handleUtterance('たこ焼き', '2026-12-20');
  assert.equal(one.day.items.at(-1).kcal, 50);
  log.addManual('2026-12-20', { name: '鶏ハム', amount: '200g', kcal: 240, protein: 46, fat: 4, carbs: 2, save: true });
  const ham = await log.handleUtterance('鶏ハム100グラム', '2026-12-20');
  assert.equal(ham.day.items.at(-1).kcal, 120);
  assert.equal(ham.day.items.at(-1).amount, '100g');
  log.addManual('2026-12-20', { name: '牛丼', amount: '並', kcal: 650, protein: 20, fat: 22, carbs: 90, save: true });
  const gyudon = await log.handleUtterance('牛丼', '2026-12-20');
  assert.equal(gyudon.day.items.at(-1).kcal, 650);
});

test('体重の「1週間で」は、1週間前に近い記録とだけ比べる', async () => {
  const { log } = setup();
  await log.handleUtterance('体重80キロ', '2026-06-01');
  const far = await log.handleUtterance('体重72キロ', '2026-12-20');
  assert.equal(far.day.weight.weekDiff, null);
  assert.doesNotMatch(far.reply, /1週間前/);
  await log.handleUtterance('体重73キロ', '2026-12-12');
  assert.equal(log.day('2026-12-20').weight.weekDiff, -1);
});

test('筋トレした日は、記録が多くても過去の日まで分かる', () => {
  const { db, log } = setup();
  db.prepare(`INSERT INTO sessions (id, started_at) VALUES (1, '${local('2026-11-01T12:00:00')}')`).run();
  db.prepare(`INSERT INTO sets (session_id, exercise, part, set_no, reps, created_at) VALUES (1, '懸垂', '背中', 1, 10, '${local('2026-11-01T12:05:00')}')`).run();
  const stmt = db.prepare("INSERT INTO sets (session_id, exercise, part, set_no, reps, created_at) VALUES (1, '腕立て', '胸', 1, 10, ?)");
  for (let i = 0; i < 250; i++) stmt.run(new Date(Date.parse(local('2026-12-01T12:00:00')) + i * 60000).toISOString());
  assert.equal(log.trainedOn('2026-11-01'), true);
  assert.equal(log.trainedOn('2026-11-02'), false);
});

test('ありえない体重は記録せず、「もう」などが付いても食品を読める', async () => {
  const { log } = setup();
  const out = await log.handleUtterance('体重725キロ', '2026-12-20');
  assert.match(out.reply, /聞き間違いかもしれない/);
  assert.equal(out.day.weight, null);
  assert.deepEqual(names(p('もうご飯食べた')), ['ご飯:1杯']);
  assert.deepEqual(names(p('冷たい牛乳')), ['牛乳:1杯']);
  assert.deepEqual(names(p('鶏むね肉1キログラム')), ['鶏むね肉:1kg']);
});

test('空の発話や名前のない手入力は 400 で断り、AIを呼ばない', async () => {
  let calls = 0;
  const { log } = setup({ enabled: true, async estimateMeal() { calls++; return { meal: null, comment: '', items: [] }; } });
  await assert.rejects(log.handleUtterance('  ', '2026-12-20'), (e) => e.status === 400);
  assert.throws(() => log.addManual('2026-12-20', { name: '', kcal: 100 }), (e) => e.status === 400);
  assert.equal(calls, 0);
});
