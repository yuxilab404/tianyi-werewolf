import { interpret } from '../core/language.mjs';
import { isSeatNumber } from '../core/board.mjs';

const fields = ['claim', 'good', 'wolf', 'save', 'poison', 'suspect', 'trust',
  'vote', 'lean', 'conditional', 'reported', 'denied', 'withdraw'];
const roles = ['VILLAGER', 'SEER', 'WITCH', 'HUNTER', 'WOLF'];
const voteFields = new Set(fields.slice(7));

function valid(ok) {
  if (!ok) throw new Error('INVALID_SPEECH_EVALUATION');
}

// 把基线的单段判断投影到与模型相同的评分字段。原话中的转述与当前本人表态分别计分。
export function ruleLabels(speech, size) {
  const current = new Map();
  const { statements } = interpret([{ ...speech, type: 'speech', day: 1, round: 1 }], size);
  for (const s of statements) {
    let { target, kind, mode, actor } = s;
    const direct = mode === 'direct' && actor === speech.seat;
    if (kind === 'claim' && direct) kind = s.role;
    else if (kind === 'withdraw' && s.scope === 'claim' && direct) {
      current.delete('role');
      continue;
    } else if (kind === 'vote' || kind === 'pastVote') {
      if (mode === 'reported' && actor && actor !== speech.seat && !s.negated && !s.conditional) kind = 'reported';
      else if (kind === 'pastVote' || actor !== speech.seat) continue;
      else if (s.tentative) kind = 'lean';
      else if (mode === 'denied' || mode === 'conditional') kind = mode;
      else if (!direct) continue;
    } else if (!direct) continue;
    else if (kind === 'checkGood') kind = 'good';
    else if (kind === 'checkWolf') kind = 'wolf';
    else if (!['suspect', 'trust', 'withdraw', 'abstain'].includes(kind)) continue;
    if (speech.lastWord && (voteFields.has(kind) || kind === 'abstain')) continue;
    if (kind === 'abstain' || (kind === 'denied' || kind === 'withdraw') &&
        (!target || current.get('intent')?.target === target)) current.delete('intent');
    if (kind === 'abstain' || !target && !roles.includes(kind) ||
        target === speech.seat && (kind === 'suspect' || kind === 'trust')) continue;
    const key = roles.includes(kind) ? 'role' : kind === 'vote' || kind === 'lean' ? 'intent' :
      kind === 'good' || kind === 'wolf' ? 'check' + target :
      kind === 'suspect' || kind === 'trust' ? 'stance' + target : kind + target;
    current.set(key, { kind, target: target ?? 0, ...(kind === 'reported' && { owner: actor }) });
  }
  return [...current.values()];
}

function metric() {
  return { tp: 0, fp: 0, fn: 0 };
}

function add(counts, prediction, truth) {
  for (const value of prediction) {
    if (truth.has(value)) counts.tp++;
    else counts.fp++;
  }
  for (const value of truth) if (!prediction.has(value)) counts.fn++;
}

function report({ tp, fp, fn }) {
  return { tp, fp, fn, precision: tp + fp ? tp / (tp + fp) : null, recall: tp + fn ? tp / (tp + fn) : null,
    f1: tp + fp + fn ? 2 * tp / (2 * tp + fp + fn) : null };
}

// 不以未标字段或缺少座位提及的情形补造负例。命中键是本段的目标席号或自称角色。
export function scoreSpeech(items, size, classify = ruleLabels) {
  valid(Array.isArray(items) && items.length && [8, 12].includes(size));
  valid(classify.boardSize === undefined || classify.boardSize === size);
  const metrics = Object.fromEntries([...fields, 'either', 'owner', 'micro'].map(k => [k, metric()]));
  const falseFirm = { conditional: 0, reported: 0, combined: 0, total: 0 };
  for (const item of items) {
    const { seat, text, lastWord = false, labels, owners, annotated } = item;
    valid(isSeatNumber(seat, size) && typeof text === 'string' && text.trim() && typeof lastWord === 'boolean');
    const known = new Set(annotated ?? fields.slice(0, 8));
    valid([...known].every(k => fields.includes(k)) && Object.keys(labels).every(k => known.has(k)));
    if (lastWord) for (const k of voteFields) known.delete(k);
    const actual = {}, guess = {};
    for (const k of fields) {
      const values = k === 'claim' ? (labels.claim ? [labels.claim] : []) : labels[k] ?? [];
      valid(Array.isArray(values) && values.every(v => k === 'claim' ? roles.includes(v) : isSeatNumber(v, size)));
      actual[k] = new Set(values);
      guess[k] = new Set();
    }
    guess.owner = new Set();
    if (owners !== undefined && !lastWord) {
      valid(Array.isArray(owners));
      known.add('owner');
      actual.owner = new Set(owners.map(pair => {
        valid(pair.length === 2 && pair.every(n => isSeatNumber(n, size)) && pair[0] !== seat);
        return pair.join('/');
      }));
    }
    // 只向分类器交付当时公开的三个字段，标签与局号始终在评分端。
    const speech = { seat, text, lastWord };
    const output = classify === ruleLabels ? classify(speech, size) : classify(speech);
    for (const { kind, target, owner, owners = [] } of output) {
      if (roles.includes(kind)) guess.claim.add(kind);
      else {
        valid(fields.includes(kind) && kind !== 'claim' && isSeatNumber(target, size));
        guess[kind].add(target);
        if (kind !== 'reported') continue;
        for (const pair of owners) guess.owner.add(pair.join('/'));
        if (owner != null) guess.owner.add([owner, target].join('/'));
      }
    }
    const mixed = (item.voteScope ?? (annotated ? 'commitment' : 'mixed')) === 'mixed';
    if (known.has('vote') && (mixed || known.has('lean'))) {
      known.add('either');
      for (const map of [actual, guess]) map.either = new Set([...map.vote, ...map.lean]);
      if (mixed) known.delete('vote');
    }
    for (const key of known) {
      add(metrics[key], guess[key], actual[key]);
      if (key !== 'owner' && key !== 'either') add(metrics.micro, guess[key], actual[key]);
    }
    if (known.has('vote')) for (const t of guess.vote) {
      if (actual.vote.has(t)) continue;
      falseFirm.total++;
      const condition = known.has('conditional') && actual.conditional.has(t);
      const report = known.has('reported') && actual.reported.has(t);
      if (condition) falseFirm.conditional++;
      if (report) falseFirm.reported++;
      if (condition || report) falseFirm.combined++;
    }
  }
  return { samples: items.length, falseFirm,
    metrics: Object.fromEntries(Object.entries(metrics).map(([k, counts]) => [k, report(counts)])) };
}
