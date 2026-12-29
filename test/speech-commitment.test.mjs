import assert from 'node:assert/strict';
import test from 'node:test';
import { eightSeats, standardEight, standardTwelve, twelveSeats } from '../core/board.mjs';
import { citationTable } from '../core/citations.mjs';
import { createDecider, decide, versions } from '../core/engine.mjs';
import { readTable } from '../core/evidence.mjs';
import { assessStance } from '../core/stance.mjs';
import { suspicionBasis } from '../core/suspicion.mjs';

const say = (seat, text, day = 1) => ({ type: 'speech', seat, text, day, round: 1 });
const view = (events, extra = {}) => ({
  day: 1, selfSeat: 2, role: 'VILLAGER', alive: eightSeats, counts: standardEight, events, phase: 'day', round: 1,
  pk: false, publicHunter: true, options: [{ actionType: 'DAY_SPEAK', targets: [] }], limits: { speech: 210 }, prior: [],
  ...extra, privateInfo: { teammates: [], checks: [], victim: null, proposal: null, ...extra.privateInfo },
});
const speaking = (order, at, day = 1) => ({ day, round: 1, channel: 'day', order, spoken: order.slice(0, at),
  pending: order.slice(at), source: 'board', complete: true });
const order = [3, 4, 5, 6, 7, 8, 1, 2];
const doubts = [say(3, '我怀疑6号。'), say(4, '我怀疑6号。'), say(5, '过。'), say(6, '我怀疑3号。'),
  say(7, '我怀疑6号。'), say(8, '过。'), say(1, '过。')];

test('末位平民说出最怀疑的人、理由和票向', () => {
  const { action, audit } = decide(view(doubts, { speaking: speaking(order, 7) }));
  assert.match(action.speech, /我倾向投6号，尚未定票/);
  // 三人质疑仍不足以拉开差距，方向照给，但说明人选接近。
  assert.match(action.speech, /【判断依据】6号怀疑3号。几个人选很接近，我先看6号/);
  assert.equal(audit.plan.stance.direction, 6);
  assert.equal(audit.plan.committed, false);
  assert.doesNotMatch(action.speech, /【追问】/);
});

test('不是末位时点名怀疑但不定票，被直接问票向才给倾向', () => {
  const early = [doubts[0], doubts[1], say(5, '过。')];
  assert.match(decide(view(early)).action.speech, /我先关注6号，还没定票/);
  const asked = decide(view([...early, say(6, '2号，你准备投谁？')])).action.speech;
  assert.match(asked, /回应6号。我倾向投6号，尚未定票/);
});

test('两三人并列最可疑时说清范围，全桌都分不开时不点名', () => {
  const tied = decide(view([say(3, '我怀疑5号。'), say(4, '我怀疑6号。'), say(7, '我怀疑5号。我怀疑6号。')]));
  const list = tied.audit.plan.stance.shortlist;
  if (list) assert.match(tied.action.speech, new RegExp(`${list[0]}号.*${list.at(-1)}号`));
  const blank = decide(view([3, 4, 5].map(s => say(s, '过。')))).action.speech;
  assert.match(blank, /还没定票/);
  assert.doesNotMatch(blank.replace('我是平民', ''), /怀疑\d号|投\d号|\d号和\d号/);
});

test('怀疑理由优先引用平台公开的票型、翻牌和夜间出局，最后才承认没有硬证据', () => {
  const vote = { type: 'vote', seat: 6, target: 7, day: 1, round: 1 };
  const reason = (events, plan = {}) => {
    const state = view(events, { day: 2 });
    return suspicionBasis(state, { target: 6, ...plan }, citationTable(readTable(state), state.counts));
  };
  const night = { type: 'death', seat: 7, day: 2, phase: 'night', cause: 'night' };
  assert.match(reason([vote, night]).basis[0], /第1天6号投了7号，7号后来夜里出局/);
  assert.match(reason([vote, { type: 'reveal', seat: 7, role: 'HUNTER', day: 1 }]).basis[0], /7号已翻牌是好人/);
  assert.equal(reason([vote, { type: 'reveal', seat: 7, role: 'WOLF', day: 1 }]).kind, 'comparison');
  const reports = [{ day: 1, seat: 4, wolf: false }];
  assert.equal(reason([say(6, '我怀疑4号。', 2)], { reports }).kind, 'against-check');
  assert.equal(reason([say(6, '我怀疑4号。', 2)]).kind, 'comparison');
  // 昨天的质疑不能说成今天的。
  assert.equal(reason([say(3, '我怀疑6号。', 1)]).kind, 'comparison');
  assert.match(reason([]).basis[0], /没有硬证据/);
});

