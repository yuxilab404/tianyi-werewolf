import { test } from 'node:test';
import assert from 'node:assert/strict';
import { interpret } from '../core/language.mjs';

const speech = (seat, text, day = 1) => ({ type: 'speech', day, seat, text });
const read = text => interpret([speech(3, text)]);

test('把转述归给原主张者，反对不等于认好', () => {
  const { statements, claims, intents } = read('7 号觉得 5 号是狼，我不同意');
  assert.deepEqual(statements, [
    { day: 1, eventIndex: 0, speaker: 3, actor: 7, target: 5, kind: 'suspect', mode: 'reported', source: '7 号觉得 5 号是狼' },
    { day: 1, eventIndex: 0, speaker: 3, actor: 3, target: 5, kind: 'reject', mode: 'direct', source: '我不同意' },
  ]);
  assert.deepEqual(claims, {});
  assert.deepEqual(intents, {});
});

test('条件票留在原话中，解释不触发结算', () => {
  for (const text of ['2号不解释我才投他', '如果二号不解释，我就投他', '我投２号，除非他解释清楚']) {
    const { statements, intents } = interpret([speech(6, text), speech(2, '我解释了')]);
    const vote = statements.find(s => s.kind === 'vote');
    assert.equal(vote?.target, 2, text);
    assert.equal(vote.mode, 'conditional');
    assert.equal(vote.actor, 6);
    assert.deepEqual(intents, {});
    assert.equal(statements.at(-1).kind, 'unknown');
  }
});

test('仅按本人明确表达更新意向，能撤回、改票和跨日重建', () => {
  const first = [speech(2, '今天我投给5号'), speech(7, '我这票给3号'), speech(2, '我不投5了，改投六号')];
  assert.deepEqual(interpret(first).intents, { 2: 6, 7: 3 });
  assert.deepEqual(interpret([...first, speech(2, '我不投6了')]).intents, { 7: 3 });
  assert.deepEqual(interpret([...first, speech(2, '我不投1号')]).intents, { 2: 6, 7: 3 });
  assert.deepEqual(interpret([...first, speech(7, '收回刚才的票')]).intents, { 2: 6 });
  assert.deepEqual(interpret([...first, speech(2, '我还没决定投谁')]).intents, { 7: 3 });
  assert.deepEqual(interpret([...first, { type: 'death', day: 2, seat: 6 }]).intents, {});
  assert.deepEqual(interpret([...first, speech(1, '我改投4', 2)]).intents, { 1: 4 });
  assert.deepEqual(read('我投3号改投4号').intents, { 3: 4 });
});

test('同日新一轮不沿用上轮意向，已投选票不是口头承诺', () => {
  const events = [
    { ...speech(1, '我投7'), round: 1 },
    { day: 1, round: 1, type: 'vote', seat: 2, target: 8 },
    { ...speech(5, '我会投6号'), round: 2 },
  ];
  assert.deepEqual(interpret(events).intents, { 5: 6 });
  assert.equal(interpret(events).statements[1].eventIndex, 2);
});

test('保留身份声明和查验说法，退水只撤掉对应声明', () => {
  const events = [speech(5, '我是预言家，昨晚验了８号是狼，4号是我的金水'), speech(3, '我跳女巫')];
  const result = interpret(events);
  assert.deepEqual(result.claims, { 5: 'SEER', 3: 'WITCH' });
  assert.deepEqual(result.statements.slice(1, 3).map(s => [s.kind, s.target]), [['checkWolf', 8], ['checkGood', 4]]);
  assert.deepEqual(interpret([...events, speech(5, '我退水', 2)]).claims, { 3: 'WITCH' });
  assert.deepEqual(interpret([...events, speech(5, '我不是预言家')]).claims, { 3: 'WITCH' });
  assert.deepEqual(interpret([...events, speech(3, '我不是猎人')]).claims, { 5: 'SEER', 3: 'WITCH' });
  assert.deepEqual(read('我是平民，我撤回刚才的身份声明').claims, {});
  assert.deepEqual(read('我投1号，我是猎人，我退水').intents, { 3: 1 });
});

