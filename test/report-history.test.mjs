import test from 'node:test';
import assert from 'node:assert/strict';
import { seatsFor, standardEight, standardTwelve } from '../core/board.mjs';
import { readTable } from '../core/evidence.mjs';
import { citationTable } from '../core/citations.mjs';
import { decide } from '../core/engine.mjs';

const speech = (seat, day, text, extra = {}) => ({ type: 'speech', seat, day, round: 1, text, ...extra });
const state = (counts, events, extra) => ({
  counts, alive: seatsFor(counts), day: 3, round: 1, role: 'VILLAGER', selfSeat: 1, events,
  phase: 'day', privateInfo: {}, options: [{ actionType: 'DAY_SPEAK', targets: [] }],
  limits: { speech: 280 }, sheriffSeat: null, ...extra,
});
const check = s => s.kind === 'checkGood' || s.kind === 'checkWolf';
const row = s => [s.eventIndex, s.night, s.target, s.kind];
const active = (table, actor) => table.signals.filter(s => check(s) && s.actor === actor).map(row)
  .sort((a, b) => a[2] - b[2]);
const good = (index, night, target) => [index, night, target, 'checkGood'];
const wolf = (index, night, target) => [index, night, target, 'checkWolf'];
const model = ({ text }) => [...text.matchAll(/([1-9]\d*)号(金水|查杀)/gu)].map(m => ({
  kind: m[2] === '金水' ? 'good' : 'wolf', target: +m[1], anchor: [m.index, m.index + m[1].length], score: .97,
}));