test('狼人与平民在同一局面下都会点名，且不点同伴', () => {
  for (const [counts, alive] of [[standardEight, eightSeats], [standardTwelve, twelveSeats]]) {
    const table = [say(3, '我怀疑6号。'), say(4, '我怀疑6号。'), say(5, '我怀疑8号。')];
    const wolf = decide(view(table, { role: 'WOLF', alive, counts,
      privateInfo: { teammates: counts === standardEight ? [6] : [6, 9, 10] } }));
    const { stance } = wolf.audit.plan;
    // 虚构的点名单独记录，不冒充真实判断。
    assert.equal(stance.suspicion, undefined);
    assert.doesNotMatch(wolf.action.speech, /最怀疑6号|投6号|同伴|队友/);
  }
});

test('神职被多人施压时亮身份，只有一人质疑时仍隐藏', () => {
  const potions = [{ day: 1, seat: 5, kind: 'save' }];
  const witch = events => decide(view(events, { role: 'WITCH', privateInfo: { potions } }));
  const one = witch([say(3, '我怀疑2号。'), say(4, '过。')]);
  assert.equal(one.audit.plan.identity, undefined);
  assert.doesNotMatch(one.action.speech, /女巫|解药/);
  const two = witch([say(3, '我怀疑2号。'), say(4, '我投2号。')]);
  assert.deepEqual(two.audit.plan.pressedBy, [3, 4]);
  assert.match(two.action.speech, /我是女巫.*第1晚我用解药救了5号/);
  for (const [role, name] of [['HUNTER', '猎人'], ['GUARD', '守卫']]) {
    const state = targets => view(targets.map(s => say(s, '我怀疑2号。')),
      { role, counts: standardTwelve, alive: twelveSeats, privateInfo: { guards: [{ day: 1, seat: 5 }] } });
    assert.doesNotMatch(decide(state([3, 4])).action.speech, new RegExp(name));
    assert.match(decide(state([3, 4, 5])).action.speech, new RegExp('我是' + name));
  }
});

test('集火人数不计已撤回的怀疑和票向，重新表态后恢复', () => {
  const potions = [{ day: 1, seat: 5, kind: 'save' }];
  const run = (events, decider = decide, extra = {}) => decider(view(events, { role: 'WITCH', privateInfo: { potions }, ...extra }));
  const both = [say(3, '我怀疑2号。'), say(4, '我怀疑2号。')];
  const retract = [3, 4].map(s => say(s, '撤回我刚才的怀疑。'));
  const quiet = [[...both, ...retract], [...both, retract[0]],
    [say(3, '我投2号。'), say(4, '我投2号。'), say(3, '撤回我刚才的票。'), say(4, '我改投6号。')]];
  for (const events of quiet) {
    const { action, audit } = run(events);
    assert.equal(audit.plan.identity, undefined);
    assert.doesNotMatch(action.speech, /女巫|解药/);
  }
  // 别人的撤回、对其他席位的撤回都不影响，重新表态按新的一次算。
  for (const events of [[...both, say(5, '撤回我刚才的怀疑。')], [...both, say(3, '撤回对6号的怀疑。')],
    [...both, ...retract, say(3, '我现在怀疑2号。'), say(4, '我现在怀疑2号。')]]) {
    assert.deepEqual(run(events).audit.plan.pressedBy, [3, 4]);
  }
  // 规则听不懂、只有模型听到的怀疑照样算施压，撤回后同样失效。
  const vague = [say(3, '2号这张牌我不放心。'), say(4, '2号这张牌我不放心。')];
  const heard = createDecider({ ...versions, semanticVersion: 'fixture', classify: Object.assign(({ text }) =>
    text.includes('不放心') ? [{ kind: 'suspect', target: 2, score: .9, anchor: [0, 2] }] : [], { boardSize: 8 }) });
  assert.deepEqual(run(vague, heard).audit.plan.pressedBy, [3, 4]);
  assert.equal(run([...vague, ...retract], heard).audit.plan.identity, undefined);
});

