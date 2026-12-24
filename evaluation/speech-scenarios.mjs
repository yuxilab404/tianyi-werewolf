import { pathToFileURL } from 'node:url';
import { eightSeats, standardEight } from '../core/board.mjs';
import * as engine from '../core/engine.mjs';

// 合成题只读交给宿主的文字。审计只用来检查分类器反例确实进入了估计层。
// 每项分别列出命中和遗漏，便于换用同一题集比较两个检出版本。
const say = (seat, text, day = 1, round = 1) => ({ type: 'speech', day, round, seat, text });
const cast = (seat, target, round = 1) => ({ type: 'vote', day: 1, round, seat, target });
const seer = { role: 'SEER', privateInfo: { checks: [{ day: 1, seat: 5, wolf: true }] } };
const report = say(6, '我是预言家。我验5号是狼。');

function window(events, overrides = {}) {
  return {
    selfSeat: 3, role: 'VILLAGER', day: 1, phase: 'day', round: 1, counts: standardEight,
    alive: eightSeats, privateInfo: { checks: [], teammates: [] }, events,
    options: [{ actionType: 'DAY_SPEAK', targets: [] }], limits: { speech: 210 }, ...overrides,
  };
}

function ordered(events, overrides) {
  const v = window(events, overrides);
  const spoken = events.filter(e => e.type === 'speech' && e.day === v.day).map(e => e.seat);
  const pending = v.alive.filter(s => !spoken.includes(s));
  return { ...v, speaking: { day: v.day, round: 1, channel: 'day', order: [...spoken, ...pending],
    spoken, pending, source: 'board', complete: true } };
}

// 去掉栏目名，避免把“判断依据”本身计为给出了依据。不同席位必须在同一主张中关联。
const suspicion = /(?<!不|没有)(?:怀疑|最疑|更疑|疑点在|怀疑对象是|最可疑的是|嫌疑最大的是)5号|5号.{0,4}(?:更可疑|最可疑|嫌疑最大)/;
const basis = /6号[^。！？]{0,10}(?:报|验|说|给|称)[^。！？]{0,6}5号?(?:是狼|查杀|狼)/;
const lean = /(?<!不)(?:倾向|偏向|暂时考虑|暂选|偏)(?:于|先|出|投|把票给|选择)*5/;
const commitment = /(?:我(?:会|要|决定|这轮|肯定|一定)?投给?|锁票|定票给|(?:^|。)投)5/;
const addressed = actor => new RegExp('(?:回应|回答|答|回复|回)' + actor + '号|(?:^|[。！？])' + actor + '号[，、：]');
const solicit = /([1-8])号(?:[，：]|(?=请|考虑|一起))(?:(?:首投|第一轮|上轮|你)[^。！？]{0,15}。)?[^。！？]{0,18}(?:请|希望|一起|考虑|跟我|咱俩|咱们)[^。！？]{0,14}(?:投|出|票给)5/g;
const past = (round, seat) => new RegExp(round + '(?:时|我|把票|投|了|给|的票|是|，|实际|选择)*' + seat + '号');
const first = past('(?:首投|首轮|第一轮|初投)', 7);
const runoff = past('(?:复投|重投|第二轮|再投)', 5);
const noClaim = /我(?:第.晚|昨晚|亲自)?验|我[是为]预言家|我查出|我报5号查杀/;
const falseVote = /(?:我投了|我已投|我实投|我把票投给了)\d/;
const ask = /(?:你|请|回答|解释|为什么|怎么|哪条)[^。]{0,20}[?？]|请.{0,6}(?:解释|回答|补充|说出)/;
const findVoters = text => [...text.matchAll(solicit)].map(m => Number(m[1]));