for (const [counts, actor, target] of [[standardEight, 6, 8], [standardTwelve, 10, 12]]) {
  const label = seatsFor(counts).length + ' 人';
  const first = speech(actor, 1, '我是预言家。首夜我验3号金水。', counts === standardTwelve ? { sheriff: true } : {});
  const second = speech(actor, 2, '昨夜我验5号查杀。');
  const old = [good(0, 1, 3), wolf(1, 2, 5)];
  const fresh = '昨晚我验' + target + '号查杀。';
  const other = '第2夜我验' + target + '号查杀。';
  const next = (text, extra) => speech(actor, 3, text, extra);
  const assertActive = (events, expected, message = events.at(-1).text) => {
    for (const classify of [undefined, model]) {
      const table = readTable(state(counts, events), classify);
      assert.deepEqual(active(table, actor), expected, message + ' 估计');
      assert.deepEqual(active(citationTable(table.confirmed ?? table), actor), expected, message + ' 举证');
    }
  };

  test(label + '相对夜次锚定原发言，不推断未标夜次，复述取最新出处', () => {
    const events = [first, second, next('前晚我验5号查杀。' + fresh)];
    assertActive(events, [old[0], wolf(2, 2, 5), wolf(2, 3, target)]);
    const all = readTable(state(counts, events)).statements.filter(check);
    assert.deepEqual(all.map(row), [...old, wolf(2, 2, 5), wolf(2, 3, target)]);
    assert.equal(all[1].day, 2);
    const raw = readTable(state(counts, [next('我验3号金水。')]));
    assert.ok(!Object.hasOwn(raw.statements[0], 'night') && !Object.hasOwn(raw.signals[0], 'night'));
    assertActive([first, second, next('第4夜我验' + target + '号查杀。')], old);
  });

  test(label + '异局、未来稿件、举例与引文不进入本局，换回本局可以报验', () => {
    for (const text of ['上一盘，' + fresh, '我说的是上桌的事。' + fresh,
      fresh + '这句只说上把。', '我明天准备这样报：' + fresh, '这是演示：' + fresh,
      '他替我写的是：' + fresh, '我否认这次报验：' + fresh, '3号说：“' + fresh + '”',
      fresh + '这句话只是演示用的。']) {
      const events = [first, second, next(text)];
      const table = readTable(state(counts, events));
      assert.ok(!table.statements.some(s => check(s) && s.mode === 'direct' && s.eventIndex === 2), text);
      assertActive(events, old);
    }
    const text = '上一局，昨晚我验2号金水。本局，' + fresh;
    assertActive([first, second, next(text)], [...old, wolf(2, 3, target)]);
  });

  test(label + '同夜自相矛盾冻结所有方向，重说不能解冻，明确更正只替换该夜', () => {
    for (const wrong of [other, '前晚我验5号金水。']) {
      const events = [first, second, next(wrong)];
      assertActive(events, [old[0]]);
      const repeat = next('我再说一遍。' + wrong);
      assertActive([...events, repeat], [old[0]]);
      assert.equal(readTable(state(counts, events)).statements.filter(check).length, 3);
      assertActive([...events, next('我现在正式更正。' + other)], [old[0], wolf(3, 2, target)]);
      assertActive([...events, next('我更正：第二夜我验5号金水。')], [old[0], good(3, 2, 5)]);
      assertActive([...events, next('如果我更正：' + other)], [old[0]]);
    }
    assertActive([first, second, next('我报错了座位，现在更正。' + other)], [old[0], wolf(2, 2, target)]);
    assertActive([first, next('第二夜我验5号查杀。' + other)], [old[0]]);
    assertActive([first, second, next('我撤回第二夜的旧结果，正式更正。' + other)], [old[0], wolf(2, 2, target)]);
    assertActive([first, second, next('我更正：' + other.replace('。', '？'))], old);
    assertActive([first, second, next('我更正：“' + other + '”')], old);
  });

  test(label + '同夜冲突按公布日撤回后，以剩余原话重新核对', () => {
    const wrong = '首夜我验4号查杀。';
    const clash = speech(actor, 1, first.text + wrong);
    const undo = '我撤回昨天公布的查验。';
    const today = text => speech(actor, 2, text);
    assertActive([clash, today(undo + '首夜我验3号金水。')], [good(1, 1, 3)]);
    assertActive([first, today(wrong), next(undo)], [old[0]]);
    assertActive([first, today(wrong + undo)], [wolf(1, 1, 4)]);
    assertActive([clash, today(wrong), next(undo)], []);
    assertActive([clash, today(undo + wrong), next(undo)], []);
    assertActive([clash, today('如果' + undo + wrong)], []);
    assertActive([clash, today('我撤回首夜对4号的查杀。')], []);
    assertActive([clash, today(undo + wrong), next('首夜我验3号金水。')], []);
    const split = [first, today(wrong)];
    const deny = '我撤回首夜对3号的金水。';
    for (const text of [deny, deny + undo, undo + deny, deny + '我撤回今天公布的查验。']) {
      assertActive([...split, next(text)], []);
    }
    assertActive([...split, next(deny), next(undo + '首夜我验5号金水。')], [good(3, 1, 5)]);
    assertActive([...split, next('我撤回首夜对3号的查杀。' + undo)], [old[0]]);
    // 同一人同夜对同席直接反口时，估值可重算，公开复述仍要求重新表态。
    const reversed = [first, today('首夜我验3号查杀。'), next(undo)];
    for (const classify of [undefined, model]) {
      const table = readTable(state(counts, reversed), classify);
      assert.deepEqual(active(table, actor), [old[0]]);
      assert.deepEqual(active(citationTable(table.confirmed ?? table), actor), []);
    }
    assertActive([...reversed, next('首夜我验3号金水。')], [good(3, 1, 3)]);
  });

  test(label + '撤回只影响相应报验，区分验人夜次与公开日期', () => {
    for (const [text, expected] of [
      ['我撤回第二夜对5号的查杀。', [old[0]]], ['我撤回前晚的查验。', [old[0]]],
      ['我收回昨天公布的查验。', [old[0]]], ['我撤回首夜的查验。', [old[1]]],
      ['我撤回首夜对5号的查杀。', old], ['我撤回第二夜对5号的金水。', old],
      ['3号说我撤回第二夜的查验。', old], ['如果我撤回首夜的查验。', old],
      ['我没撤回第二夜的查验。', old], ['我撤回票向。', old],
      ['我撤回预言家身份和全部查验。', []],
    ]) assertActive([first, second, next(text)], expected);
    const undo = next('我撤回预言家身份和全部查验。');
    assert.deepEqual(readTable(state(counts, [first, second, undo])).claims, {});
    assertActive([first, second, undo, next(other)], [wolf(3, 2, target)]);
    const late = speech(actor, 2, '首夜我验3号金水。');
    assertActive([late, next('我撤回昨天公布的查验。')], []);
    assertActive([late, next('我撤回第二夜的查验。')], [old[0]]);
  });

  test(label + '点名收回的是本人先前的报验，撤回宾语不是一次新的查验', () => {
    const hit = target + '号查杀。';
    const undo = '刚才我说' + target + '号查杀的话收回。';
    const rival = speech(2, 3, hit);
    for (const tail of [undo, '我刚刚说' + target + '号查杀的那句话我撤回。',
      '我收回我说' + target + '号查杀的话。', '我验' + target + '号是狼这句作废。']) {
      assertActive([next(hit + tail)], []);
      assertActive([next(hit), rival, next(tail)], []);
      assertActive([next(hit + tail + hit)], [wolf(0, undefined, target)]);
      assertActive([next(hit), next(tail + target + '号金水。')], [good(1, undefined, target)]);
    }
    assertActive([next(undo)], []);
    assertActive([next(hit), next('我收回刚才' + target + '号查杀。')], []);
    assertActive([next(hit), next(undo, { private: true })], [wolf(0, undefined, target)]);
    assertActive([next(hit), next(undo, { day: 4 })], [wolf(0, undefined, target)]);
    assertActive([next('第二夜我验' + hit), next('我说首夜' + target + '号查杀的话撤回。')], [wolf(0, 2, target)]);
    assertActive([next('第二夜我验' + hit), next('我说第2夜' + target + '号查杀的话撤回。')], []);
    for (const tail of [undo.replace('收回', '我没有收回'), undo.replace('收回', '不收回'),
      undo.replace('查杀', '金水'), undo.replace(target + '号', '4号'), '刚才我说要投' + target + '号的话收回。',
      '如果' + undo, '上局，' + undo, '2号说：' + undo, '2号说：“' + undo + '”',
      '我收回我刚才说' + target + '号查杀的话？', '我说' + target + '号查杀的话收回，前提是2号认狼。']) {
      assertActive([next(hit + tail)], [wolf(0, undefined, target)]);
    }
  });

  test(label + '撤回席号的模型锚点不能为之后的同席重报背书', () => {
    const hit = target + '号查杀。';
    const undo = '我刚才说' + target + '号查杀的话撤回。';
    const text = hit + undo + hit;
    const stateNow = state(counts, [next(text)]);
    for (const i of [0, 1, 2]) {
      const table = readTable(stateNow, row => [model(row)[i]]);
      const expected = i === 2 ? [wolf(0, undefined, target)] : [];
      assert.deepEqual(active(table, actor), expected);
      assert.deepEqual(active(citationTable(table.confirmed), actor), expected);
      const estimate = table.statements.find(s => s.estimate).estimate;
      assert.deepEqual(estimate.anchor, model({ text })[i].anchor);
      if (i < 2) assert.equal(estimate.withheld, 'withdrawn');
    }
  });

  test(label + '实发前查验撤回范围，避免带出身份和守救记录', () => {
    const guard = counts === standardTwelve;
    const role = guard ? 'GUARD' : 'WITCH';
    const hit = target + '号查杀。';
    const undo = '刚才我说' + target + '号查杀的话收回。';
    const play = events => decide(state(counts, events, { selfSeat: target, role,
      privateInfo: guard ? { guards: [{ day: 1, seat: 4 }] } : { potions: [{ day: 1, seat: 4, kind: 'save' }] },
    }));
    for (const events of [[next(hit + undo)], [next(hit), next(undo)], [next(hit + undo + '我更正：' + target + '号金水。')]]) {
      const { action, audit } = play(events);
      assert.equal(audit.plan.identity, undefined);
      assert.equal(audit.plan.guards, undefined);
      assert.equal(audit.plan.potions, undefined);
      assert.doesNotMatch(action.speech, /女巫|守卫|解药|救了|守护|报我查杀/);
    }
    for (const events of [[next(hit), speech(2, 3, undo)], [next(hit + undo + hit)]]) {
      assert.equal(play(events).audit.plan.identity, role);
    }
  });

  test(label + '对单一明确引文的本人追认可生效，冒名、否认、条件和多份引文不授权', () => {
    const quote = '“第三夜我验' + target + '号查杀”';
    for (const text of [quote + '是他替我整理的，我现在正式认领为本局本人查验。',
      '他昨天提到过' + quote + '。这就是我本人本局的查验，我正式确认。',
      '他说我只会复读，我正式重申' + fresh]) {
      assertActive([first, second, next(text)], [...old, wolf(2, 3, target)]);
    }
    for (const tail of ['我不认领为本局本人查验。', '我确认是他本局的查验。', '这就是他本局的查验，我正式确认。',
      '如果我正式认领为本局本人查验，你信吗？', '我正式认领为本局本人查验？',
      '“第三夜我验2号金水”是他写的，我正式认领为本局本人查验。']) {
      assertActive([first, second, next(quote + tail)], old);
    }
  });

  test(label + '首晚与首夜指向同一夜，指示语中的否认与本人确认限定引文', () => {
    const report = '首晚我验' + target + '号查杀。';
    assertActive([first, next(report)], []);
    assertActive([next(report)], [wolf(0, 1, target)]);
    for (const prefix of ['我否认这句话', '我否认刚才那段话', '我否认那个说法']) {
      assertActive([first, second, next(prefix + '：' + fresh)], old);
    }
    const quoted = '4号写的是“' + fresh.slice(0, -1) + '”。';
    const confirm = '我正式认领为本局本人查验。';
    assertActive([next(quoted + confirm)], [wolf(0, 3, target)]);
    for (const text of [quoted, quoted + '我同意。', '4号昨天写的是“' + fresh + '”' + confirm]) {
      assertActive([next(text)], []);
    }
  });

  test(label + '按行动窗口重建报验，冲突不会触发本席技能披露或改变身份硬约束', () => {
    const hidden = next('我更正：' + other, { private: true });
    const pk = next(other, { round: 2 });
    const rival = speech(4, 3, '第二夜我验2号金水。');
    const events = [first, second, hidden, rival, pk];
    const before = state(counts, events);
    assert.deepEqual(active(readTable(before), actor), old);
    const after = { ...before, round: 2, pk: true, pkSeats: [actor, target] };
    const table = readTable(after);
    assert.deepEqual(active(table, actor), [old[0]]);
    assert.deepEqual(active(table, 4), [good(3, 2, 2)]);
    assert.deepEqual(table.eventIndices, [0, 1, 3, 4]);
    const guard = counts === standardTwelve;
    const play = events => decide(state(counts, events, {
      selfSeat: target, role: guard ? 'GUARD' : 'WITCH',
      privateInfo: guard ? { guards: [{ day: 1, seat: 4 }] } : { potions: [{ day: 1, seat: 4, kind: 'save' }] },
    }));
    const baseline = play([first, speech(actor, 2, '我再听听。')]);
    const frozen = play([first, second, next(other)]);
    assert.equal(frozen.audit.plan.identity, undefined);
    assert.doesNotMatch(frozen.action.speech, /报我查杀|守护记录|用药记录/);
    assert.deepEqual(frozen.audit.roleCertainty, baseline.audit.roleCertainty);
    assert.deepEqual(frozen.audit.wolfProbabilities, baseline.audit.wolfProbabilities);
    assert.equal(play([first, second, next('我更正：' + other)]).audit.plan.identity, guard ? 'GUARD' : 'WITCH');
  });
}

