import { isExile } from './ballot-scope.mjs';
import { boardSize } from './board.mjs';
import { citationClauses } from './language.mjs';

// 这层只撤销公开引用资格。估值、预测和原始语义审计都继续使用原表。
// 无法判清收回的是哪一次表态时，同一发言人重新明确表态前不据此亮身份或指控。
const revision = /撤回|收回|作废|取消|更正|改口|说错|口误|反话|玩笑|才怪|排除/u;
export const revises = text => revision.test(text.replace(/\s/gu, ''));

const ownVote = s => (s.kind === 'vote' || s.kind === 'abstain') && isExile(s) && s.actor === s.speaker;
const windowKey = ({ actor, seat, day, round }) => [actor ?? seat, day, round ?? 1].join('/');

// 只处理没有被证据层归类的收回。用原解析器提供的语境区分本人、转述、
// 询问、条件和竞选。否定词须修饰撤回本身，不能用前半句的否定替代。
function cancelsVote({ body, kind, personal, ballot }) {
  if (!personal || ballot || kind !== 'unknown') return false;
  const action = revision.exec(body);
  if (!action) return false;
  const subject = body.slice(0, action.index);
  if (/(?:不(?:会|是|再|要|能|想)?|没(?:有)?|并非|无需)(?:说|要|想|我)*$/u.test(subject) || /吗$/u.test(body)) return false;
  if (/^(?:请|让|建议|希望|麻烦|你|他|她|别人|有人)|^\d+号(?:你|他|她|的|刚才|自己|$)/u.test(subject)) return false;
  if (/昨天|昨日|上(?:一)?轮|第.+天/u.test(body)) return false;
  if (!/票|投/u.test(body) && /身份|起跳|报验|查验|怀疑|质疑|提问|问题|指控|评价/u.test(body)) return false;
  return true;
}

function voteCitations(table, withdrawals) {
  const { statements, ballots, announced, tentative } = table;
  const voteRevisions = {};
  const visible = statements.filter(s => {
    if (!ownVote(s)) return true;
    const cutoff = withdrawals.get(windowKey(s));
    if (!cutoff || s.eventIndex > cutoff.index) return true;
    const active = s.eventIndex === cutoff.index && cutoff.after.some(a =>
      a.kind === s.kind && a.target === s.target && a.mode === s.mode && a.tentative === !!s.tentative);
    if (!active && s.mode !== 'reported') voteRevisions[s.actor] = cutoff.index;
    return active;
  });
  // 先定位原表的来源，再检查它是否可引。不能在撤回后回退到更早的同目标表态。
  const directions = (map, lean) => Object.fromEntries(Object.entries(map).filter(([seat, target]) => {
    const source = statements.findLast(s => ownVote(s) && s.actor === Number(seat) && s.target === target &&
      (lean ? s.tentative : s.mode === 'direct'));
    if (!visible.includes(source)) return false;
    delete voteRevisions[seat];
    return true;
  }));
  const promises = new Map(visible.filter(s => ownVote(s) && s.mode === 'direct').map(s => [s.eventIndex, s]));
  const cast = ballots.map(b => {
    if (b.promised == null) return b;
    const source = promises.get(b.promiseEventIndex);
    if (source && windowKey(source) === windowKey(b) && source.target === b.promised &&
        source.eventIndex < b.eventIndex) return b;
    const { promiseEventIndex, ...actual } = b;
    return { ...actual, promised: null };
  });
  return { ...table, statements: visible, ballots: cast,
    announced: directions(announced, false), tentative: directions(tentative, true), voteRevisions };
}

export function citationTable(table, counts) {
  const revisions = new Map();
  const withdrawals = new Map();
  const cast = new Set();
  const conflicts = new Set();
  const checkEvents = new Set((table.signals ?? []).filter(s =>
    s.kind === 'checkGood' || s.kind === 'checkWolf').map(s => s.eventIndex));
  for (const [i, event] of table.events.entries()) {
    // 实投封存当时的承诺，之后的改口不能改写历史。
    if (event.type === 'vote') cast.add(windowKey(event));
    if (event.type !== 'speech') continue;
    const index = table.eventIndices?.[i] ?? i;
    const revised = revises(event.text);
    if (!revised && !checkEvents.has(index)) continue;
    const clauses = citationClauses(event, boardSize(counts));
    // 同一条发言给同一人报出相反的结果，不能只取最后一条触发身份和技能披露。
    if (checkEvents.has(index)) {
      const checks = new Map();
      for (const { kind, target, mode, actor } of clauses) {
        if (mode !== 'direct' || actor !== event.seat || !['checkGood', 'checkWolf'].includes(kind)) continue;
        if (checks.has(target) && checks.get(target) !== kind) conflicts.add(index + '/' + target);
        checks.set(target, kind);
      }
    }
    if (!revised) continue;
    revisions.set(event.seat, index);
    if (event.sheriff || event.lastWord || cast.has(windowKey(event)) || !table.statements) continue;
    const last = clauses.findLastIndex(cancelsVote);
    if (last >= 0) withdrawals.set(windowKey(event), { index, after: clauses.slice(last + 1).filter(isExile) });
  }
  if (!revisions.size && !conflicts.size) return table;
  const current = (actor, index) => !revisions.has(actor) || index > revisions.get(actor);
  const claims = { ...table.claims };
  for (const [actor, cutoff] of revisions) {
    if (!table.statements?.some(s => s.actor === actor && s.actor === s.speaker &&
        s.kind === 'claim' && s.role === claims[actor] && s.mode === 'direct' && s.eventIndex > cutoff)) {
      delete claims[actor];
    }
  }
  const votes = withdrawals.size ? voteCitations(table, withdrawals) : table;
  const signals = (table.signals ?? []).filter(s => {
    if (s.kind === 'vote') return votes.announced?.[s.actor] === s.target;
    if ((s.kind === 'checkWolf' || s.kind === 'checkGood') && conflicts.has(s.eventIndex + '/' + s.target)) return false;
    return current(s.actor, s.eventIndex);
  });
  return { ...votes, signals, claims };
}
