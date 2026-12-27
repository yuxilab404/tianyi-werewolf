import { twelveSeats } from '../../core/board.mjs';
import { missingSpeech } from '../../core/visibility.mjs';
import { check } from './contract.mjs';

function seat(id) {
  check(twelveSeats.includes(+id) && String(+id) === id, 'PUBLIC_SEAT');
  return +id;
}

function seats(value) {
  if (value === '无人' || value === '无') return [];
  const list = value.split('、').map(item => seat(/^(\d+)号$/.exec(item)?.[1]));
  check(new Set(list).size === list.length, 'PUBLIC_SEAT');
  return list;
}

function setOnce(row, key, value) {
  check(!Object.hasOwn(row, key), 'PUBLIC_DUPLICATE');
  row[key] = value;
}

const system = { 超时: 'timeout', 熔断: 'circuit', 异常: 'error' };

function ballot(item, day, round, sheriff) {
  // 平票重投时平台会在系统未投的单项前再写一次日期。
  const fragment = round === 2 && !sheriff && item.endsWith('未投票') ?
    item.replace(new RegExp('^第' + day + '天平票PK '), '') : item;
  const m = fragment.match(/^(\d+)号(.+)$/);
  check(m, 'PUBLIC_BALLOT');
  const voter = seat(m[1]);
  const missed = /^(超时|熔断|异常)未投票$/.exec(m[2]);
  if (missed) return { type: 'missedVote', seat: voter, day, round, sheriff, outcome: system[missed[1]] };
  const vote = (sheriff ? /^(?:投票给(\d+)号|弃票)$/ : /^(?:->(\d+)号|(?:->)?弃票)$/).exec(m[2]);
  check(vote, 'PUBLIC_BALLOT');
  return { type: sheriff ? 'sheriffVote' : 'vote', seat: voter, day, round, target: vote[1] ? seat(vote[1]) : null };
}

function totals(value) {
  const table = new Map();
  for (const item of value ? value.split('、') : []) {
    const m = item.match(/^(\d+)号(\d+(?:\.5)?)票$/);
    check(m && !table.has(+m[1]) && +m[2] > 0, 'PUBLIC_TALLY');
    table.set(seat(m[1]), +m[2]);
  }
  return table;
}

function exileRow(row, body) {
  let m = body.match(/^(首次投票|平票PK投票)?票型(?:（谁投给谁）|（候选：([^）]+)）)?：(.+)$/);
  if (m) {
    const round = m[1] === '平票PK投票' ? 2 : 1;
    if (m[2]) setOnce(row, 'candidates', seats(m[2]));
    setOnce(row.votes, round, m[3].split('、').map(x => ballot(x, row.day, round, false)));
  } else if ((m = body.match(/^(平票PK)?得票：(.*)$/))) {
    setOnce(row.totals, m[1] ? 2 : 1, totals(m[2]));
  } else if ((m = body.match(/^首次投票平票：(.+)（进入PK）$/))) {
    setOnce(row, 'tie', seats(m[1]));
  } else throw new Error('PUBLIC_BALLOT');
}

function timeline(row, body) {
  let m;
  if ((m = body.match(/^公布死亡：(.+)$/))) setOnce(row, 'night', seats(m[1]));
  else if (body === '黎明：平安夜，无公开死亡') setOnce(row, 'night', []);
  else if ((m = body.match(/^(投票|平票PK)放逐：(\d+)号$/))) {
    setOnce(row, 'exile', seat(m[2]));
    if (m[1] === '平票PK') row.pkExile = true;
  } else if ((m = body.match(/^(\d+)号公开身份为猎人$/))) setOnce(row, 'hunter', seat(m[1]));
  else if ((m = body.match(/^(\d+)号白狼王翻牌自爆，带走(\d+)号$/))) {
    setOnce(row, 'explosion', { seat: seat(m[1]), target: seat(m[2]), election: row.day === 1 && !row.elected });
  } else if ((m = body.match(/^警徽：(?:警徽传给(\d+)号|警徽被撕毁)$/))) row.badges.push(m[1] ? seat(m[1]) : null);
  else if ((m = body.match(/^白天发言顺序：警长归票方向(LEFT|RIGHT)$/))) setOnce(row, 'direction', m[1]);
  else if (body === '全员弃票，无人出局' || body === '放逐投票平票，本局平安日') {
    setOnce(row, 'noExile', body.startsWith('全员') ? 'noVotes' : 'tie');
  } else {
    check(row.day === 1 && body.startsWith('警长竞选'), 'PUBLIC_TIMELINE');
    const event = body.slice('警长竞选'.length);
    if ((m = event.match(/^报名：上警(.+)$/))) setOnce(row, 'entrants', seats(m[1]));
    else if ((m = event.match(/^退水：(\d+)号退水$/))) row.withdrawn.push(seat(m[1]));
    else if ((m = event.match(/^(PK重投)? (.+)$/))) {
      const round = m[1] ? 2 : 1;
      (row.sheriffVotes[round] ??= []).push(ballot(m[2], 1, round, true));
    } else if ((m = event.match(/^(警下|PK)投票票型：(.*)$/))) {
      setOnce(row.sheriffTotals, m[1] === 'PK' ? 2 : 1, totals(m[2]));
    } else if ((m = event.match(/^结果：(?:(\d+)号当选警长|本局无警长(?:\(([A-Z_]+)\))?)$/))) {
      setOnce(row, 'elected', { seat: m[1] ? seat(m[1]) : null, reason: m[2] });
    } else throw new Error('PUBLIC_ELECTION');
  }
}