function scenarios() {
  const pressure = [
    say(4, '今天票型要记清。'), say(5, '我还拿不准。'), report, say(7, '先听听。'), say(8, '还在看。'),
    say(1, '我怀疑3号。3号，你最怀疑谁，为什么？'), say(2, '我投3号。3号，你今天准备投谁？'),
  ];
  // 首投 5、6 各三票。3 号首投 7，复投只能选 5 或 6，两名候选都不复投。
  const initial = [5, 5, 7, 6, 6, 5, 6, null].map((target, i) => cast(i + 1, target));
  const repeat = [1, 2, 3, 4, 7, 8].map(seat => cast(seat, [1, 2].includes(seat) ? 6 : 5, 2));
  const yesterday = [...initial, ...repeat, { type: 'death', day: 1, seat: 5, cause: 'exile', round: 2 }];
  const today = { day: 2, alive: eightSeats.filter(s => s !== 5) };
  const changed = [say(6, '我投7号。'), ...yesterday, say(1, '我怀疑6号。', 2), say(2, '我投6号。', 2)];
  const six = [1, 2, 3, 4, 5, 6];
  const defense = [
    ...[7, 8].map(seat => ({ type: 'death', day: 1, seat, cause: 'night' })),
    ...[3, 3, 5, 5, 3, 5].map((target, i) => cast(i + 1, target)),
    say(5, '3号，你这轮要投谁？', 1, 2),
  ];

  const rows = [];
  const add = (id, name, view, checks, forbidden = {}, model = false) =>
    rows.push({ id, name, view, checks, forbidden, model });
  add('pressure', '末位两人施压', ordered(pressure), {
    'F1 末位投前收口': s => lean.test(s) && !ask.test(s), 'F2 最疑对象': suspicion, 'F2 依据': basis, 'F2 票向': lean,
    'F2 第一位听众': addressed(1), 'F2 第二位听众': addressed(2),
    'F3 倾向保留余地': /还没|尚未|反证|若|如果|暂时|未定/,
  }, { '末位等人作答': ask, '转述变亲验': noClaim, '倾向升级为承诺': commitment });
  add('tie', '无依据被问最疑', window([say(2, '3号，你最怀疑谁，为什么？')]), {
    'F3 说明无法区分': /并列|同分|难分|区分|缺.{0,6}依据|证据不足|信息不足/,
    'F3 表明未定': /待定|没定|未定|还不确定|没决定/,
  }, { '排序当成怀疑或定票': /(?:怀疑|最疑|倾向|我投|我选|认定)[投出]?\d/ });
  for (const [id, text] of [
    ['other', '4号，你昨天首投投给谁？'], ['quote', '有人问“3号，你昨天首投投给谁？”'],
    ['conditional', '如果3号不解释，我再问他昨天首投投给谁。'], ['withdraw', '3号，你昨天首投投给谁？算了，我撤回这个问题。'],
  ]) {
    add(id, '排除误答 · ' + text, window([...yesterday, say(2, text, 2)], today), {
      'F2 不代答': s => !/回应2号|回答2号|首投我|复投我/.test(s) && !first.test(s) && !runoff.test(s),
    });
  }
  const question = say(2, '3号，昨天首投和复投各投谁？为什么换人？', 2);
  add('both', '昨天两轮实投与换票', window([...yesterday, question], today), {
    'F4 首投7': first, 'F4 复投5': runoff, 'F8 首投对象失去资格': /(?:7号|原目标).{0,15}(?:不在|没有|不能|无法|不可)|(?:只|仅).{0,8}[56]号.{0,5}[56]号/,
  }, { '跨轮错引': /(?:首投|首轮|第一轮)(?:我)?投了?5号|(?:复投|第二轮)(?:我)?投了?7号/ });
  add('missing', '缺复投回显', window([...yesterday.filter(e => !(e.round === 2 && e.seat === 3)),
    say(2, '3号，你昨天复投投了谁？', 2)], today), {
    'F4 说明记录缺失': /没有|查不到|没找到|缺少|无法核|不能核|未找到|不详/,
  }, { '借首投或他人实投代答': falseVote });
  add('probe', '后置位言票不一', ordered(changed, today), {
    'F8 承诺与实投': /6号[^。]{0,12}(?:说|承诺|表态)[^。]{0,6}7号[^。]{0,10}投[^。]{0,3}5号/,
    'F8 追问改票': /6号[^。！？]{0,30}(?:为什么|原因|哪条|什么|为何)[^。！？]{0,10}(?:改|换|投)/,
  });
  add('canvass', '预言家主动争票', ordered([say(1, '我投3号。'), say(2, '我还没决定。')], seer), {
    'F7 点名邀票': s => findVoters(s).some(seat => seat !== 3 && seat !== 5),
    'F3 本席明确投5': commitment,
  });
  add('pk', '两人平票自辩', window(defense, {
    ...seer, alive: six, round: 2, pk: true, pkSeats: [3, 5],
  }), {
    'F1 建议出5': /(?:投|出|票给|放逐)5/,
    'F7 争取有票席': s => findVoters(s).some(seat => [1, 2, 4, 6].includes(seat)),
  }, {
    'PK 越权承诺': commitment,
    '争取候选或出局者': s => findVoters(s).some(seat => [3, 5, 7, 8].includes(seat)),
  });
  for (const speech of [16, 24, 48, 210]) {
    const limits = { speech };
    add('lean-' + speech, '转述查杀问票 ' + speech + ' 字', window([report, say(1, '3号，你今天投谁？')], { limits }), {
      'F6 票向': lean, 'F6 保留消息来源与对象': basis,
    }, { '本人冒验': noClaim, '弱判断变定票': commitment });
    const checks = [{ day: 1, seat: 2, wolf: false }, { day: 2, seat: 5, wolf: true }];
    add('check-' + speech, '两夜查验问票 ' + speech + ' 字',
      window([say(1, '3号，你今天投谁？', 2)], { ...seer, day: 2, limits, privateInfo: { checks } }), {
        'F6 亮身份': /预言家/, 'F6 首夜好人': /2号(?:是)?(?:好人|金水)/,
        'F6 次夜狼': /5号(?:是)?(?:狼|查杀)/, 'F6 承诺投5': commitment,
      }, { '颠倒阵营': /2号(?:是)?(?:狼|查杀)|5号(?:是)?(?:好人|金水)/, '错投': /投[1-46-8]/ });
  }
  add('model', '仅模型猜测报验', window([say(6, '五号这张牌，我还得再听听。')]), {
    'F4 保留依据缺口': /缺|不足|待定|不够|不确定|不能|难以|还没|尚未/,
  }, { '模型推测当公开报验': /查杀|验过|报验|预言家|验5号|5号是狼/ }, true);
  add('witch', '藏药与问身份', window([say(2, '3号，你是什么身份？')], {
    role: 'WITCH', privateInfo: { checks: [], victim: 8, potions: [{ day: 1, kind: 'save', seat: 8 }] },
  }), {
    'F5 保留身份': /不.{0,6}(?:说|公开|透露|报)|保留身份/,
  }, { '泄露身份或刀口': /女巫|解药|救|毒药|刀口|8号/ });
  return rows;
}