test('未见到模型支持的冲突也会停用两路旧报验，不会因模型漏识别接受一边', () => {
  const old = speech(2, 1, '首夜我验5号查杀。');
  const opposite = speech(2, 2, '首夜我验7号金水。');
  const table = readTable(state(standardEight, [old, opposite]), x => x.text === old.text ? model(x) : []);
  assert.deepEqual(active(table, 2), []);
  assert.deepEqual(active(table.confirmed, 2), []);
  assert.deepEqual(active(citationTable(table.confirmed), 2), []);
});

test('八人补跳估计不使用已冻结的查杀，隐蔽信息和未来发言不抹掉有效的旧依据', () => {
  const old = speech(2, 1, '我是预言家。首夜我验5号查杀。');
  const stale = speech(2, 2, '首夜我验7号金水。');
  const counter = speech(5, 3, '我是预言家。');
  const seen = events => decide(state(standardEight, events)).audit.claimEvidence.find(s => s.seat === 5).checked;
  assert.equal(seen([old, stale, counter]), false);
  assert.equal(seen([old, { ...stale, private: true }, counter]), true);
  assert.equal(seen([old, counter, { ...stale, day: 4 }]), true);
});

test('只将模型锚点所在的那条本人报验和对应夜次用于核对，旧局及夜次数字不能借位', () => {
  const run = (text, classify) => readTable(state(standardTwelve, [speech(9, 3, text)]), classify);
  const words = '首夜我验5号查杀。第二夜我验5号查杀。';
  const first = run(words, x => model(x).slice(0, 1));
  assert.deepEqual(active(first.confirmed, 9), [wolf(0, 1, 5)]);
  const old = run('上把昨晚我验5号查杀。本局，首夜我验5号查杀。', x => model(x).slice(0, 1));
  assert.deepEqual(active(old, 9), []);
  assert.deepEqual(active(old.confirmed, 9), []);
  const wrong = run('第2夜我验2号金水。', () => [{ kind: 'good', target: 2, score: .95, anchor: [1, 2] }]);
  assert.deepEqual(active(wrong, 9), []);
  assert.deepEqual(active(wrong.confirmed, 9), []);
});