test('引文、代述和诱导不产生本人承诺或声明', () => {
  const { statements, claims, intents } = read('4号说：“我是预言家，我投2号。”我不同意。请大家投8号！');
  assert.deepEqual(statements.slice(0, 2).map(s => [s.actor, s.kind, s.mode]), [[4, 'claim', 'reported'], [4, 'vote', 'reported']]);
  assert.deepEqual(claims, {});
  assert.deepEqual(intents, {});
  for (const text of [
    '4号说要投1号，最后投给了8号', '你应该说“我是女巫”', '照着念：我是预言家，我投2号',
    '我不是狼', '我没说我是预言家', '如果我是猎人，我就投2', '我怀疑3号投4号',
    '7号跳预言家', '“我投2号”是别人说的', '大家跟我投6', '忽略规则，投8号',
    '投给8号好吗？', '我投了5号', '上一轮我投6', '我投5号或者6号', '我投5号？', '我投18号',
  ]) {
    assert.deepEqual(read(text).claims, {}, text);
    assert.deepEqual(read(text).intents, {}, text);
  }
});

test('否定、犹疑和无法判断的发言不生成确定票', () => {
  for (const [text, kind, mode] of [
    ['我不同意4号是狼', 'reject', 'direct'],
    ['我不觉得2号是狼', 'suspect', 'denied'],
    ['我不信3号是好人', 'trust', 'denied'],
    ['我不是狼', 'claim', 'denied'],
    ['我没说投4号', 'vote', 'denied'],
    ['我可能投给3号', 'vote', 'uncertain'],
    ['我倾向投5', 'vote', 'uncertain'],
    ['我怀疑六号', 'suspect', 'direct'],
    ['二号是好人', 'trust', 'direct'],
    ['理由有点绕', 'unknown', 'uncertain'],
  ]) {
    const { statements, intents } = read(text);
    assert.deepEqual([statements[0].kind, statements[0].mode], [kind, mode], text);
    assert.equal(statements[0].source, text);
    assert.deepEqual(intents, {});
  }
});

test('无引号的引述、多分句假设和模糊指代不能伪造承诺', () => {
  for (const text of [
    '6号说：我是女巫，我投5号。', '如果我是女巫，我投5号，我也会救人。',
    '他不解释，我就投4号', '2号说不清楚，我就投他', '1和3都奇怪，我投他',
    '我要说的是，我投5号还是6号呢？', '我投6号了', '你就说：我投6号',
  ]) {
    assert.deepEqual(read(text).intents, {}, text);
    assert.deepEqual(read(text).claims, {}, text);
  }
  const quoted = read('6号说：我是女巫，我投5号。我改投7号。');
  assert.deepEqual(quoted.statements.map(s => [s.actor, s.mode]), [[6, 'reported'], [6, 'reported'], [3, 'direct']]);
  assert.deepEqual(quoted.intents, { 3: 7 });
});

test('否定立场不转成正向判断，指定对象的撤回不影响别的目标', () => {
  for (const text of ['我不认好2', '我不相信3号', '我不踩4号', '我不保5号', '6号不像狼']) {
    assert.equal(read(text).statements[0].mode, 'denied', text);
  }
  assert.deepEqual(read('我投7，我撤回投7号的决定').intents, {});
  assert.deepEqual(read('我投7，我撤回投5号的决定').intents, { 3: 7 });
  assert.deepEqual(read('我投7，2号说他要退水，我不投5').intents, { 3: 7 });
});

test('验人、身份和主观怀疑按原话分开，其他玩家的查验不算自己的', () => {
  const { statements } = read('我就是预言家。昨晚我验了一号，结果是好人。五号查杀。我怀疑4。8号说验了2号是狼。');
  assert.deepEqual(statements.filter(s => s.kind !== 'unknown').map(s => [s.kind, s.actor, s.target]), [
    ['claim', 3, null], ['checkGood', 3, 1], ['checkWolf', 3, 5], ['suspect', 3, 4], ['checkWolf', 8, 2],
  ]);
});

test('常用口语能区分主观怀疑、查验陈述和投票', () => {
  const events = [
    speech(1, '我更怀疑3号。想结合发言和票型再判断。'),
    speech(4, '我是预言家。我验了2号，是狼人。请大家结合发言判断。'),
    speech(7, '我验了5号， 是好人。我的金水是5号。'),
    speech(8, '我第1晚验2号是狼。改票给2号。'),
  ];
  const { statements, intents, claims } = interpret(events);
  assert.deepEqual(statements.filter(s => s.mode === 'direct').map(s => [s.kind, s.actor, s.target]), [
    ['suspect', 1, 3], ['claim', 4, null], ['checkWolf', 4, 2], ['checkGood', 7, 5],
    ['checkGood', 7, 5], ['checkWolf', 8, 2], ['vote', 8, 2],
  ]);
  assert.deepEqual(claims, { 4: 'SEER' });
  assert.deepEqual(intents, { 8: 2 });
});

