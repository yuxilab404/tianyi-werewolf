import { pathToFileURL } from 'node:url';
import { eightSeats, standardEight } from '../core/board.mjs';
import { decide } from '../core/engine.mjs';
import { express } from '../core/speech.mjs';

// 只在离线对照中试排。题目和评分规则对候选不可见，所有句子都来自原计划。
function reserveReply({ fields, required }, limit, original) {
  if (/回应\d+号/.test(original)) return original;
  for (const [key, options] of Object.entries(fields)) {
    const reply = [options].flat().find(s => /^回应\d+号/.test(s));
    if (!reply) continue;
    const trial = { ...fields, [key]: reply };
    // 不能为了加一个称呼把原来的判断压成“过”。
    if (key !== '当前判断' && required.includes('当前判断')) {
      trial.当前判断 = fields.当前判断.filter(s => s !== '过');
    }
    try {
      return express({ fields: trial, required: [...new Set([...required, key])] }, limit);
    } catch (error) {
      if (error.message !== '发言上限不足') throw error;
      return original;
    }
  }
  return original;
}

// 全新合成的白天发言窗口。轮换整桌席号，题面、指代、查验和评分同步变化。
function scenarios(selfSeat) {
  const seat = delta => (selfSeat + delta - 1) % eightSeats.length + 1;
  const [asker, source, target, other] = [1, 2, 3, 4].map(seat);
  const say = (seat, text) => ({ type: 'speech', day: 1, round: 1, seat, text });
  const ask = text => say(asker, `${selfSeat}号，你${text}？`);
  const identity = ask('是什么身份');
  const vote = ask('准备投谁');
  const checks = ask('验了谁');
  const claim = say(source, `我是预言家。我验${target}号是狼。`);
  const wolf = [{ day: 1, seat: target, wolf: true }];
  const good = [{ day: 1, seat: target, wolf: false }];
  // 答案按题面预先指定，既允许完整句也接受明确的短句。
  const undecided = /还没定票|待定/;
  const hit = new RegExp(`${target}号查杀|验${target}号是狼`);
  const lean = new RegExp(`倾向投?${target}号`);
  const cases = [
    { name: '平民报身份', events: [identity], answer: /平民/ },
    { name: '女巫藏身份', role: 'WITCH', events: [identity], answer: /暂不公开具体身份/ },
    { name: '无验可报', events: [checks], answer: /没有可以公开的查验结果/ },
    { name: '同分未定', events: [vote], answer: undecided },
    { name: '他人报验', events: [claim, vote], answer: lean },
    { name: '查杀后问票', role: 'SEER', checks: wolf, events: [vote], answer: new RegExp(`投${target}(?!\\d)`) },
    { name: '查杀后问验', role: 'SEER', checks: wolf, events: [checks], answer: hit },
    { name: '金水后问票', role: 'SEER', checks: good, events: [vote], answer: undecided },
    { name: '历史无实投', events: [ask('已经投给谁了')], answer: /还没有可核对的本席投票记录/ },
    { name: '首位', events: [] },
    { name: '问别席', events: [say(asker, `${other}号，你是什么身份？`)] },
    { name: '转述', events: [say(asker, `有人问：“${vote.text}”`)] },
    { name: '同时受压', events: [say(source, `我怀疑${selfSeat}号。`), vote] },
  ];
  return cases.map(({ name, answer, role = 'VILLAGER', events, checks = [] }) => ({
    name, asker, answer, source, target,
    view: {
      selfSeat, role, events, day: 1, phase: 'day', round: 1, counts: standardEight, alive: eightSeats,
      privateInfo: { checks, teammates: [], victim: null, proposal: null,
        ...(role === 'WITCH' && { potions: [{ kind: 'save', day: 1, seat: other }] }) },
      options: [{ actionType: 'DAY_SPEAK', targets: [] }],
    },
  }));
}

export function probe(limit, selfSeat) {
  return scenarios(selfSeat).map(({ view, name, asker, answer, source, target }) => {
    const { action, audit: { plan } } = decide({ ...view, limits: { speech: limit } });
    const baseline = action.speech;
    const candidate = reserveReply(plan, limit, baseline);
    const score = text => ({
      answer: answer?.test(text),
      addressed: answer?.test(text) && text.includes(`回应${asker}号`),
      labeled: text.startsWith('【'),
      basis: Boolean(plan.fields.判断依据 && text.includes(plan.fields.判断依据)),
      identity: text.includes('平民'),
      datedCheck: text.includes('第1晚验'),
    });
    return { name, source, target, plan, baseline, candidate, before: score(baseline), after: score(candidate) };
  });
}

