import { interpret } from '../core/language.mjs';
import { interpretEstimates } from '../core/understanding.mjs';
import { isSeatNumber } from '../core/board.mjs';
import { claimRoles, targets, voteFields } from '../core/speech-fields.mjs';

const fields = ['claim', ...targets];

function valid(ok) {
  if (!ok) throw new Error('INVALID_SPEECH_EVALUATION');
}

// 把基线的单段判断投影到与模型相同的评分字段。原话中的转述与当前本人表态分别计分。
export function ruleLabels(speech, size) {
  return projectRules(speech, interpret([{ ...speech, type: 'speech', day: 1, round: 1 }], size));
}

function projectRules(speech, { statements, claims }) {
  const current = new Map();
  for (const s of statements) {
    let { target, kind, mode, actor } = s;
    const direct = mode === 'direct' && actor === speech.seat;
    if (s.ballot || kind === 'claim' || s.scope === 'claim' || s.scope === 'sheriff') continue;
    if (kind === 'vote' || kind === 'pastVote') {
      if (mode === 'reported' && actor && actor !== speech.seat && !s.negated && !s.conditional) kind = 'reported';
      else if (kind === 'pastVote' || actor !== speech.seat) continue;
      else if (s.tentative) kind = 'lean';
      else if (mode === 'denied' || mode === 'conditional') kind = mode;
      else if (!direct) continue;
    } else if (!direct) continue;
    else if (kind === 'checkGood') kind = 'good';
    else if (kind === 'checkWolf') kind = 'wolf';
    else if (!['suspect', 'trust', 'withdraw', 'abstain'].includes(kind)) continue;
    if (speech.lastWord && (voteFields.includes(kind) || kind === 'abstain')) continue;
    if (kind === 'abstain' || (kind === 'denied' || kind === 'withdraw') &&
        (!target || current.get('intent')?.target === target)) current.delete('intent');
    if (kind === 'abstain' || !target ||
        target === speech.seat && (kind === 'suspect' || kind === 'trust')) continue;
    const key = kind === 'vote' || kind === 'lean' ? 'intent' :
      kind === 'good' || kind === 'wolf' ? 'check' + target :
      kind === 'suspect' || kind === 'trust' ? 'stance' + target : kind + target + '-' + actor;
    current.set(key, { kind, target: target ?? 0, ...(kind === 'reported' && { owner: actor }) });
  }
  if (claims[speech.seat]) current.set('role', { kind: claims[speech.seat], target: 0 });
  return [...current.values()];
}

// 与运行端共用冲突、降级和规则补充。未决候选只保留在审计中，不计分。
function modelLabels(speech, size, classify) {
  const events = [{ ...speech, type: 'speech', day: 1, round: 1 }];
  const { statements, claims, voteSource } = interpretEstimates(events, classify, size);
  const labels = claims[speech.seat] ? [{ kind: claims[speech.seat], target: 0 }] : [];
  if (voteSource === 'rules') {
    const explicit = statements.filter(s => !s.estimate);
    labels.push(...projectRules(speech, { statements: explicit, claims }).filter(label => voteFields.includes(label.kind)));
  }
  for (const { kind, target, estimate, scope } of statements) {
    if (kind === 'claim' || estimate?.conflict || estimate?.withheld) continue;
    if (estimate) labels.push({ kind: estimate.label, target, owners: (estimate.owners ?? []).map(s => [s, target]) });
    else if (voteSource !== 'rules' && kind === 'withdraw' && scope === 'vote' && target) labels.push({ kind, target });
  }
  return labels;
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
  const roles = claimRoles(size);
  const metrics = Object.fromEntries([...fields, 'either', 'owner', 'micro'].map(k => [k, metric()]));
  const falseFirm = { conditional: 0, reported: 0, combined: 0, total: 0 };
  for (const item of items) {
    const { seat, text, lastWord = false, labels, owners, annotated } = item;
    valid(isSeatNumber(seat, size) && typeof text === 'string' && text.trim() && typeof lastWord === 'boolean');
    valid(annotated === undefined || Array.isArray(annotated) && new Set(annotated).size === annotated.length);
    valid(labels && typeof labels === 'object' && !Array.isArray(labels));
    valid(item.includesWolf === undefined || typeof item.includesWolf === 'boolean');
    valid(item.includesGuard === undefined || typeof item.includesGuard === 'boolean');
    valid(!item.includesGuard || roles.includes('GUARD'));
    valid(labels.claim !== 'GUARD' || item.includesGuard);
    valid(!Object.hasOwn(labels, 'claim') || roles.includes(labels.claim));
    valid(labels.claim !== 'WOLF' || item.includesWolf);
    const scope = item.voteScope !== undefined ? item.voteScope : (annotated ? 'commitment' : 'mixed');
    valid(['commitment', 'mixed'].includes(scope));
    valid((labels.lean?.length ?? 0) + (scope === 'commitment' ? labels.vote?.length ?? 0 : 0) <= 1);
    const known = new Set(annotated ?? fields.slice(0, 8));
    valid([...known].every(k => fields.includes(k)) && Object.keys(labels).every(k => known.has(k)));
    if (lastWord) for (const k of voteFields) known.delete(k);
    const actual = {}, guess = {};
    for (const k of fields) {
      const values = k === 'claim' ? (labels.claim ? [labels.claim] : []) : Object.hasOwn(labels, k) ? labels[k] : [];
      valid(Array.isArray(values) && new Set(values).size === values.length && values.every(v => k === 'claim' ? roles.includes(v) : isSeatNumber(v, size)));
      actual[k] = new Set(values);
      guess[k] = new Set();
    }
    guess.owner = new Set();
    const unknownSources = new Set(known.has('reported') ? actual.reported : []);
    if (owners !== undefined) {
      valid(Array.isArray(owners));
      if (!lastWord) known.add('owner');
      actual.owner = new Set(owners.map(pair => {
        valid(Array.isArray(pair) && pair.length === 2 && pair.every(n => isSeatNumber(n, size)) && pair[0] !== seat);
        valid(!known.has('reported') || actual.reported.has(pair[1]));
        unknownSources.delete(pair[1]);
        return pair.join('/');
      }));
      valid(actual.owner.size === owners.length);
    }
    // 警选标志只用于解析票种，interpretEstimates 仍只给分类器公开的三个字段。
    valid(item.sheriff === undefined || typeof item.sheriff === 'boolean');
    const speech = { seat, text, lastWord, ...(size === 12 && item.sheriff && { sheriff: true }) };
    const selected = classify === ruleLabels ? classify(speech, size) : modelLabels(speech, size, classify);
    for (const { kind, target, owner, owners = [] } of selected) {
      if (roles.includes(kind)) {
        if ((kind !== 'WOLF' || item.includesWolf) && (kind !== 'GUARD' || item.includesGuard)) guess.claim.add(kind);
      }
      else {
        valid(fields.includes(kind) && kind !== 'claim' && isSeatNumber(target, size));
        guess[kind].add(target);
        if (kind !== 'reported' || unknownSources.has(target)) continue;
        for (const pair of owners) guess.owner.add(pair.join('/'));
        if (owner != null) guess.owner.add([owner, target].join('/'));
      }
    }
    for (const [a, b] of [['suspect', 'trust'], ['good', 'wolf']]) {
      for (const target of actual[a]) {
        if (!actual[b].has(target)) continue;
        for (const key of [a, b]) {
          actual[key].delete(target);
          guess[key].delete(target);
        }
      }
    }
    const mixed = scope === 'mixed';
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