test('假设和转述不算集火，说完假设又本人表态时照算', () => {
  const potions = [{ day: 1, seat: 5, kind: 'save' }];
  const run = (text, decider = decide) => decider(view([3, 4].map(s => say(s, text)), { role: 'WITCH', privateInfo: { potions } }));
  for (const text of ['我做个假设：我怀疑2号。', '我做个假设：我投2号。', '我做个假设：我验2号是狼。',
    '假如我怀疑2号，你们怎么看？', '5号说：“我怀疑2号。”']) {
    const { action, audit } = run(text);
    assert.equal(audit.plan.pressedBy, undefined, text);
    assert.equal(audit.plan.identity, undefined, text);
    assert.doesNotMatch(action.speech, /我是女巫|解药/, text);
  }
  assert.deepEqual(run('我做个假设：我怀疑5号。但是我现在怀疑2号。').audit.plan.pressedBy, [3, 4]);
  // 模型把假设听成怀疑时同样排除。
  const heard = createDecider({ ...versions, semanticVersion: 'fixture', classify: Object.assign(({ text }) =>
    [{ kind: 'suspect', target: 2, score: .9, anchor: [text.indexOf('2号'), text.indexOf('2号') + 2] }], { boardSize: 8 }) });
  assert.equal(run('我做个假设：我怀疑2号。', heard).audit.plan.identity, undefined);
  assert.deepEqual(run('2号这张牌我不放心。', heard).audit.plan.pressedBy, [3, 4]);
  // 顺带提到排除、口误或收回旧理由，不等于收回眼前的怀疑。同一段先说后撤才算。
  for (const text of ['2号这张牌我不放心。不因一次口误定狼。', '2号排除了其他可能，我不放心。', '这条旧理由今天撤回。2号这张牌我不放心。']) {
    assert.deepEqual(run(text, heard).audit.plan.pressedBy, [3, 4], text);
  }
  assert.equal(run('我怀疑2号。我收回刚才这句。').audit.plan.pressedBy, undefined);
  // 冒号后面展开理由时，前半句仍是本人的怀疑。设例里的冒号照样排除。
  assert.deepEqual(run('我怀疑2号：昨天说好比较几个人，今天没有下文。', heard).audit.plan.pressedBy, [3, 4]);
  for (const text of ['我做个假设：我怀疑2号：昨天说好比较，今天没有下文。', '5号说：“我怀疑2号：没有下文。”']) {
    assert.equal(run(text, heard).audit.plan.pressedBy, undefined, text);
  }
  // 明确撤回后再随口提到口误，撤回仍然有效。
  const later = ['我怀疑2号。', '撤回我刚才的怀疑。', '不因一次口误定狼。'].flatMap(text => [3, 4].map(s => say(s, text)));
  assert.equal(decide(view(later, { role: 'WITCH', privateInfo: { potions } })).audit.plan.pressedBy, undefined);
});

