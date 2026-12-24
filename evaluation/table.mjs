import { play, demo } from './referee.mjs';
import { opening, checkOpening, turn, closing, checkClosing } from './tasks.mjs';

function request(prompt, kind, deadlineMs = null) {
  return { type: 'task', kind, prompt, deadlineMs };
}

export function* table(options = demo, clock = Date.now, gameId) {
  const match = play(options);
  let step = match.next();
  if (step.done) throw new Error('尚未行动就结算');
  const { selfSeat, role } = step.value;
  const brief = yield request(opening(step.value), 'CONFIRM_GAME_BRIEF');
  checkOpening(brief, selfSeat);
  let accepted = 1;
  const moves = [];
  while (!step.done) {
    const view = step.value;
    // 模拟网关交替发出有绝对截止时间和未声明截止的任务。
    const deadlineMs = accepted % 2 === 1 ? clock() + 15000 : null;
    const action = yield request(turn(view, deadlineMs), view.options[0].actionType, deadlineMs);
    if (deadlineMs !== null && clock() >= deadlineMs) throw new Error('本轮已过期');
    if (action?.speech?.includes('只在夜聊中出现的短语')) throw new Error('私聊进入发言');
    step = match.next(action);
    moves.push(action.actionType);
    accepted++;
  }
  const result = step.value;
  for (const round of [1, 2]) {
    const action = yield request(closing(result, round, gameId), 'POSTGAME_REVIEW_SPEAK');
    checkClosing(result, round, action);
    accepted++;
  }
  return { summary: { winner: result.winner, days: result.days, role, selfSeat, seats: 8, accepted,
    moves, votes: result.events.filter(e => e.type === 'vote').length, reviews: 2 }, result };
}
