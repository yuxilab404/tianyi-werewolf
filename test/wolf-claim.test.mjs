import assert from 'node:assert/strict';
import test from 'node:test';
import { eightSeats, standardEight, standardTwelve, twelveSeats } from '../core/board.mjs';
import { decide } from '../core/engine.mjs';
import { readTable } from '../core/evidence.mjs';

const talk = (seat, text, day = 1, round = 1) => ({ type: 'speech', seat, text, day, round });
const reveal = (seat, role) => ({ type: 'reveal', day: 1, seat, role });
const early = [talk(1, '我是平民，先听发言。'), talk(2, '我怀疑5号。')];
const ask = talk(4, '3号，你是什么身份？');

function state(role, { actionType = 'DAY_SPEAK', limit = 210, ...rest } = {}) {
  const vote = actionType === 'DAY_VOTE';
  return { day: 1, phase: 'day', round: 1, selfSeat: 3, counts: standardEight, role, events: early, prior: [],
    alive: actionType === 'LAST_WORD' ? eightSeats.filter(s => s !== 3) : eightSeats,
    privateInfo: { checks: [], teammates: role === 'WOLF' ? [6] : [], victim: null, proposal: null },
    options: [{ actionType, targets: vote ? eightSeats : [] }],
    limits: vote ? { voteReason: limit } : { speech: limit }, ...rest };
}
const identity = ({ action }) => action.speech.match(/【身份声明】([^【]*)/)?.[1];

test('狼人在普通发言、被问身份、被查杀、自辩和遗言时的身份说法与平民一致', () => {
  const windows = {
    普通: {}, 被问: { events: [...early, ask] },
    被查杀: { events: [...early, talk(7, '我是预言家。我验3号是狼。我投3号。')] },
    自辩: { round: 2, pk: true, pkSeats: [3, 5] }, 遗言: { actionType: 'LAST_WORD' },
  };
  for (const [name, extra] of Object.entries(windows)) {
    const wolf = decide(state('WOLF', extra));
    assert.match(identity(wolf) ?? '', /我是平民/, name);
    assert.equal(identity(wolf), identity(decide(state('VILLAGER', extra))), name);
    assert.doesNotMatch(wolf.action.speech, /狼人|队友|同伴|暂不公开/, name);
  }
});

test('虚报身份只留在公开说法里，本席身份和队友判断不变', () => {
  const said = decide(state('WOLF'));
  assert.deepEqual(said.audit.plan.fiction, { kind: 'identity', role: 'VILLAGER' });
  assert.equal(decide(state('VILLAGER')).audit.plan.fiction, undefined);
  const events = [...early, talk(3, said.action.speech)];
  for (const actionType of ['DAY_VOTE', 'DAY_SPEAK']) {
    const { action, audit } = decide(state('WOLF', { actionType, day: 2, events, prior: [{ day: 1, ...said }] }));
    assert.equal(audit.evidence.claims[3], 'VILLAGER');
    assert.deepEqual(audit.constraints.find(c => c.source === 'self'), { source: 'self', seat: 3, role: 'WOLF' });
    assert.equal(audit.wolfProbabilities[6], 1);
    for (const s of [1, 2, 4, 5, 7, 8]) assert.equal(audit.wolfProbabilities[s], 0);
    if (actionType === 'DAY_VOTE') assert.doesNotMatch(action.voteReason, /平民/);
    else assert.match(identity({ action }), /我是平民/);
  }
  // 其他席位听到的与平民自报没有区别。
  const heard = readTable({ ...state('SEER'), selfSeat: 1, events });
  assert.equal(heard.claims[3], 'VILLAGER');
});

test('此前公开过别的身份、身份已翻开或平民已满时，狼人不再认民', () => {
  const blocked = {
    报过猎人: [talk(3, '我是猎人。'), ask], 本席已翻狼: [reveal(3, 'WOLF'), ask],
    平民已满: [reveal(1, 'VILLAGER'), reveal(2, 'VILLAGER'), reveal(5, 'VILLAGER'), ask],
  };
  for (const [name, events] of Object.entries(blocked)) {
    const { action, audit } = decide(state('WOLF', { events }));
    assert.equal(audit.plan.identity, undefined, name);
    assert.equal(audit.plan.fiction, undefined, name);
    assert.match(action.speech, /暂不公开具体身份/, name);
  }
});

test('夜间商量刀口不套用公开身份，字数不足时先保当前判断', () => {
  const night = decide(state('WOLF', { actionType: 'WOLF_KILL', phase: 'night',
    options: [{ actionType: 'WOLF_KILL', targets: [1, 2, 4] }] }));
  assert.doesNotMatch(night.action.speech, /平民/);
  for (const limit of [4, 8, 12]) {
    const { action } = decide(state('WOLF', { limit }));
    assert.ok([...action.speech].length <= limit);
    assert.match(action.speech, /待定|没定票/);
  }
});

test('十二人局的狼人和白狼王在日间与警上同样认民', () => {
  for (const role of ['WOLF', 'WHITE_WOLF_KING']) {
    const teammates = [3, 6, 9];
    const roles = role === 'WOLF' ? ['WOLF', 'WOLF', 'WHITE_WOLF_KING'] : ['WOLF', 'WOLF', 'WOLF'];
    const view = { selfSeat: 12, role, counts: standardTwelve, alive: twelveSeats, phase: 'day', day: 2, round: 1,
      options: [{ actionType: 'DAY_SPEAK', targets: [] }], limits: { speech: 200 }, sheriffSeat: null,
      events: [talk(2, '12号，你是什么身份？', 2)],
      privateInfo: { checks: [], teammates, teammateRoles: Object.fromEntries(teammates.map((s, i) => [s, roles[i]])) } };
    const { action, audit } = decide(view);
    assert.match(action.speech, /我是平民/);
    assert.doesNotMatch(action.speech, /狼王|队友|暂不公开/);
    assert.deepEqual(audit.constraints.find(c => c.source === 'self'), { source: 'self', seat: 12, role });
    const campaign = decide({ ...view, day: 1, events: [], options: [{ actionType: 'SHERIFF_SPEAK', targets: [] }] });
    assert.match(campaign.action.speech, /我是平民/);
    assert.deepEqual(campaign.audit.plan.fiction, { kind: 'identity', role: 'VILLAGER' });
  }
});