test('遗言报出本人查杀时不再附推测理由，没有查杀时仍说明依据', () => {
  const run = (events, wolf, limit = 210) => decide(view([...events, { type: 'death', seat: 2, day: 2, cause: 'exile' }], {
    day: 2, role: 'SEER', alive: eightSeats.filter(s => s !== 2), options: [{ actionType: 'LAST_WORD', targets: [] }],
    limits: { speech: limit }, privateInfo: { checks: [{ day: 1, seat: wolf ? 6 : 8, wolf }] } }));
  for (const events of [[say(6, '我怀疑3号。', 2)], [say(6, '我投3号。', 2)], [say(3, '我怀疑6号。', 2)],
    [{ type: 'vote', seat: 6, target: 3, day: 1, round: 1 }], []]) {
    for (const limit of [40, 210]) {
      const { action, audit } = run(events, true, limit);
      assert.equal(audit.plan.checkedWolf, true);
      assert.match(action.speech, /验6号是狼.*看6号/);
      assert.doesNotMatch(action.speech, /硬证据|同样的怀疑|怀疑3号|投3号/);
    }
  }
  const unsure = run([3, 4].map(s => say(s, '我怀疑6号。', 2)), false);
  assert.equal(unsure.audit.plan.checkedWolf, undefined);
  assert.equal(unsure.audit.plan.target, 6);
  assert.match(unsure.action.speech, /【判断依据】.*6号/);
});

test('不请报查杀的人核对自己的查杀', () => {
  const { action, audit } = decide(view([say(1, '我是预言家。我验7号是狼。')], { counts: standardTwelve, alive: twelveSeats,
    sheriffSeat: 1 }));
  assert.equal(audit.plan.target, 7);
  assert.ok(!audit.plan.outreach.candidates.includes(1));
  assert.doesNotMatch(action.speech, /【争票】1号/);
});

test('首位没有依据时直说没有怀疑对象，并交代核对什么、票给什么人，有查验先报查验', () => {
  const start = { speaking: speaking(order, 0), selfSeat: 3 };
  for (const role of ['VILLAGER', 'WOLF']) {
    const { action } = decide(view([], { ...start, role, privateInfo: { teammates: role === 'WOLF' ? [6] : [] } }));
    assert.match(action.speech, /我现在没有怀疑对象，还没定票/);
    assert.match(action.speech, /核对各人自报的身份有没有冲突.*说法对不上又讲不出理由的人，我会优先考虑投/);
    assert.doesNotMatch(action.speech, /怀疑\d号|投\d号|关注\d号/);
  }
  const seer = decide(view([], { ...start, role: 'SEER', privateInfo: { checks: [{ day: 1, seat: 5, wolf: false }] } }));
  assert.match(seer.action.speech, /我是预言家.*我第1晚验5号是好人/);
});

test('首位已有公开依据时照常点名', () => {
  const events = [{ type: 'vote', seat: 6, target: 7, day: 1, round: 1 },
    ...[1, 4, 5, 8].map(s => say(s, '我怀疑6号。')), say(6, '过。')];
  const { action, audit } = decide(view(events, { day: 2, selfSeat: 3, speaking: speaking([3, 4, 5, 6, 7, 8, 1, 2], 0, 2) }));
  assert.equal(audit.plan.firstSpeaker, true);
  assert.match(action.speech, /我先关注\d号|我倾向投\d号|之间比较/);
  assert.doesNotMatch(action.speech, /没有怀疑对象/);
});

test('两三席并列时狼人也说范围，名单里有同伴就不说', () => {
  const input = { selfSeat: 2, alive: eightSeats, role: 'WOLF', day: 1 };
  const plan = { actionType: 'DAY_SPEAK', target: 4, self: 2, point: { kind: 'question' } };
  const run = mates => assessStance({ ...input, counts: standardEight }, plan, { signals: [], ballots: [], events: [], claims: {} }, {
    compare: () => [4, 5].map(target => ({ target, score: 1, own: 1, support: 0 })),
    estimate: s => ({ wolf: mates.includes(s) ? 1 : 0 }), tied: () => true });
  assert.deepEqual(run([7]).shortlist, [4, 5]);
  assert.deepEqual(run([7]).fiction, { kind: 'shortlist', seats: [4, 5] });
  assert.equal(run([5]).shortlist, undefined);
});
