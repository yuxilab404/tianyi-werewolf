// 原始战报和连接器都可能有无发言占位。只认整段标记，玩家对标记的引述保留原文。
const placeholder = /^[（(]?\s*Agent\s*(?:(超时|异常)未发言|连续未响应，已熔断)\s*[)）]?。?$/u;

export function missingSpeech(text) {
  if (typeof text !== 'string') return;
  const value = text.trim();
  const system = /^系统(超时|熔断|异常)未发言。?$/u.exec(value);
  if (system) return system[1];
  const agent = placeholder.exec(value);
  if (agent) return agent[1] ?? '熔断';
}

export function speechPlaceholder(text) {
  return Boolean(missingSpeech(text));
}

// 只有空白、不可见字符或解码替代符时，缺少正文，不能视为系统确认的缺席。
export function readableSpeech(text) {
  return typeof text === 'string' && /[^\s\p{Cc}\p{Cf}\p{Co}\p{Mn}\ufffd]/u.test(text);
}

export function isPublic(event) {
  if (event.private || event.isPrivate || event.hidden === true || event.public === false ||
      event.visibility !== undefined && event.visibility !== 'public' ||
      event.channel !== undefined && event.channel !== 'public') return false;
  return true;
}

const badge = view => view.day === null && view.options?.some(o => o.actionType === 'SHERIFF_BADGE');

// 线上决策、世界枚举和离线计分使用相同的本席时间边界。
export function inWindow(view, event) {
  const { day, phase, round, options, events, selfSeat } = view;
  if (!isPublic(event) || !Number.isSafeInteger(event.day) || event.day < 1) return false;
  // 夜间只有已公布的遗言属于公开发言，回看以前各夜也一样。
  if (event.phase === 'night' && !event.lastWord &&
      (event.type === 'speech' || event.type === 'missedSpeech')) return false;
  // 警徽处置没有回合日期，只使用随本次任务提供的出局前后记录。
  if (badge(view)) {
    const death = events?.find(e => isPublic(e) && e.seat === selfSeat && e.type === 'death');
    return !!death && event.day <= death.day && !(event.type === 'sheriffBadge' && event.seat === selfSeat);
  }
  if (event.day !== day) return !(event.day > day);
  const action = options?.[0]?.actionType;
  if (phase === 'night' && /^(WOLF|WITCH|SEER|GUARD)_/.test(action)) return false;
  const king = options?.some(o => o.actionType.startsWith('WOLF_KING_'));
  if (event.lastWord && event.type === 'speech' && (king || options?.some(o => o.actionType.startsWith('DAY_'))) &&
      (event.phase === 'day' || view.alive?.includes(event.seat))) return false;
  // 警上 PK 与放逐 PK 的轮次独立，但明示投后不能被警选标记覆盖。
  const beforeVote = king || (round === 1 || round === 2) && options?.some(o =>
    ['DAY_SPEAK', 'DAY_VOTE', 'DAY_VOTE_ABSTAIN'].includes(o.actionType));
  if (beforeVote && event.afterVote) return false;
  const campaign = event.sheriff || /^sheriff(Join|Vote|Withdraw|Result)$/.test(event.type);
  // 竞选先于首夜死讯。警上复投和放逐复投使用两套独立轮次。
  if (options?.some(o => /^SHERIFF_(JOIN|DECLINE|SPEAK|VOTE)$/.test(o.actionType)) ||
      view.windowKey?.startsWith('sheriff-')) {
    if (!campaign || ['SHERIFF_JOIN', 'SHERIFF_DECLINE'].includes(action) || event.type === 'sheriffResult') return false;
    if (event.type === 'sheriffVote' || event.type === 'missedVote') return view.sheriffPk && event.round === 1;
    return !event.round || event.round <= round;
  }
  if (campaign) return true;
  if (round != null && event.round > round) return false;
  // 当天首投前的猎人信息只能来自晨间。枪杀日期由猎人自身的死亡时点确定。
  const dawn = seat => events?.some(d => isPublic(d) && d.type === 'death' && d.day === day &&
    d.cause === 'night' && d.seat === seat && !d.afterVote && !(d.round > 1));
  const choosing = action?.startsWith('HUNTER_');
  if (choosing && (event.type === 'hunterResult' || event.cause === 'shot')) return false;
  // 当日放逐或自爆触发的枪，至多可见之前晨间出局者的遗言和传徽。
  // 合成裁判的遗言不一定带 phase，按当日公开夜死记录核对。
  if (choosing && (event.type === 'sheriffBadge' || event.lastWord)) {
    return !dawn(selfSeat) && event.phase !== 'day' && dawn(event.seat);
  }
  const beforeSpeeches = choosing && dawn(selfSeat) || phase === 'night' && action === 'LAST_WORD';
  if (beforeSpeeches && event.type === 'speech' && (choosing || !event.lastWord || event.phase === 'day')) return false;
  // 警上已在上方处理。PK 已知首投和此前的自辩，普通复投还可有平台已展示
  // 的逐席投票进度。白狼王询问在投票前，只能看到首投。
  if (beforeVote) {
    if (event.type === 'vote' || event.type === 'missedVote') {
      return round === 2 && (event.round === 1 || !king && event.round === 2);
    }
    if (event.type === 'exileRunoff') return round === 2;
    if (event.type === 'noExile' || event.cause === 'selfDestruct' || event.cause === 'explode') return false;
    // 保留独立明示的身份。自爆会中止当日放逐，不能提前使用这条死亡链里的翻牌。
    if (event.type === 'reveal' && event.role === 'WHITE_WOLF_KING' && (king ||
        events?.some(e => isPublic(e) && e.type === 'death' && e.day === day &&
          e.seat === event.seat && e.cause === 'selfDestruct'))) return false;
  } else if (!beforeSpeeches) return true;
  if (event.afterVote || event.type === 'vote' || event.type === 'missedVote' || event.cause === 'exile') return false;
  if (event.type === 'hunterResult' || event.type === 'reveal' && event.role === 'HUNTER') {
    return Boolean(dawn(event.seat));
  }
  if (event.type === 'death' && event.cause === 'shot') {
    return Boolean(events?.some(e => isPublic(e) && e.day === day && !e.afterVote && !(e.round > 1) &&
      (e.type === 'reveal' && e.role === 'HUNTER' || e.type === 'hunterResult') && dawn(e.seat)));
  }
  return true;
}

// 传徽任务不带日期。仅用本席已公开的死讯确定上限，不能取回放记录的最后一天。
export function historyDay(view) {
  if (!badge(view)) return view.day;
  return view.events?.find(e => isPublic(e) && e.seat === view.selfSeat && e.type === 'death')?.day;
}

export function maySeeSkill(view, record, role) {
  if (view.role !== role || !Number.isSafeInteger(record.day) || record.day < 1) return false;
  const day = historyDay(view);
  return record.day < day || record.day === day && !view.options?.some(o => o.actionType.startsWith(role + '_'));
}

export function maySeeCheck(view, check) {
  return maySeeSkill(view, check, 'SEER');
}
