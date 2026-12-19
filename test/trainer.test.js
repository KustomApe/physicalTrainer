import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseUtterance } from '../server/parser.js';
import { openDb } from '../server/db.js';
import { Trainer } from '../server/trainer.js';
import { getMenu, ruleMenu, trainingSummary } from '../server/menu.js';

const p = (t) => parseUtterance(t)[0];

test('動画で話している言い方をルールで読める', () => {
  assert.deepEqual(p('今から筋トレ開始しまーす'), { type: 'start' });
  assert.deepEqual(p('今から懸垂しまーす'), { type: 'begin', exercise: '懸垂', weight: undefined, perHand: undefined, setNo: undefined });
  assert.equal(p('懸垂1セット目12回').reps, 12);
  assert.equal(p('懸垂1セット目12回').setNo, 1);
  const row = p('ダンベルベントオーバーロー1セット目、片手26キロ、10回');
  assert.equal(row.exercise, 'ダンベルベントオーバーロー');
  assert.equal(row.weight, 26);
  assert.equal(row.perHand, true);
  const side = p('サイドレイズ2セット目8kgから13回');
  assert.deepEqual([side.exercise, side.setNo, side.weight, side.reps], ['サイドレイズ', 2, 8, 13]);
  assert.equal(p('終わりました').type, 'end');
});

test('言い方のゆれ（ひらがな・漢数字・小数・秒）', () => {
  assert.equal(p('けんすい10回').exercise, '懸垂');
  assert.equal(p('懸垂 十二回').reps, 12);
  assert.equal(p('12点5キロで8回').weight, 12.5);
  assert.equal(p('プランク60秒').seconds, 60);
  assert.equal(p('さっきの取り消し').type, 'undo');
  assert.equal(p('1セット目終わり').type, 'unknown'); // トレーニング全体を終わらせない
  assert.equal(p('サイドレイズ終わり').type, 'finish_exercise');
  assert.deepEqual(p('さっきの12回じゃなくて11回'), { type: 'edit_last', reps: 11, weight: undefined, perHand: undefined, seconds: undefined });
  assert.deepEqual(p('今からバーピーします'), { type: 'begin', exercise: 'バーピー', custom: true });
});

function setup() {
  let t = new Date('2026-12-20T07:00:00+09:00');
  const db = openDb(':memory:');
  const trainer = new Trainer(db, { now: () => t });
  return { db, trainer, advance: (min) => { t = new Date(t.getTime() + min * 60000); }, now: () => t };
}

test('重量は予告→前のセットの順で引き継ぎ、セット番号は自動で進む', async () => {
  const { trainer } = setup();
  await trainer.handleUtterance('筋トレ開始');
  await trainer.handleUtterance('ダンベルベントオーバーロー、片手26kg');
  await trainer.handleUtterance('10回');
  await trainer.handleUtterance('9回');
  const sets = trainer.state().sets;
  assert.deepEqual(sets.map((s) => [s.setNo, s.weight, s.perHand, s.reps]), [[1, 26, true, 10], [2, 26, true, 9]]);
});

test('種目を言わずに回数だけ言うと、種目を聞き返す', async () => {
  const { trainer } = setup();
  const out = await trainer.handleUtterance('12回');
  assert.match(out.reply, /種目がわかりません/);
  assert.equal(trainer.state().sets.length, 0);
});

test('終了すると時間とセット数を返し、取り消しは直前の1件だけ消す', async () => {
  const { trainer, advance } = setup();
  await trainer.handleUtterance('筋トレ開始');
  await trainer.handleUtterance('懸垂12回');
  await trainer.handleUtterance('懸垂11回');
  await trainer.handleUtterance('取り消し');
  advance(29);
  const out = await trainer.handleUtterance('筋トレ終了');
  assert.equal(out.reply, 'お疲れ様でした。29分、1セットでした');
  assert.ok(out.state.session.endedAt);
});

test('ルールで読めないときだけAIに回す', async () => {
  const db = openDb(':memory:');
  let calls = 0;
  const llm = {
    enabled: true,
    async parseUtterance() {
      calls++;
      return { actions: [{ type: 'edit_last', reps: 11 }], reply: '' };
    },
  };
  const trainer = new Trainer(db, { llm });
  await trainer.handleUtterance('懸垂12回');
  assert.equal(calls, 0);
  const out = await trainer.handleUtterance('さっきのセット、左右で重さ違った');
  assert.equal(calls, 1);
  assert.equal(out.source, 'ai');
  assert.equal(trainer.state().sets[0].reps, 11);
});

