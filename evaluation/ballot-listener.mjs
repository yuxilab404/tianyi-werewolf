// 仅供十二人离线裁判。原策略只读普通正文，新增末栏只在这个实验的核票器里解释。
// 限定为封闭的合成语法，不能从引语、转述、条件句推导真实投票。
import { isWolf, isSeatNumber, boardSize } from '../core/board.mjs';
import { readTable, visibleEvents } from '../core/evidence.mjs';
import { confirmedSpeaking } from '../core/speaking.mjs';
import { maySeeCheck } from '../core/visibility.mjs';

const field = '\n【核票】';
const question = /^(\d+)号，请核对第(\d+)天第(\d+)轮放逐票，你和我各投了谁？$/u;
const answer = /^答(\d+)号，第(\d+)天第(\d+)轮放逐票，(?:我给了(\d+)号，你给了(\d+)号|你的选择是(\d+)号，我的选择是(\d+)号)。$/u;
const ordinary = e => e.type === 'speech' && !e.sheriff && !e.lastWord && e.round === 1;
const same = (a, b) => a.day === b.day && a.round === b.round;
const part = text => text.split(field);
const original = e => e.type === 'speech' ? { ...e, text: part(e.text)[0] } : e;

// 同一权威票簿，双方都必须有当时已公布、目标有效的放逐票。警选票、弃票不补。
function pair(view, table, actor, other, when) {
  const size = boardSize(view.counts);
  const usable = b => b.day < view.day && (b.round === 1 || b.round === 2) && isSeatNumber(b.target, size);
  const theirs = table.ballots.filter(b => b.actor === other && usable(b));
  const mine = table.ballots.findLast(b => b.actor === actor && usable(b) && (!when || same(when, b)) &&
    theirs.some(row => same(row, b)));
  if (mine) return { mine, other: theirs.find(row => same(row, mine)) };
}

function context(view) {
  const { visible: rows, indices } = visibleEvents(view);
  const table = readTable({ ...view, events: rows.map(original) });
  return { rows, indices, table };
}

function readRequest(view, ctx) {
  const { rows, indices, table } = ctx;
  const index = rows.findIndex(e => ordinary(e) && e.text.includes(field));
  if (index < 0) return;
  const first = rows[index], message = part(first.text);
  const match = message.length === 2 && question.exec(message[1]);
  if (!match || first.day !== view.day) return;
  const [, other, day, round] = match.map(Number);
  if (other === first.seat || !view.alive.includes(other) || !view.alive.includes(first.seat)) return;
  const votes = pair(view, table, first.seat, other, { day, round });
  if (!votes || votes.mine.eventIndex >= index || votes.other.eventIndex >= index) return;
  return { actor: first.seat, other, day, round, votes, index, eventIndex: indices[index] };
}

// 只在原顺位当前能提问或回答。无完整顺位或超字数则不猜、不截断。
export function appendExchange(view, action, mode) {
  if (action.actionType !== 'DAY_SPEAK' || view.pk || view.round !== 1 || view.day < 2) return action;
  const ctx = context(view);
  const speaking = confirmedSpeaking({ ...view, events: ctx.rows });
  if (!speaking) return action;
  let suffix;
  if (!ctx.rows.some(e => ordinary(e) && e.text.includes(field))) {
    const now = { type: 'speech', day: view.day, round: 1, seat: view.selfSeat, text: action.speech };
    const { announced, tentative } = readTable({ ...view, events: [now] });
    const other = announced[view.selfSeat] ?? tentative[view.selfSeat];
    if (!speaking.pending.slice(1).includes(other)) return action;
    const votes = pair(view, ctx.table, view.selfSeat, other);
    if (!votes) return action;
    const { day, round } = votes.mine;
    suffix = other + '号，请核对第' + day + '天第' + round + '轮放逐票，你和我各投了谁？';
  } else {
    const q = readRequest(view, ctx);
    if (!q || q.other !== view.selfSeat || !speaking.spoken.includes(q.actor)) return action;
    const { mine: { target: a }, other: { target: b } } = q.votes;
    const prefix = '答' + q.actor + '号，第' + q.day + '天第' + q.round + '轮放逐票，';
    // 故意错误的说法仅为负控，不属于可发布发言。
    const falseTarget = b % boardSize(view.counts) + 1;
    const options = {
      generic: '我会再查一下。',
      exact: prefix + '我给了' + b + '号，你给了' + a + '号。',
      paraphrase: prefix + '你的选择是' + a + '号，我的选择是' + b + '号。',
      rumor: prefix + '我给了' + falseTarget + '号，你给了' + a + '号。',
    };
    suffix = options[mode];
    if (!suffix) throw new Error('未登记的答复');
  }
  const speech = action.speech + field + suffix;
  return [...speech].length <= view.limits.speech ? { ...action, speech } : action;
}

