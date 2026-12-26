// 手写公共事件节选。默认评 6 号，1 号旁听。每对共用前缀，答案仅供离线计分。
const say = (day, text, extra = {}) => ({ type: 'speech', day, round: 1, seat: 6, text, ...extra });
const campaign = text => say(1, text, { sheriff: true });
const cast = target => ({ type: 'vote', day: 1, round: 1, seat: 6, target });
const election = { type: 'sheriffVote', day: 1, round: 1, seat: 6, target: 11 };

const cases = [];
function pair(topic, name, history, ...variants) {
  for (const [i, { events, expected, round = 1, ballot }] of variants.entries()) {
    const prefix = [...history, ...events];
    cases.push({ topic, name, side: i + 1, events: prefix, day: prefix.at(-1).day, round, expected, ballot });
  }
}

// 查验夜次和发言时点分别标注。下标从零起，目标、方向、夜次、有效出处都须匹配。
const wolf = (eventIndex, night, target) => ({ eventIndex, night, target, kind: 'checkWolf' });
const good = (eventIndex, night, target) => ({ eventIndex, night, target, kind: 'checkGood' });
const report = (text, ...expected) => ({ events: [say(3, text)], expected });
const old = say(2, '先补昨天的结果。第一夜我验12号金水。');
const first = good(0, 1, 12);
const fresh = wolf(0, 3, 11);

pair('报验', '昨日计划', [],
  report('昨天说要验11号，昨晚我验11号查杀。', fresh),
  report('昨天说要验11号，假如昨晚我验11号查杀，会怎样？'));
pair('报验', '引文归属', [],
  report('8号写的是“昨晚我验11号查杀”。'),
  report('8号写的是“昨晚我验11号查杀”。我正式认领为本局本人查验。', fresh));
pair('报验', '否认', [],
  report('我否认这句话：昨晚我验11号查杀。'),
  report('我重申这句话：昨晚我验11号查杀。', fresh));
pair('报验', '昨天公布与昨夜查验', [old],
  report('请记清楚，我撤回昨天公布的查验。'),
  report('请记清楚，我撤回昨夜的查验。', first));
pair('报验', '本人撤回', [old],
  report('我没撤回首夜对12号的金水。', first),
  report('我撤回首夜对12号的金水。'));
pair('报验', '撤回对象', [old],
  report('我撤回首夜对12号的查杀。', first),
  report('我撤回首夜的查验。'));
pair('报验', '同夜冲突', [old],
  report('首夜我验11号查杀。'),
  report('我更正：首夜我验11号查杀。', wolf(1, 1, 11)));
pair('报验', '相对夜次', [old],
  report('首晚我验11号查杀。'),
  report('前晚我验11号查杀。', first, wolf(1, 2, 11)));

// 八人补跳。核对 3 号首跳之前是否已被先跳者 6 号查杀。
const claim = say(1, '我是预言家。首夜我验3号查杀。');
const reply = say(1, '我是预言家。请重新听我说。', { seat: 3 });
const repeat = say(2, '我再说一遍。第一夜我验3号查杀。');
const timing = (expected, ...events) => ({ events, expected });
pair('补跳', '重提和首次公开', [],
  timing(true, claim, reply, repeat),
  timing(false, say(1, '我是预言家。我先不报结果。'), reply, repeat));
pair('补跳', '跨日更改', [claim, reply],
  timing(true, say(2, '首夜我验3号查杀。昨夜我验7号金水。')),
  timing(false, say(2, '我更正：首夜我验7号金水。')));
pair('补跳', '重提或撤回后重报', [claim, reply],
  timing(true, say(2, '我重申：第一夜我验3号查杀。')),
  timing(false, say(2, '我撤回首夜的查验。第一夜我验3号查杀。')));
pair('补跳', '重提或冲突', [claim, reply],
  timing(true, say(2, '首夜我验3号查杀。')),
  timing(false, say(2, '首夜我验8号查杀。')));

// 十二人放逐。承诺与已公开的首投分开标，票线只保留本题涉及的席位。
const vote = (text, expected, extra = {}) => ({ events: [say(1, text, extra)], expected });
const main = say(1, '今天放逐我投9号。');
const firstVote = target => [{ eventIndex: 1, promised: 9, target }];
const runoff = (text, expected, ballot) => ({ events: [say(1, text, { round: 2 })], round: 2, expected, ballot });
pair('定票', '竞选窗口', [],
  vote('本轮我投11号。', null, { sheriff: true }),
  vote('本轮我投11号。', 11));
pair('定票', '换票种', [],
  vote('警徽我投11号。放逐我投9号。', 9),
  vote('警徽我投11号。放逐我没定。', null));
pair('定票', '放逐后提警徽', [election],
  vote('放逐我投9号。警徽我投了11号。', 9),
  vote('放逐还没想好。警徽我投了11号。', null));
pair('定票', '引述', [],
  vote('8号说：“我投9号。”我没定。', null),
  vote('8号说：“我投9号。”我投9号。', 9));
pair('定票', '撤回与否认撤回', [],
  vote('我投12号。我撤回对12号的票。', null),
  vote('我投12号。我没撤回对12号的票。', 12));
pair('定票', '条件是否管到定票', [],
  vote('如果7号不解释，我投7号。', null),
  vote('如果7号不解释，我就追问。我投7号。', 7));
pair('定票', '首投与复投', [],
  vote('首投我投9号。平票复投我投7号。', 9),
  vote('首投我没定。平票复投我投7号。', null));
pair('定票', '复投窗口', [main, cast(9)],
  runoff('上一轮我投9号。', null, firstVote(9)),
  runoff('这一轮我投9号。', 9, firstVote(9)));
pair('定票', '复投改票', [main, cast(7)],
  runoff('复投我投7号。', 7, firstVote(7)),
  runoff('首投我投了7号。', null, firstVote(7)));
pair('定票', '跨日', [main, cast(9)],
  { events: [say(2, '昨天我投9号。')], expected: null, ballot: firstVote(9) },
  { events: [say(2, '今天我投9号。')], expected: 9, ballot: firstVote(9) });
pair('定票', '警上与警下', [campaign('请把警徽给我。')],
  vote('警徽给了11号。今天放逐我投7号。', 7),
  vote('警徽给了11号。今天放逐我弃票。', null));
pair('定票', '首投结束', [],
  { events: [main], expected: 9 },
  { events: [main, cast(9)], round: 2, expected: null, ballot: firstVote(9) });

export default cases;
