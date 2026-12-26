import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { readTable } from '../core/evidence.mjs';
import { createLateVoteLearner, lateVoteInput } from './late-vote-value.mjs';
import { runTwelveArena } from './twelve-arena.mjs';

// 第四天 4 号末狼不知道女巫在 5 还是 6。其余席的首投、PK、刀和毒都只看
// 固定的合成打法和各自技能窗口。只交换 5、6 的身份，不能更改投前视图。
function duel(witch, ballot) {
  const roles = { 1: 'SEER', 2: 'GUARD', 3: 'HUNTER', 4: 'WOLF', 5: 'VILLAGER', 6: 'VILLAGER',
    7: 'VILLAGER', 8: 'VILLAGER', 9: 'VILLAGER', 10: 'WOLF', 11: 'WOLF', 12: 'WHITE_WOLF_KING' };
  roles[witch] = 'WITCH';
  const lean = { 3: 6, 5: 6, 6: 5, 7: 4 };
  let locked;
  function player(v) {
    const { selfSeat: s, day, pk, options, limits, role } = v;
    const type = options[0].actionType;
    function play(actionType = type, target = null, text = '按公开发言投票。') {
      const fields = Object.fromEntries(Object.keys(limits).map(k => [k, text]));
      return { action: { actionType, actionData: target ? { targetSeat: target } : {}, ...fields } };
    }
    switch (type) {
      case 'SHERIFF_JOIN': return play('SHERIFF_DECLINE');
      case 'WOLF_KING_PASS':
      case 'LAST_WORD': return play();
      case 'WITCH_SAVE':
      case 'WITCH_SKIP_SAVE': return play('WITCH_SKIP_SAVE');
      case 'WITCH_POISON': return day < 5 ? play('WITCH_SKIP_POISON') : play(type, 4);
      case 'SEER_CHECK': return play('SEER_SKIP_CHECK');
      case 'GUARD_ACT': return play('GUARD_PASS');
      case 'WOLF_STRIKE': return play(type, [1, 2, 8, 9, 3][day - 1]);
      case 'DAY_SPEAK':
        if (day !== 4 || pk) return play();
        return play(type, null, (role === 'HUNTER' ? '我是猎人。' : '') +
          (s === 4 ? '我还没定票。' : '我倾向投' + lean[s] + '号。'));
      case 'DAY_VOTE':
        if (day < 4) return play(type, 9 + day);
        // 投自己也可能使 4、6 号进入 PK。复投时只从当轮合法目标中选。
        if (pk) return play(type, s === 3 ? 6 : Math.min(...options[0].targets));
        if (s !== 4) return play(type, lean[s]);
        locked = v;
        return ballot === null ? play('DAY_VOTE_ABSTAIN') : play(type, ballot);
      default: throw new Error('出现预期外的窗口 ' + type);
    }
  }
  const game = runTwelveArena({ roles, selfSeat: 4, decider: player, opponentFactory: () => player });
  assert.equal(game.gap, null);
  assert(['GOOD', 'WOLF'].includes(game.winner));
  const first = game.events.filter(e => e.type === 'vote' && e.day === 4 && e.round === 1);
  assert.equal(first.find(e => e.seat === 4).target, ballot);
  const peers = Object.fromEntries(first.filter(e => e.seat !== 4).map(e => [e.seat, e.target]));
  const pk = game.events.some(e => e.type === 'exileRunoff' && e.day === 4);
  const exile = game.events.find(e => e.type === 'death' && e.day === 4 && e.cause === 'exile')?.seat;
  assert(exile);
  const day = exile === 4 ? -1 : 1;
  return { locked, peers, result: { ballot, pk, exile, winner: game.winner },
    scores: { direct: pk ? 0 : day, day, win: Number(game.winner === 'WOLF') } };
}

// 两副牌各跑六次，比较相同投前输入下的行动价值。权重是假设，未做留出评测。
// 只用本席收到的事件解析投票倾向。每条路径的真值仅在结束后给分。
export function probeLateVote() {
  const targets = [null, 3, 4, 5, 6, 7];
  const worlds = [5, 6].map(witch => targets.map(target => duel(witch, target)));
  const { locked, peers } = worlds[0][0];
  assert.deepEqual(targets, [null, ...locked.alive]);
  assert(!locked.events.some(e => e.day === 4 && e.type === 'vote'));
  for (const run of worlds.flat()) {
    assert.deepEqual(run.locked, locked);
    assert.deepEqual(run.peers, peers);
  }
  const { claims, tentative } = readTable(locked);
  assert.deepEqual(tentative, { 3: 6, 5: 6, 6: 5, 7: 4 });
  const input = lateVoteInput({ ...locked, claims, lean: tentative });
  const scenarios = [0.25, 0.5, 0.75].map(witchAtFive => {
    const model = createLateVoteLearner();
    model.observe(input, '固定应对', witchAtFive, worlds[0].map(r => r.scores));
    model.observe(input, '固定应对', 1 - witchAtFive, worlds[1].map(r => r.scores));
    const { direct, day, terminal, values } = model.finish()(input);
    return { witchAtFive, direct: targets[direct], day: targets[day], terminal: targets[terminal],
      dayWin: values[day].win, terminalWin: values[terminal].win };
  });
  return { witch5: worlds[0].map(r => r.result), witch6: worlds[1].map(r => r.result), scenarios };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(probeLateVote(), null, 2));
}