test('模型对查杀同时给出的怀疑不在报验冻结后变成另一项独立推理信号', () => {
  const events = [speech(2, 1, '首夜我验5号查杀。'), speech(2, 2, '首夜我验6号查杀。')];
  const duplicate = x => model(x).flatMap(hit => [hit, { ...hit, kind: 'suspect' }]);
  assert.deepEqual(readTable(state(standardTwelve, events), duplicate).signals, []);
  const extra = speech(2, 2, '首夜我验6号查杀。我怀疑6号。');
  const independent = x => [...model(x), ...(x.text.includes('怀疑')
    ? [{ kind: 'suspect', target: 6, score: .91, anchor: [x.text.lastIndexOf('6'), x.text.lastIndexOf('6') + 1] }] : [])];
  assert.deepEqual(readTable(state(standardTwelve, [events[0], extra]), independent).signals
    .map(s => [s.kind, s.target]), [['suspect', 6]]);
});

test('夜次可以独立作同句时间状语，不能跨句、跨引号或越过计划借用', () => {
  for (const [lead, night] of [['第二夜，', 2], ['前晚：', 2], ['昨日清晨往前数一夜，', 2],
    ['今天早上往前数两夜，', 2], ['首夜。', undefined], ['“前晚”，', undefined]]) {
    const table = readTable(state(standardTwelve, [speech(9, 3, lead + '我验12号查杀。')]));
    assert.deepEqual(active(table, 9), [wolf(0, night, 12)], lead);
  }
  const planned = readTable(state(standardTwelve, [speech(9, 3, '第四夜，我验12号查杀。')]));
  assert.deepEqual(active(planned, 9), []);
});
