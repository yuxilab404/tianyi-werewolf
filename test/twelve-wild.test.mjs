import test from 'node:test';
import assert from 'node:assert/strict';
import { standardTwelve, twelveSeats } from '../core/board.mjs';
import { validateAction } from '../adapters/dsh/contract.mjs';
import { runTwelveArena } from '../evaluation/twelve-arena.mjs';
import { createTwelveWild } from '../evaluation/twelve-wild.mjs';

function request(actionType, role = 'VILLAGER') {
  const vote = actionType === 'DAY_VOTE';
  return {
    counts: standardTwelve, selfSeat: 6, alive: twelveSeats, role, sheriffSeat: null,
    day: 1, phase: 'day', round: 1, pk: false, pkSeats: [], sheriffPk: false,
    options: [{ actionType, targets: vote ? twelveSeats : [] }],
    privateInfo: {
      checks: [], teammates: role === 'WOLF' ? [1, 3, 11] : [], victim: null, proposal: null,
    },
    limits: vote ? { voteReason: 210 } : { speech: 210 },
    events: [], prior: [],
  };
}

test('同席号同报验的真预和悍跳者共用警选发言，悍跳不固定在最小号狼', () => {
  for (const table of ['anchor', 'shift']) {
    let same = 0;
    for (let seed = 1; seed <= 512; seed++) {
      const play = createTwelveWild(seed, table);
      const wolf = play(request('SHERIFF_SPEAK', 'WOLF')).action;
      const report = /第1夜我验了(\d+)号，是(狼人|好人)。/u.exec(wolf.speech);
      if (!report) continue;
      const seer = request('SHERIFF_SPEAK', 'SEER');
      seer.privateInfo.checks.push({ day: 1, seat: Number(report[1]), wolf: report[2] === '狼人' });
      const genuine = play(seer).action;
      if (!genuine.speech.includes('预言家')) continue;
      assert.deepEqual(wolf, genuine);
      same++;
    }
    assert(same > 0);
  }
});

test('双方都能报民、保留身份或冒认，报民与否不能唯一确定阵营', () => {
  for (const role of ['WOLF', 'VILLAGER']) {
    const said = new Set();
    for (let seed = 1; seed <= 1024 && said.size < 4; seed++) {
      const play = createTwelveWild(seed, 'shift');
      const text = play(request('DAY_SPEAK', role)).action.speech;
      const claim = /(预言家|平民|女巫|猎人|守卫)。/u.exec(text)?.[1];
      said.add(!claim ? '未报' : ['平民', '预言家'].includes(claim) ? claim : '其他神职');
    }
    assert.deepEqual(said, new Set(['未报', '平民', '预言家', '其他神职']));
  }
});

test('投票仅看已经公开的发言和本人技能，候选收窄后只投合法席位', () => {
  const base = request('DAY_VOTE');
  base.options[0].targets = [4, 5];
  const extra = structuredClone(base);
  const speech = { type: 'speech', day: 1, round: 1, seat: 2, text: '我是预言家。第1夜我验了4号，是狼人。' };
  extra.privateInfo = { teammates: [4], checks: [{ day: 1, seat: 4, wolf: true }], victim: 5, proposal: 5 };
  extra.events = [{ ...speech, private: true }, { ...speech, day: 2 }, { ...speech, afterVote: true },
    { type: 'vote', day: 1, round: 1, seat: 8, target: 5 }];
  for (const table of ['anchor', 'shift']) {
    const targets = new Set();
    for (let seed = 1; seed <= 32; seed++) {
      const play = createTwelveWild(seed, table);
      const result = play(base);
      assert.deepEqual(result, play(extra));
      targets.add(result.action.actionData.targetSeat);
    }
    assert.deepEqual(targets, new Set([4, 5]));
  }
});

test('狼能依据公开压力改投同伴，已获票权优势时避开同伴', () => {
  const wolf = request('DAY_VOTE', 'WOLF');
  wolf.events = [2, 4, 5, 7].map(seat => ({ type: 'speech', day: 1, round: 1, seat, text: '我投3号。' }));
  const strong = { ...wolf, alive: [1, 2, 3, 4, 6, 11], events: wolf.events.slice(0, 2) };
  strong.options = [{ actionType: 'DAY_VOTE', targets: strong.alive }];
  let distance = 0;
  for (let seed = 1; seed <= 32; seed++) {
    const play = createTwelveWild(seed);
    if (play(wolf).action.actionData.targetSeat === 3) distance++;
    assert([2, 4].includes(play(strong).action.actionData.targetSeat));
  }
  assert(distance > 0);
});

test('合成对手逐动作通过接入契约，同策略全桌轮换受测席不改变行动', () => {
  assert.throws(() => createTwelveWild(1, 'unknown'));
  for (const table of ['anchor', 'shift']) {
    const factory = () => {
      const play = createTwelveWild(12345, table);
      return view => {
        const answer = play(view);
        validateAction(view, answer.action);
        return answer;
      };
    };
    const run = selfSeat => runTwelveArena({ seed: 64952, behaviorSeed: 12345,
      opponentFactory: factory, decider: factory(), selfSeat });
    const first = run(2), last = run(11);
    assert.deepEqual(first.actions, last.actions);
    assert.deepEqual(first.events, last.events);
    assert.equal(first.winner, last.winner);
  }
});
