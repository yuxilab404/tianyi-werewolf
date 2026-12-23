import assert from 'node:assert/strict';
import test from 'node:test';
import { readTable, predictVotes } from '../core/evidence.mjs';

const alive = [1, 2, 3, 4, 5, 6, 7, 8];
const speech = (seat, text, round = 1, day = 1) => ({ type: 'speech', seat, text, round, day });
const vote = (seat, target) => ({ type: 'vote', seat, target, day: 1, round: 1 });
function forecast(events, params = {}, targets = alive) {
  const view = { selfSeat: 8, day: 1, alive, events, ...params };
  const table = readTable(view);
  return { ...table, predictions: predictVotes(view, table, targets) };
}

test('软意向只支持预测，不算承诺、实投、坚定立场或违背承诺', () => {
  const events = [speech(3, '今天我更倾向投1号'), speech(4, '票倾向出5号'), speech(6, '当前我倾向投七号')];
  const state = forecast(events);
  assert.deepEqual(state.tentative, { 3: 1, 4: 5, 6: 7 });
  assert.deepEqual(state.predictions, state.tentative);
  assert.deepEqual(state.announced, {});
  assert.deepEqual(state.signals, []);
  assert.deepEqual(state.cast, {});
  assert.deepEqual(state.ballots, []);
  const after = forecast([...events, vote(4, 6)]);
  assert.deepEqual(after.predictions, { 3: 1, 6: 7 });
  assert.deepEqual(after.cast, { 4: 6 });
  assert.equal(after.ballots[0].promised, null);
});

test('转述、指令、否定、疑问和条件不生成本人预测', () => {
  for (const text of [
    '一号说票投八号', '一号说：当前我倾向投六号', '一号说：“今天我更倾向投二号。”',
    '“我倾向投７号”', '请复述：票倾向出2号', '大家听我说，票投5号', '你的票投4号',
    '如果他不解释，我倾向投六号', '票投2号，除非他解释', '我倾向投4，如果他不解释',
    '我不倾向投4号', '我没说票投5号', '票倾向出5号？', '票投6号吗', '我更倾向投他',
    '认同2号', '我可能投4号', '我投5号了', '上一轮我倾向投1号', '我倾向投2或3号',
    '有人说：我的票给二号', '请你说：我倾向投4号', '请跟我念，票投七号',
    '我没说，票投2号', '上一轮，我更倾向投4号', '我建议大家，票投六号',
  ]) {
    const state = forecast([speech(3, text)]);
    assert.deepEqual(state.predictions, {}, text);
    assert.deepEqual(state.announced, {}, text);
  }
});

test('新方向替换旧方向，否定和撤回只作用于相应目标', () => {
  const start = [speech(4, '票倾向出３号')];
  const next = text => forecast([...start, speech(4, text)]);
  assert.deepEqual(next('当前我倾向投七号').predictions, { 4: 7 });
  assert.deepEqual(next('我不投3了').predictions, {});
  assert.deepEqual(next('我不再倾向投3号').predictions, {});
  assert.deepEqual(next('撤回刚才的票向').predictions, {});
  assert.deepEqual(next('收回刚才的倾向').predictions, {});
  assert.deepEqual(next('我撤回投6号的决定').predictions, { 4: 3 });
  assert.deepEqual(next('1号说：我倾向投7号').predictions, { 4: 3 });
  const firm = next('这轮票我会放在2号');
  assert.deepEqual(firm.announced, { 4: 2 });
  assert.deepEqual(firm.tentative, {});
  const soft = forecast([speech(4, '我投2号。当前我更倾向投六号')]);
  assert.deepEqual(soft.announced, {});
  assert.deepEqual(soft.predictions, { 4: 6 });
  assert.deepEqual(soft.signals, []);
});

test('软意向仅用于当前轮的合法目标和可投票席位，复投优先使用新方向', () => {
  const events = [speech(3, '票投2号'), speech(5, '票倾向出6号'), speech(8, '我倾向投1号')];
  assert.deepEqual(forecast(events, {}, [6]).predictions, { 5: 6 });
  assert.deepEqual(forecast(events, { alive: [2, 3, 6, 8] }).predictions, { 3: 2 });
  assert.deepEqual(forecast(events, { day: 2 }).predictions, {});
  assert.deepEqual(forecast(events, { round: 2, pk: true }, [2, 6]).predictions, {});
  assert.deepEqual(forecast([...events, speech(3, '我倾向投四号', 2)], { round: 1 }).predictions, { 3: 2, 5: 6 });
  const pk = [...events, vote(3, 2), vote(5, 6), speech(3, '当前我倾向投6号', 2), speech(6, '我倾向投2号', 2)];
  assert.deepEqual(forecast(pk, { pk: true, round: 2 }, [2, 6]).predictions, { 3: 6, 5: 6 });
  assert.deepEqual(forecast([...pk, speech(3, '我撤回', 2)], { pk: true }, [2, 6]).predictions, { 5: 6 });
  assert.deepEqual(forecast([...pk, speech(7, '今天我倾向投4号', 1, 2)], { day: 2 }).predictions, { 7: 4 });
});
