import { check } from './contract.mjs';

const hiddenTarget = '- 今晚有玩家被狼人击杀。你目前不知道被袭击者是谁，也无法判断是否为你本人。';
const compactTarget = '- 今晚有玩家被狼人袭击，但你当前不知道具体座位。';

export function witchNightHeading(row) {
  const match = /^(?:\*\*第(\d+)夜\*\*|#### 第(\d+)夜)$/.exec(row);
  return match ? Number(match[1] ?? match[2]) : null;
}

const datedHistory = /^- 第([1-9]\d*)夜[^“”]*$/;

// 当夜通知必须有小标题。历史行可以自带夜次，各段的先后顺序不影响归属。
function eightReport(rows, day) {
  const seen = new Set();
  let pending = null;
  for (const row of rows) {
    const heading = witchNightHeading(row);
    if (heading !== null) {
      check(heading > 0 && heading <= day && !seen.has(heading), 'VICTIM');
      seen.add(heading);
      pending = heading;
    } else if (row === hiddenTarget) {
      if (pending === null) return false;
      check(pending === day, 'VICTIM');
      pending = null;
    } else {
      const night = +datedHistory.exec(row)[1];
      check(night < day && (pending === null ? !seen.has(night) : pending === night), 'VICTIM');
      seen.add(night);
      pending = null;
    }
  }
  return true;
}

export function readAttackReport(text, day, primary, info, twelve) {
  const rows = text.split('\n').filter(Boolean);
  const history = rows[3]?.startsWith('- 用药规则：') ? 4 : 3;
  const grouped = !twelve && rows[0] === '### 女巫药品状态（当前）' && rows[history] === '### 女巫夜间私有记录';
  const start = grouped ? history + 1 : twelve && rows[0]?.startsWith('- 你此前的记录：') ? 1 : 0;
  // 先划定可信的私有记录。后续分节即使逐字引用系统行，也不能否定本段的已知刀口。
  const end = rows.findIndex((row, index) => index >= start && row.startsWith('### '));
  const body = rows.slice(start, end < 0 ? undefined : end);
  const compact = twelve && body.at(-1)?.startsWith('- 你当前的药瓶状态：');
  if (compact) body.pop();
  const report = row => row === hiddenTarget || twelve && row === compactTarget;
  const reports = body.filter(report);
  const target = row => row.startsWith('- 狼刀目标是');
  if (!reports.length || !body.every(row => report(row) || target(row) ||
    grouped && (witchNightHeading(row) !== null || datedHistory.test(row)))) return;
  check(reports.length === 1 && info.victim === null && !body.some(target), 'VICTIM');
  if (grouped ? !eightReport(body, day) : !compact) return;
  check(day > 1 && primary.endsWith('_POISON') && info.spentPotions?.includes('WITCH_SAVE') &&
    !info.spentPotions.includes('WITCH_POISON'), 'POTION_CONFLICT');
  info.attackReported = true;
}

// 只认平台私有章节里已执行的动作。药品状态、刀口和本席台词都不能替代回执。
export function readPotions(hidden, day, self) {
  const records = [];
  let inHistory = false;
  for (const line of hidden.split('\n')) {
    if (line.startsWith('### ')) inHistory = line === '### 女巫夜间私有记录';
    if (!inHistory) continue;
    const entry = line.match(/^- 第([1-9]\d*)夜(.*)$/);
    if (!entry || +entry[1] > day) continue;
    const night = +entry[1];
    const body = entry[2];
    const save = body.match(/^你当夜合法知道狼刀目标是([1-8])号。你使用解药救了\1号。(?:毒药步骤不可行动。)?$/);
    const poison = body.match(/(?:^|。)你使用毒药毒了([1-8])号。$/);
    if (save && (night === 1 || +save[1] !== self)) records.push({ day: night, seat: +save[1], kind: 'save' });
    if (poison && +poison[1] !== self) records.push({ day: night, seat: +poison[1], kind: 'poison' });
  }
  // 两瓶药各限一次且不能同夜使用。记录冲突时不对外报告用药。
  if (new Set(records.map(r => r.kind)).size !== records.length ||
      new Set(records.map(r => r.day)).size !== records.length) return [];
  return records;
}