// 上游按引文保护换行。只在发言内容中还原，复原后的正文绝不再作为平台行解析。
function speech(row, section, line) {
  const m = line.match(/^- 第(\d+)天(警上)? (\d+)号(公开发言|遗言)原文：“(.*)”$/s);
  check(m && +m[1] === row.day && Boolean(m[2]) === (section === '警上') &&
    (m[4] === '遗言') === (section === '白天遗言'), 'SPEECH_GROUP');
  const text = m[5].replaceAll('\uE000', '\n');
  const actor = seat(m[3]);
  const missed = missingSpeech(text);
  row.speeches[section].push(missed
    ? { type: 'missedSpeech', day: row.day, seat: actor, outcome: system[missed] }
    : { type: 'speech', day: row.day, seat: actor, text });
}

export function groupPublicRows(text, knownDays = []) {
  const days = new Map();
  const summary = {};
  const get = day => {
    check(Number.isSafeInteger(day) && day > 0, 'PUBLIC_DAY');
    if (!days.has(day)) days.set(day, {
      day, votes: {}, totals: {}, sheriffVotes: {}, sheriffTotals: {}, withdrawn: [], badges: [],
      speeches: { 警上: [], 白天: [], 白天遗言: [] },
    });
    return days.get(day);
  };
  let section = '';
  let group;
  const seen = new Set();
  for (const line of text.split(/\r?\n/)) {
    if (!line || line === '- 暂无公开发言原文。') continue;
    if (line.startsWith('### ')) {
      section = line.slice(4);
      group = section.match(/^第(\d+)天(警上|白天遗言|白天)公开发言原文$/);
      if (!group) {
        check(['公开死亡与放逐时间线', '公开事件时间线', '公开票线'].includes(section) &&
          !seen.has(section) && !seen.has('speeches'), 'PUBLIC_SECTION');
        seen.add(section);
      } else seen.add('speeches');
      continue;
    }
    let m;
    if ((m = line.match(/^- 已公开身份的猎人：(\d+)号。$/))) setOnce(summary, 'hunter', seat(m[1]));
    else if ((m = line.match(/^- 已公布夜间死亡：(.+)。$/))) setOnce(summary, 'night', seats(m[1]));
    else if (group) speech(get(+group[1]), group[2], line);
    else if (section === '公开死亡与放逐时间线' &&
      (m = line.match(/^- (\d+)号猎人(开枪带走(\d+)号|选择不开枪|(超时|熔断|异常)未开枪)。?$/))) {
      setOnce(summary, 'result', { type: 'hunterResult', seat: seat(m[1]),
        target: m[3] ? seat(m[3]) : null, outcome: m[3] ? 'shot' : m[4] ? system[m[4]] : 'pass' });
    } else {
      m = line.match(/^- 第(\d+)天(.+?)。?$/);
      check(m && section, 'PUBLIC_RECORD');
      const row = get(+m[1]);
      if (section === '公开票线') exileRow(row, m[2]);
      else {
        const death = /^(?:公布死亡：|黎明：|(?:投票|平票PK)放逐：)/.test(m[2]);
        check(death === (section === '公开死亡与放逐时间线'), 'PUBLIC_SECTION');
        timeline(row, m[2]);
      }
    }
  }
  for (const day of knownDays) get(day);
  return { rows: [...days.values()].sort((a, b) => a.day - b.day), summary };
}