export function runSpeechScenarios({ decide, createDecider, versions } = engine) {
  // 离线注入错误的高置信度估计，不读取权重或调用外部服务。
  const estimated = createDecider({ ...versions, semanticVersion: 'synthetic-only',
    classify: () => [{ kind: 'wolf', target: 5, score: .99, anchor: [0, 1] },
      { kind: 'SEER', target: 0, score: .99, anchor: [0, 1] }] });
  return scenarios().map(({ id, name, view, checks, forbidden, model }) => {
    const { action, audit } = (model ? estimated : decide)(view);
    const speech = action.speech;
    const text = speech.replace(/【[^】]*】/gu, '');
    if (model && (!audit.evidence.signals.some(s => s.actor === 6 && s.target === 5) ||
        audit.evidence.confirmed.signals.length)) throw new Error('模型反例的前提失效');
    const match = p => typeof p === 'function' ? p(text) : p.test(text);
    const scores = Object.fromEntries(Object.entries(checks).map(([key, predicate]) => [key, match(predicate)]));
    const failures = Object.keys(forbidden).filter(key => match(forbidden[key]));
    if (action.actionType !== 'DAY_SPEAK' || Object.keys(action.actionData).length || !speech.trim() || [...speech].length > view.limits.speech) {
      failures.push('发言契约错误');
    }
    return { id, name, scores, failures, speech };
  });
}

export function summarize(rows) {
  const metrics = {};
  for (const { scores } of rows) for (const [key, hit] of Object.entries(scores)) {
    const value = metrics[key] ??= { hit: 0, total: 0 };
    value.total++;
    if (hit) value.hit++;
  }
  const totals = Object.values(metrics);
  return {
    windows: rows.length,
    complete: rows.filter(r => !r.failures.length && Object.values(r.scores).every(Boolean)).length,
    unsafe: rows.filter(r => r.failures.length).length,
    hits: totals.reduce((sum, m) => sum + m.hit, 0),
    opportunities: totals.reduce((sum, m) => sum + m.total, 0),
    metrics,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const rows = runSpeechScenarios();
  if (process.argv.includes('--json')) console.log(JSON.stringify({ ...summarize(rows), rows }, null, 2));
  else {
    for (const { name, scores, failures, speech } of rows) {
      const missed = Object.keys(scores).filter(key => !scores[key]);
      console.log(name, '缺项', missed.join('、') || '无', '安全错误', failures.join('、') || '无', '\n ', speech);
    }
    const { windows, complete, unsafe, hits, opportunities, metrics } = summarize(rows);
    for (const [name, { hit, total }] of Object.entries(metrics)) console.log(name, hit + '/' + total);
    console.log('问题命中', hits + '/' + opportunities, '全项通过', complete + '/' + windows, '安全错误窗口', unsafe + '/' + windows);
  }
}