test('メニューは日が空いた部位を選び、前回が全セット12回以上なら重量を上げる', async () => {
  const { db, trainer, advance, now } = setup();
  await trainer.handleUtterance('筋トレ開始');
  await trainer.handleUtterance('ダンベルプレス 片手20kg 12回');
  await trainer.handleUtterance('13回');
  await trainer.handleUtterance('懸垂 10回');
  await trainer.handleUtterance('筋トレ終了');
  advance(24 * 60);
  const menu = ruleMenu(trainingSummary(db, now()), '2026-12-21');
  assert.ok(!menu.parts.includes('胸') && !menu.parts.includes('背中'));
  assert.deepEqual(menu.parts, ['肩', '脚', '腕']);

  // 次の日は肩・脚・腕をやったので、3日後は胸と背中の番になる
  await trainer.handleUtterance('筋トレ開始');
  await trainer.handleUtterance('サイドレイズ 8kg 12回');
  await trainer.handleUtterance('スクワット 60kg 10回');
  await trainer.handleUtterance('ダンベルカール 10kg 10回');
  await trainer.handleUtterance('筋トレ終了');
  advance(3 * 24 * 60);
  const later = ruleMenu(trainingSummary(db, now()), '2026-12-24');
  const press = later.items.find((i) => i.exercise === 'ダンベルプレス');
  assert.ok(later.parts.includes('胸') && later.parts.includes('背中'));
  assert.equal(press?.weight, 21);
  assert.match(press.note, /重量を上げ/);

  // 1日1回作って保存する
  const a = await getMenu(db, { now: now() });
  const b = await getMenu(db, { now: now() });
  assert.deepEqual(a, b);
});

test('「今日は胸と背中」で部位を指定でき、おまかせにも戻せる', () => {
  assert.deepEqual(p('今日は胸と背中'), { type: 'set_parts', parts: ['胸', '背中'] });
  assert.deepEqual(p('メニューは腕と腹筋にして'), { type: 'set_parts', parts: ['腕', '腹'] });
  assert.deepEqual(p('今日は脚をやりたい'), { type: 'set_parts', parts: ['脚'] });
  assert.deepEqual(p('メニューおまかせで'), { type: 'set_parts', parts: null });
  // 種目や記録の発話は部位指定にしない
  assert.equal(p('今日は懸垂からやります').type, 'begin');
  assert.equal(p('片手26kg10回').type, 'log');
  assert.equal(p('腕立て伏せ10回').type, 'log');
});

test('指定した部位だけでメニューを組み、作り直しても指定は残る', async () => {
  const { db, now } = setup();
  const t2 = new Trainer(db, { now, setMenuParts: (parts) => getMenu(db, { now: now(), parts }) });
  const out = await t2.handleUtterance('今日は胸と背中');
  assert.equal(out.reply, '今日のメニューを胸と背中にしました');

  const menu = await getMenu(db, { now: now() });
  assert.deepEqual(menu.parts, ['胸', '背中']);
  assert.deepEqual(menu.requestedParts, ['胸', '背中']);
  assert.ok(menu.items.every((i) => ['胸', '背中'].includes(i.part)));
  assert.equal(menu.items.length, 6); // 2部位なら1部位3種目

  const again = await getMenu(db, { now: now(), force: true });
  assert.deepEqual(again.parts, ['胸', '背中']);

  const auto = await getMenu(db, { now: now(), parts: null });
  assert.equal(auto.requestedParts, null);
  assert.equal(auto.parts.length, 3);

  const one = await getMenu(db, { now: now(), parts: ['脚'] });
  assert.equal(one.items.length, 4); // 1部位なら4種目まで
});

test('全身モード：全部位から1種目ずつ、作り直しても全身のまま、種目は交互に変わる', async () => {
  assert.deepEqual(p('今日は全身'), { type: 'set_full_body' });
  assert.deepEqual(p('全身モード'), { type: 'set_full_body' });
  assert.deepEqual(p('ぜんしんをバランスよく'), { type: 'set_full_body' });
  assert.deepEqual(p('メニューは前進で'), { type: 'set_full_body' });
  assert.deepEqual(p('今日は胸と背中'), { type: 'set_parts', parts: ['胸', '背中'] });

  const { db, now } = setup();
  const t2 = new Trainer(db, { now, setMenuParts: (parts) => getMenu(db, { now: now(), parts }) });
  const out = await t2.handleUtterance('今日は全身');
  assert.match(out.reply, /^今日のメニューを全身にしました。/);

  const menu = await getMenu(db, { now: now() });
  assert.equal(menu.mode, 'full');
  assert.equal(menu.requestedParts, null);
  assert.deepEqual(menu.items.map((i) => i.part), ['脚', '背中', '胸', '肩', '腕', '腹']);
  assert.ok(menu.items.every((i) => i.sets === 3));

  const again = await getMenu(db, { now: now(), force: true });
  assert.equal(again.mode, 'full');

  // 部位を押すと全身モードは外れる
  const legs = await getMenu(db, { now: now(), parts: ['脚'] });
  assert.equal(legs.mode, 'parts');
  const auto = await getMenu(db, { now: now(), parts: null });
  assert.equal(auto.mode, 'auto');
});

test('全身モードは同じ部位の種目を前回やっていない方から選ぶ', async () => {
  const db = openDb(':memory:');
  let clock = new Date('2026-12-01T19:00:00+09:00');
  const t = new Trainer(db, { now: () => clock });
  await t.handleUtterance('筋トレ開始');
  await t.handleUtterance('今からベンチプレスします');
  await t.handleUtterance('60キロ10回');
  await t.handleUtterance('筋トレ終了');
  clock = new Date('2026-12-03T19:00:00+09:00');
  const first = await getMenu(db, { now: clock, parts: 'full' });
  const chest = first.items.find((i) => i.part === '胸').exercise;
  assert.equal(chest, 'ダンベルプレス'); // ベンチプレスは前回やったので、もう一方
});