function totals(rows) {
  const count = predicate => rows.filter(predicate).length;
  const lost = metric => count(r => r.before[metric] && !r.after[metric]);
  const scores = side => ({
    answers: count(r => r[side].answer),
    addressed: count(r => r[side].addressed),
    labeled: count(r => r[side].labeled),
    basis: count(r => r[side].basis),
  });
  return {
    windows: rows.length,
    questions: count(r => r.before.answer !== undefined),
    withBasis: count(r => r.plan.fields.判断依据),
    before: scores('before'), after: scores('after'),
    changed: count(r => r.baseline !== r.candidate),
    lostBasis: lost('basis'), lostVillagerClaim: lost('identity'), lostCheckDay: lost('datedCheck'),
  };
}

// 把提问识别单列。只有找到问话人和正确主题才算识别，不能靠原计划碰巧答到。
// 题目中的“怀疑对象及依据”与“投票意向”是两个不同的主题。
export function recognition(selfSeat) {
  const seat = n => (selfSeat + n - 1) % eightSeats.length + 1;
  const say = (seat, text) => ({ type: 'speech', day: 1, round: 1, seat, text });
  const to = selfSeat + '号';
  const cases = [
    ['问身份', to + '，你是什么身份？', 'identity'],
    ['问票向', to + '，你准备投谁？', 'plan'],
    ['问查验', to + '，你验了谁？', 'checks'],
    ['问理由', to + '，你最怀疑谁，为什么？', 'suspicion'],
    ['句中指名', '我的意见说完了。' + to + '，你准备投谁？', 'plan'],
    ['祈使句', to + '请讲出你怀疑的对象和依据。', 'suspicion'],
    ['同时受压', to + '，你准备投谁？', 'plan', [say(seat(2), '我怀疑' + to + '。')]],
    ['他席', seat(2) + '号，你准备投谁？'],
    ['引用', '有人问“' + to + '，你准备投谁？”'],
    ['条件', '若' + to + '不回应，我再问他投谁。'],
  ];
  return cases.map(([name, text, expected, previous = []]) => {
    const view = {
      day: 1, round: 1, phase: 'day', selfSeat, role: 'VILLAGER', counts: standardEight, alive: eightSeats,
      privateInfo: { checks: [], teammates: [], victim: null, proposal: null },
      events: [...previous, say(seat(1), text)], limits: { speech: 210 },
      options: [{ actionType: 'DAY_SPEAK', targets: [] }],
    };
    const { plan } = decide(view).audit;
    const address = plan.response?.kind === 'address' ? plan.response : undefined;
    const detected = address && address.actor === seat(1) ? address.topic : undefined;
    return { name, expected, detected, correct: expected ? detected === expected : !address };
  });
}

// 测已有计划的排版耗时，候选含原版生成和一次可能的试排。交错执行，舍弃前五轮。
function measure(rows, limit) {
  const before = [], after = [];
  for (let pass = 0; pass < 25; pass++) {
    for (const { plan } of rows) {
      const start = performance.now();
      const text = express(plan, limit);
      const middle = performance.now();
      reserveReply(plan, limit, text);
      const end = performance.now();
      if (pass >= 5) {
        before.push(middle - start);
        after.push(end - start);
      }
    }
  }
  function stats(ms) {
    ms.sort((a, b) => a - b);
    const quantile = q => Number(ms[Math.ceil(q * ms.length) - 1].toFixed(6));
    return { p50: quantile(0.5), p95: quantile(0.95), max: quantile(1) };
  }
  return { n: before.length, baselineMs: stats(before), candidateMs: stats(after) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const questions = eightSeats.flatMap(recognition);
  const counts = rows => ({ correct: rows.filter(row => row.correct).length, total: rows.length });
  console.log(JSON.stringify({ directed: counts(questions.filter(q => q.expected)),
    controls: counts(questions.filter(q => !q.expected)),
    missed: [...new Set(questions.filter(q => !q.correct).map(q => q.name))] }));
  for (const limit of [12, 24, 38, 210]) {
    const rows = eightSeats.flatMap(seat => probe(limit, seat));
    console.log(JSON.stringify({ limit, ...totals(rows) }));
    if (process.argv.includes('--timing')) console.log(JSON.stringify({ limit, ...measure(rows, limit) }));
    if (process.argv.includes('--examples')) {
      for (const { name, baseline, candidate } of rows.slice(0, rows.length / eightSeats.length)) {
        console.log(JSON.stringify({ name, baseline, candidate }));
      }
    }
  }
}