export function verifyExchange(view, ctx = context(view)) {
  const q = readRequest(view, ctx);
  if (!q) return;
  const { rows, indices } = ctx;
  const index = rows.findIndex((e, i) => i > q.index && ordinary(e) && e.day === view.day && e.seat === q.other);
  const message = index < 0 ? [] : part(rows[index].text);
  const match = message.length === 2 && answer.exec(message[1]);
  const { votes, ...request } = q;
  const trace = { ...request, source: [indices[votes.mine.eventIndex], indices[votes.other.eventIndex]],
    reply: indices[index] ?? null };
  if (!match) return { ...trace, status: 'missing' };
  const [, actor, day, round, otherA, mineA, mineB, otherB] = match.map(Number);
  if (actor !== q.actor || day !== q.day || round !== q.round) return { ...trace, status: 'unrelated' };
  const stated = [mineA || mineB, otherA || otherB];
  const status = stated[0] === votes.mine.target && stated[1] === votes.other.target ? 'verified' : 'contradicted';
  return { ...trace, stated, status };
}

export function oldView(view) {
  const events = view.events.map(original);
  const prior = view.prior.map(p => p.action.speech ? { ...p,
    action: { ...p.action, speech: part(p.action.speech)[0] } } : p);
  return { ...view, events, prior };
}

// 普通特征用当前公开立场、本席先前选择与候选身份自述。交叉票型特征只查被问席。
// 变量没有“被点名”“文案类别”或“应该改投谁”。添加核对信息不改动基础证据。
export function audienceRows(view) {
  if (view.options[0].actionType !== 'DAY_VOTE' || view.day < 2 || view.round !== 1 ||
      view.pk || isWolf(view.role)) return;
  const ctx = context(view), { table } = ctx;
  const { signals, claims, ballots, announced, tentative } = table;
  const me = view.selfSeat;
  const check = s => view.privateInfo.checks.find(c => c.seat === s && maySeeCheck(view, c))?.wolf;
  const previous = ballots.findLast(b => b.actor === me);
  const rows = [];
  for (const seat of view.options[0].targets) {
    if (seat === me || !view.alive.includes(seat)) continue;
    const own = announced[me] === seat || tentative[me] === seat;
    const signalCount = k => signals.filter(s => s.kind === k && s.target === seat &&
      (s.day === view.day || k.startsWith('check'))).length;
    const base = [1, Number(claims[seat] === 'SEER'), Number(claims[seat] === 'VILLAGER'),
      Number(claims[seat] && !['SEER', 'VILLAGER'].includes(claims[seat]) || false),
      signalCount('checkWolf'), signalCount('checkGood'), signalCount('vote'), signalCount('suspect'),
      Number(own), Number(announced[me] === seat), Number(announced[seat] === me || tentative[seat] === me),
      Number(previous?.target === seat), Number(view.sheriffSeat === seat)];
    const votes = pair(view, table, me, seat);
    const row = { seat, base, known: check(seat) };
    if (votes) {
      const { mine, other } = votes;
      const crowd = ballots.filter(b => same(b, other) && b.target === other.target && b.actor !== seat);
      row.relation = [1, Number(mine.target === other.target), Number(other.target === me),
        Number(mine.target === seat), Number(!!other.promised && other.promised !== other.target),
        Number(claims[other.target] === 'SEER'), Number(view.alive.includes(other.target)),
        Number(crowd.length === 0), crowd.length / boardSize(view.counts),
        Number(ctx.rows.some(e => e.type === 'death' && e.seat === other.target && e.cause === 'night'))];
      row.window = { day: mine.day, round: mine.round };
    }
    rows.push(row);
  }
  return { rows, request: verifyExchange(view, ctx) };
}

const dot = (x, w) => x.reduce((a, t, i) => a + t * w[i], 0);

// 只在赛后调用。每个无私有查验的候选等权，关系可见与不可见各半。
// 固定步长与轮数的全批逻辑回归，除截距外 L2 为 0.002。
export function fitListener(examples) {
  if (!examples.length || !examples.some(e => e.relation)) throw new Error('缺少独立训练样本');
  const baseSize = examples[0].base.length;
  const width = baseSize + examples.find(e => e.relation).relation.length;
  const data = examples.flatMap(({ base, relation, label }) =>
    [{ x: base, label }, { x: relation ? [...base, ...relation] : base, label }]);
  const w = Array(width).fill(0);
  for (let step = 0; step < 250; step++) {
    const grad = w.map((v, i) => i ? 0.002 * v * data.length : 0);
    for (const { x, label } of data) {
      const err = 1 / (1 + Math.exp(-dot(x, w))) - label;
      for (let i = 0; i < x.length; i++) grad[i] += err * x[i];
    }
    for (let i = 0; i < w.length; i++) w[i] -= 0.75 * grad[i] / data.length;
  }
  return { baseSize, w };
}

export function chooseFromRows({ rows, request }, model, selfSeat, autonomous = false) {
  if (!request || request.actor !== selfSeat || !rows.length) return;
  const scores = rows.filter(r => r.known !== false).map(r => {
    const linked = r.seat === request.other && r.relation && same(r.window, request) &&
      (autonomous || request.status === 'verified');
    const base = dot(r.base, model.w);
    const delta = linked ? dot(r.relation, model.w.slice(model.baseSize)) : 0;
    return { seat: r.seat, base, delta, known: r.known, score: r.known ? Infinity : base + delta };
  });
  if (!scores.length) return;
  const best = scores.reduce((a, b) => a.score >= b.score ? a : b);
  return { target: best.seat, scores };
}
