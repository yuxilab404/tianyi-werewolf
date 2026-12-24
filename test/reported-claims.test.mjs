import assert from 'node:assert/strict';
import test from 'node:test';
import { seatsFor, standardEight, standardTwelve } from '../core/board.mjs';
import { createDecider, decide, versions, twelveVersions } from '../core/engine.mjs';
import { interpret } from '../core/language.mjs';

const say = text => ({ type: 'speech', seat: 2, day: 1, round: 1, text });
const boards = [
  { counts: standardEight, role: 'WITCH', roleName: '女巫', selfSeat: 3, source: 5, versions,
    privateInfo: { potions: [{ day: 1, seat: 6, kind: 'save' }] }, disclosure: /女巫.*解药救了6号/ },
  { counts: standardTwelve, role: 'GUARD', roleName: '守卫', selfSeat: 12, source: 10, versions: twelveVersions,
    privateInfo: { guards: [{ day: 1, seat: 6 }] }, disclosure: /守卫.*守护了6号/ },
];

for (const board of boards) {
  const { counts, role, roleName, selfSeat, source, privateInfo, disclosure } = board;
  const alive = seatsFor(counts);
  const view = text => ({ counts, role, selfSeat, alive, privateInfo, day: 1, phase: 'day', round: 1,
    options: [{ actionType: 'DAY_SPEAK', targets: [] }], limits: { speech: 210 }, sheriffSeat: null,
    events: [say(text)] });
  const ask = selfSeat + '号，请评价' + source + '号的发言';
  const check = '我验' + selfSeat + '号是狼';
  const claim = '我是' + roleName;
  const fields = '【身份声明】' + claim + '。【查验结果】' + check + '。【行动计划】我投4号。';
  const review = '请评价' + source + '号的发言';

  test(roleName + '区分报验施受、直引闭合和复述命令里的话题切换', () => {
    const formal = '我是预言家。我报' + selfSeat + '号查验：' + check + '。';
    assert.match(decide(view(formal)).action.speech, disclosure);
    const relayed = source + '号报' + selfSeat + '号查验：' + check + '。';
    const report = interpret([say(relayed)], alive.length).statements.at(-1);
    assert.deepEqual([report.actor, report.mode], [source, 'reported']);
    assert.doesNotMatch(decide(view(relayed)).action.speech, disclosure);
    for (const end of ['。”', '”。', '”']) {
      const text = '我投4号。' + source + '号说：【身份声明】“我是预言家' + end + '【行动计划】我投7号。';
      const result = interpret([say(text)], alive.length);
      assert.deepEqual(result.claims, {}, text);
      assert.deepEqual(result.intents, { 2: 7 }, text);
    }
    for (const first of ['照着念：', '跟我念：【身份声明】', '请复述：']) {
      const text = first + '至于我，' + check + '，我投7号。';
      const result = decide(view(text));
      assert.doesNotMatch(result.action.speech, /报我查杀|守护了|解药救了/, text);
      assert.deepEqual(result.audit.evidence.announced, {}, text);
    }
  });

  test(roleName + '区分本人的发言标题、被查验者和转述来源', () => {
    for (const lead of ['2号发言：', '2号发言：\n', source + '号该报2号查验：']) {
      const text = lead + claim + '，我投7号。';
      const result = interpret([say(text)], alive.length);
      assert.deepEqual(result.claims, { 2: role }, text);
      assert.deepEqual(result.intents, { 2: 7 }, text);
    }
    for (const lead of [source + '号发言：', '我转述2号的发言：', '请评价2号的发言：']) {
      assert.deepEqual(interpret([say(lead + claim + '。')], alive.length).claims, {});
    }
  });

  test(roleName + '在跨栏目假设里不把自述查杀当作真实指认', () => {
    for (const text of [
      '【跟进】如果我说：【查验结果】' + check + '，你信吗？',
      '假设：【票型核对】2号投4号，【查验结果】' + check + '，你投谁？',
      '假设：【当前判断】我认为“1号是好人”，【查验结果】' + check + '，你信吗？',
      '【追问】如果我说：\n【身份声明】' + claim + '，【查验结果】' + check + '，你怎么看？',
    ]) {
      const { action, audit } = decide(view(text));
      assert.doesNotMatch(action.speech, /女巫|守卫|解药|守护|报我查杀|对跳/, text);
      assert.deepEqual(audit.evidence.signals, [], text);
      assert.deepEqual(audit.evidence.claims, {}, text);
      assert.equal(audit.evidence.statements.find(s => s.kind === 'checkWolf')?.mode, 'conditional', text);
    }
    const direct = '【跟进】如果我说自己是平民，你信吗？【查验结果】' + check + '。';
    assert.match(decide(view(direct)).action.speech, disclosure);
  });

  test(roleName + '在外层转述中插入引文不切断原说话人', () => {
    for (const body of ['我认为“1号是好人”，', '我认为「1号是好人。」，',
      '我认为“1号是好人”，我也相信「4号是好人」，', '【当前判断】我认为“1号是好人”，【查验结果】']) {
      const text = review + '：' + body + check + '，你同意吗？';
      const { action, audit } = decide(view(text));
      const report = audit.evidence.statements.find(s => s.kind === 'checkWolf');
      assert.deepEqual([report?.actor, report?.mode], [source, 'reported'], text);
      assert.doesNotMatch(action.speech, /女巫|守卫|解药|守护|报我查杀|对跳/, text);
    }
    for (const intro of [review + '：“我认为1号是好人”，', review + '：我认为“1号是好人”。']) {
      assert.match(decide(view(intro + check + '。')).action.speech, disclosure, intro);
    }
  });

  test(roleName + '按话题切回和施受关系识别本人，明确引号内仍由原说话人负责', () => {
    const content = claim + '，我投7号。';
    for (const intro of [review + '，至于我，', '我对' + source + '号说：', '我跟' + source + '号讲：',
      '请评价' + source + '号，我愿意听。【身份声明】']) {
      const result = interpret([say(intro + content)], alive.length);
      assert.deepEqual(result.claims, { 2: role }, intro);
      assert.deepEqual(result.intents, { 2: 7 }, intro);
    }
    for (const text of [review + '：“至于我，' + content + '”', '4号对' + source + '号说：' + content]) {
      const result = interpret([say(text)], alive.length);
      assert.deepEqual(result.claims, {}, text);
      assert.deepEqual(result.intents, {}, text);
      assert.equal(result.statements.at(-1).actor, text.startsWith('4号') ? 4 : source, text);
    }
  });

  test(roleName + '不因他人被转述的查杀或对跳公开技能记录', () => {
    for (const text of [
      selfSeat + '号你怎么看' + source + '号的发言：' + check + '。',
      selfSeat + '号，你怎么看' + source + '号说的，' + check + '。',
      selfSeat + '号，你怎么看' + source + '号刚才说的这段话：' + check + '。',
      ask + '：' + claim + '。', ask + ':\r\n' + check + '。', ask + '：\n' + fields,
      '【追问】' + ask + '：' + fields, ask + '：“' + fields + '”',
      ask + '：' + claim + '，' + check + '，你同意吗？',
    ]) {
      const { action, audit } = decide(view(text));
      assert.doesNotMatch(action.speech, /女巫|守卫|解药|守护|报我查杀|对跳/, text);
      assert.deepEqual(audit.evidence.claims, {}, text);
      assert.deepEqual(audit.evidence.signals, [], text);
      assert.deepEqual(audit.evidence.announced, {}, text);
      assert.equal(audit.plan.identity, undefined, text);
      const attributed = audit.evidence.statements.filter(s => ['claim', 'checkWolf', 'vote'].includes(s.kind));
      assert.ok(attributed.length && attributed.every(s => s.speaker === 2 && s.actor === source &&
        s.mode === 'reported'), text);
    }
  });

  test(roleName + '遇到并列来源、缺主语和模糊转引时不擅自指定说话人', () => {
    for (const text of [
      '你怎么看' + source + '号和7号的发言：' + check + '。',
      '请评价他的发言：' + fields,
      '你怎么看' + source + '号，' + check + '，你觉得可信吗？',
      '你怎么看19号的发言：' + check + '。',
    ]) {
      const { action, audit } = decide(view(text));
      assert.doesNotMatch(action.speech, /女巫|守卫|解药|守护|报我查杀|对跳/, text);
      assert.deepEqual(audit.evidence.signals, [], text);
      assert.deepEqual(audit.evidence.claims, {}, text);
      assert.deepEqual(audit.evidence.announced, {}, text);
      assert.ok(audit.evidence.statements.some(s => s.kind === 'checkWolf' && s.mode === 'uncertain'), text);
    }
  });

  test(roleName + '在完整句界和引号结束后仍回应本人直接声明', () => {
    for (const intro of [ask + '？', ask + '：他没说清楚。', ask + '：“我投4号。”', ask + '：我投4号。\n',
      '这是我对' + source + '号的评价，']) {
      const text = intro + claim + '。' + check + '。我投7号。';
      const result = interpret([say(text)], alive.length);
      assert.deepEqual(result.claims, { 2: role }, text);
      assert.deepEqual(result.intents, { 2: 7 }, text);
      assert.match(decide(view(text)).action.speech, disclosure, text);
    }
  });

  test(roleName + '的公开证据不能由模型单方命中补齐，分类器仍接收原文', () => {
    for (const direct of [false, true]) {
      const text = ask + (direct ? '？' : '：') + fields;
      const inputs = [];
      const run = createDecider({ ...board.versions, semanticVersion: 'synthetic', classify(input) {
        inputs.push(input);
        const start = text.indexOf(roleName);
        const at = text.indexOf(check) + 2;
        return [{ kind: role, target: 0, score: .99, anchor: [start, start + roleName.length] },
          { kind: 'wolf', target: selfSeat, score: .99, anchor: [at, at + String(selfSeat).length] }];
      } });
      const { action, audit } = run(view(text));
      assert.deepEqual(inputs, [{ seat: 2, text, lastWord: false }]);
      assert.equal(audit.evidence.claims[2], role);
      const { confirmed } = audit.evidence;
      if (direct) {
        assert.equal(confirmed.claims[2], role);
        assert.ok(confirmed.signals.some(s => s.actor === 2 && s.kind === 'checkWolf' && s.target === selfSeat));
        assert.match(action.speech, disclosure);
      } else {
        assert.deepEqual(confirmed.claims, {});
        assert.deepEqual(confirmed.signals, []);
        assert.doesNotMatch(action.speech, /女巫|守卫|解药|守护|报我查杀|对跳/);
      }
    }
  });
}
