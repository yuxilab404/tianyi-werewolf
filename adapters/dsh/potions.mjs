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