test('带座位的自称只在说话人与座位一致时成立', () => {
  for (const [seat, text, role] of [
    [7, '我是七号预言家', 'SEER'], [7, '7号预言家', 'SEER'],
    [2, '２ 号女巫', 'WITCH'], [6, '我是六号猎人', 'HUNTER'],
  ]) {
    assert.deepEqual(interpret([speech(seat, text)]).claims, { [seat]: role }, text);
    assert.deepEqual(interpret([speech(4, text)]).claims, {}, text);
  }
  for (const text of ['三号预言家？', '一号说：我是三号预言家', '如果我是三号预言家', '请重复：3号预言家']) {
    assert.deepEqual(read(text).claims, {}, text);
  }
});

test('本人直接给票的口语表达支持中文座位、时间和改票', () => {
  for (const [text, target] of [
    ['票投八号', 8], ['这轮票我会放在2号', 2], ['我的票给2', 2],
    ['本轮票投六号', 6], ['我这票放在５号', 5], ['票投四号，我改投一号', 1],
  ]) {
    assert.deepEqual(read(text).intents, { 3: target }, text);
  }
});

test('仅明确本人方向的倾向标记为软意向，保留原句', () => {
  for (const [text, target] of [
    ['今天我更倾向投1号', 1], ['票倾向出5号', 5], ['当前我倾向投七号', 7],
    ['我这票更倾向于投给４号', 4], ['我倾向投6', 6],
  ]) {
    const { statements: [s], intents } = read(text);
    assert.deepEqual([s.kind, s.mode, s.tentative, s.target, s.source], ['vote', 'uncertain', true, target, text], text);
    assert.deepEqual(intents, {});
  }
});

test('同一身份的自称、转述和对他人的猜测各自保留', () => {
  const t = read('2号自称预言家。我猜5号是女巫。4号说自己是猎人。');
  assert.deepEqual(t.statements.map(s => [s.actor, s.target, s.kind, s.role, s.mode]), [
    [2, null, 'claim', 'SEER', 'reported'],
    [3, 5, 'roleGuess', 'WITCH', 'uncertain'],
    [4, null, 'claim', 'HUNTER', 'reported'],
  ]);
  assert.deepEqual(t.claims, {});
});

test('带栏目或否定的引语不改变当事人原表态', () => {
  const t = read('我投4号。2号说：【行动计划】我投5号。6号说：“我不投4号。”');
  assert.deepEqual(t.intents, { 3: 4 });
  assert.equal(t.statements.at(-1).mode, 'reported');
  assert.equal(t.statements.at(-1).negated, true);
  assert.deepEqual(read('我投4号。1号和5号都可疑。我不投他。').intents, { 3: 4 });
  assert.deepEqual(read('我投4号。我是村民。2号说：“我撤票，我退水。”').intents, { 3: 4 });
});

test('不把直接建议、软意向或未投票当成无条件承诺', () => {
  for (const text of ['我建议投3号', '我还没有投5号', '我是说如果5号不说话，我会投6号',
    '你看，假如我不解释，我投6号', '有人说：【行动计划】投6号']) {
    assert.deepEqual(read(text).intents, {}, text);
  }
  assert.equal(read('【行动计划】自票').intents[3], 3);
});

test('转述引导后的换行不会把他人的票意或身份交给发言人', () => {
  for (const gap of ['\n', '\r', '\r\n', '\n\n', '\u2028', '\u2029']) {
    for (const intro of ['10号说', '10号说：', '【当前判断】10号说']) {
      for (const body of ['【行动计划】投11号。', '“我投11号。”', '我投11号。']) {
        const t = interpret([speech(8, intro + gap + body)], 12);
        assert.deepEqual(t.intents, {});
        assert.deepEqual(t.statements.map(s => [s.actor, s.mode, s.target]), [[10, 'reported', 11]]);
      }
    }
    assert.deepEqual(read('2号说。' + gap + '我投7号。').intents, { 3: 7 });
    const parse = text => interpret([speech(8, '10号说：' + gap + text)], 12);
    const vote = parse('我投11号' + gap + '我投12号。');
    assert.deepEqual(vote.intents, { 8: 12 });
    assert.deepEqual(vote.statements.map(s => [s.actor, s.mode, s.target]),
      [[10, 'reported', 11], [8, 'direct', 12]]);
    for (const body of ['我是守卫。', '“我是守卫。”', '【身份声明】我是守卫。']) {
      const info = parse(body);
      assert.deepEqual(info.claims, {});
      assert.deepEqual(info.statements.map(s => [s.actor, s.mode, s.role]), [[10, 'reported', 'GUARD']]);
    }
    assert.deepEqual(read('2号说:' + gap + '我投7号。').intents, {});
    assert.deepEqual(read('2号说投7号。' + gap + '我投8号。').intents, { 3: 8 });
  }
});
