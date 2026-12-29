import assert from 'node:assert/strict';
import test from 'node:test';
import { ballotReason } from '../core/ballot-reasons.mjs';
import { seatsFor, standardEight, standardTwelve } from '../core/board.mjs';
import { createDecider, decide, versions, twelveVersions } from '../core/engine.mjs';
import { rankCandidates } from '../core/candidates.mjs';
import { readTable } from '../core/evidence.mjs';
import { citationTable } from '../core/citations.mjs';

const speech = (seat, text, day = 2, round = 1) => ({ type: 'speech', seat, day, round, text });
function game(counts = standardEight, events = [speech(4, '我是平民。')], run = decide, round = 1, targets = [4, 5]) {
  const selfSeat = 3;
  const day = 2;
  const view = { day, round, selfSeat, role: 'VILLAGER', phase: 'day', counts, alive: seatsFor(counts),
    pk: round === 2, pkSeats: round === 2 ? targets : [], privateInfo: {}, sheriffSeat: null, events,
    options: [{ actionType: 'DAY_VOTE', targets }] };
  const record = JSON.parse(JSON.stringify({ day, round, ...run(view) }));
  const target = record.action.actionData.targetSeat;
  const ballot = { day, round, actor: selfSeat, target };
  const vote = { day, round, seat: selfSeat, type: 'vote', target };
  const now = { ...view, day: day + 1, round: 1, pk: false, events: [...events, vote], prior: [record],
    options: [{ actionType: 'DAY_SPEAK', targets: [] }] };
  return { now, ballot, record, vote };
}
const explain = ({ now, ballot }) => ballotReason(now, ballot);

test('撤销范围区分否认、竞选退出和撤回身份，公开复核不改原估计', () => {
  for (const [text, sheriff, keep] of [
    ['我退水了。', false, false], ['我退水了。', true, true],
    ['我没退水。', false, true], ['我没退水。', true, true], ['我退选了。', true, true],
  ]) {
    const events = [{ ...speech(9, '我是预言家。'), sheriff: true }, { ...speech(9, text), sheriff }];
    const table = readTable({ day: 3, round: 1, counts: standardTwelve, selfSeat: 3, events });
    const before = structuredClone(table);
    assert.equal(citationTable(table).claims[9], keep ? 'SEER' : undefined, text);
    assert.deepEqual(table, before);
  }
});

for (const counts of [standardEight, standardTwelve]) {
  test(seatsFor(counts).length + '人已撤回的身份不能被设例恢复并触发私有行动披露', () => {
    const base = { ...game(counts).now, prior: [], role: 'WITCH', limits: { speech: 210 },
      privateInfo: { checks: [], guards: [], potions: [{ day: 1, kind: 'save', seat: 6 }] } };
    const first = speech(4, '我是女巫。', 1);
    for (const stop of ['我退水。', '我不是女巫。', '我不跳了。', '我是女巫，但我不是。',
      '我刚才认的身份不算。', '我自己的身份声明不算。', '我收回身份声明。', '我前面报的女巫不算了。',
      '我刚才报女巫不算。', '上一句不算。', '我刚才的话不算。', '刚才说的那句话不算。']) {
      for (const repeat of ['举例：我是女巫。', '复述一下8号。我是女巫。']) {
        for (const events of [[speech(4, first.text + stop, 1), speech(4, repeat)],
          [first, speech(4, stop + repeat)], [first, speech(4, stop), speech(4, repeat)]]) {
          const { action, audit } = decide({ ...base, events });
          assert.equal(audit.plan.rivals, undefined, stop + repeat);
          assert.doesNotMatch(action.speech, /我是女巫|解药|救了|对跳/, stop);
        }
      }
    }
    const mixed = [speech(4, '我是女巫。我刚才报女巫不算。复述一下8号。我是女巫。', 1),
      speech(4, '举例：我是女巫。')];
    assert.doesNotMatch(decide({ ...base, events: mixed }).action.speech, /我是女巫|解药|救了|对跳/);
    for (const comment of ['我说的都不算。', '我刚才说的只是替别人传话。', '我说的都是举例。',
      '我说的是假的。', '我说的都是假的。']) {
      for (const prior of [[speech(4, first.text + comment, 2)], [first, speech(4, comment, 2)],
        [speech(4, first.text + '我想了想，' + comment, 2)],
        [first, speech(4, '等等。', 2), speech(7, '我怀疑8号。', 2), speech(4, comment, 2)]]) {
        for (const events of [prior, [...prior, speech(4, '举例：我是女巫。', 3)]]) {
          const result = decide({ ...base, events });
          assert.equal(result.audit.plan.rivals, undefined, comment);
          assert.doesNotMatch(result.action.speech, /我是女巫|解药|救了|对跳/, comment);
        }
      }
    }
    for (const noun of ['票向', '投票', '查验结果', '报验', '怀疑', '给5号的金水', '对5号的质疑']) {
      for (const verdict of ['没变', '是假的']) {
        const text = '我说的' + noun + verdict + '。';
        for (const events of [[first, speech(4, text)], [speech(4, first.text + text)]]) {
          const { audit } = decide({ ...base, events });
          assert.deepEqual(audit.plan.rivals, [4], text);
        }
      }
    }
    for (const text of ['我说的票向和身份都是假的。', '我说的身份是假的。']) {
      const result = decide({ ...base, events: [first, speech(4, text)] });
      assert.doesNotMatch(result.action.speech, /我是女巫|解药|救了|对跳/, text);
    }
    // 无法确认是否仍认可身份的评价必须独立生效。它之前插入的其他话题既不能
    // 保护旧身份，也不能让后来的转述成为新的本人表态。
    for (const intervening of ['我说的票向有误。', '我投5号。', '我怀疑5号。', '我说的报验有误。']) {
      for (const denial of ['我说的身份和票向都是假的。', '我说的都是假的。']) {
        const prior = speech(4, '我投5号。我是女巫。' + intervening + denial);
        const events = [prior, speech(4, '举例：我是女巫。', 3)];
        assert.doesNotMatch(decide({ ...base, events }).action.speech, /我是女巫|解药|救了|对跳/, prior.text);
        const renewed = [...events, speech(4, first.text, 3)];
        assert.deepEqual(decide({ ...base, events: renewed }).audit.plan.rivals, [4]);
      }
    }
    for (const text of ['我是女巫。举例：我是女巫。', '我刚才说的身份没变。', '我说8号的身份不算。',
      '我觉得猜身份不算数。', '我觉得光报身份不算数。', '我刚才报猎人不算。',
      '8号说我的话不算。', '如果我刚才报女巫不算，那我还要报几遍？']) {
      const { audit } = decide({ ...base, events: [first, speech(4, text)] });
      assert.deepEqual(audit.plan.rivals, [4], text);
    }
  });
  test(seatsFor(counts).length + '人具名撤回只作用于对应主张，不能把另一话题的发言当作省略宾语', () => {
    const base = { ...game(counts).now, prior: [], role: 'WITCH', limits: { speech: 210 },
      privateInfo: { checks: [], guards: [], potions: [{ day: 1, kind: 'save', seat: 6 }] } };
    for (const noun of ['报验', '查验结果', '查杀']) {
      const claim = '我验3号是狼。';
      const stop = '我刚才的' + noun + '不算。';
      const { action } = decide({ ...base, events: [speech(4, claim + stop, 3)] });
      assert.doesNotMatch(action.speech, /我是女巫|解药|救了|报我查杀/, noun);
      const events = [speech(4, claim + '我是预言家。' + stop, 3)];
      const shown = citationTable(readTable({ ...base, events }));
      assert.equal(shown.claims[4], 'SEER', noun);
      assert.ok(!shown.signals.some(s => s.kind === 'checkWolf'), noun);
      const { audit } = decide({ ...base, events, role: 'SEER', privateInfo: { checks: [] } });
      assert.deepEqual(audit.plan.rivals, [4], noun);
      for (const verb of ['撤回', '作废', '不算']) {
        const explicit = claim + '我是猎人。我刚才说的' + noun + verb + '。';
        const rows = [speech(4, explicit, 3)];
        const table = citationTable(readTable({ ...base, events: rows }));
        assert.equal(table.claims[4], 'HUNTER', explicit);
        assert.ok(!table.signals.some(s => s.kind === 'checkWolf'), explicit);
        const result = decide({ ...base, events: rows });
        assert.doesNotMatch(result.action.speech, /我是女巫|解药|救了|报我查杀/, explicit);
      }
      for (const target of [3, 5]) {
        const text = claim + '我刚才给' + target + '号的' + noun + '不算。';
        const result = decide({ ...base, events: [speech(4, text, 3)] });
        assert.equal(result.audit.plan.identity, target === 3 ? undefined : 'WITCH', text);
        assert.equal(result.action.speech.includes('救了6号'), target !== 3);
      }
    }
    // 前句只有话题，没有独立断言。此时不能拿跨分句保留的另一条主张解释“这句”。
    for (const other of ['我投5号。', '我怀疑5号。', '我是猎人。']) {
      const text = '我验3号是狼。' + other + '我刚才给3号的查杀，这句作废。';
      for (const events of [[speech(4, text, 3)], [speech(4, '我验3号是狼。' + other, 2),
        speech(4, '我刚才给3号的查杀，这句作废。', 3)]]) {
        const shown = citationTable(readTable({ ...base, events }));
        assert.ok(!shown.signals.some(s => s.kind === 'checkWolf'), text);
        assert.doesNotMatch(decide({ ...base, events }).action.speech, /我是女巫|解药|救了|报我查杀/, text);
      }
      const retained = '我验3号是狼。' + other + '这句作废。';
      const direct = citationTable(readTable({ ...base, events: [speech(4, retained, 3)] }));
      assert.ok(direct.signals.some(s => s.kind === 'checkWolf'), retained);
    }
    for (const [subject, stays] of [['查杀没变', true], ['给3号的查杀是假的', false], ['给5号的查杀是假的', true],
      ['给3号的查杀不属实', false], ['给5号的查杀不属实', true]]) {
      const events = [speech(4, '我验3号是狼。我是猎人。我说的' + subject + '。', 3)];
      const shown = citationTable(readTable({ ...base, events }));
      assert.equal(shown.claims[4], 'HUNTER');
      assert.equal(shown.signals.some(s => s.kind === 'checkWolf'), stays, subject);
      assert.equal(decide({ ...base, events }).action.speech.includes('救了6号'), stays, subject);
    }
    for (const [subject, kind] of [['票向', 'vote'], ['怀疑', 'suspect']]) {
      const events = [speech(4, '我投5号。我怀疑6号。我是平民。我刚才的' + subject + '不算。', 3)];
      const evidence = readTable({ ...base, events });
      assert.equal(evidence.announced[4], kind === 'vote' ? undefined : 5);
      assert.ok(evidence.signals.some(s => s.kind === 'suspect'));
      const shown = citationTable(evidence);
      assert.equal(shown.claims[4], 'VILLAGER');
      assert.equal(shown.announced[4], kind === 'vote' ? undefined : 5);
      assert.equal(shown.signals.some(s => s.kind === 'suspect'), kind !== 'suspect');
    }
  });
  test(seatsFor(counts).length + '人公开身份沿同一席位和话题更新，分段和分日不改变明确的撤回', () => {
    for (const extra of [['我是平民。', '我不认民了。'], ['我是平民。没定票。我不认民了。'],
      ['【身份声明】我是平民。【判断依据】我不认民了。'], ['我学一下8号，我是平民。']]) {
      const events = extra.map((text, i) => speech(4, text, 3 - extra.length + i));
      const g = game(counts, events);
      assert.doesNotMatch(explain(g)?.text ?? '', /4号认民|我才把/, extra.join(' / '));
      const old = readTable({ ...g.now, events });
      assert.equal(citationTable(old).claims[4], undefined);
      const renewed = readTable({ ...g.now, events: [...events, speech(4, '我就是平民。', 3)] });
      assert.equal(citationTable(renewed).claims[4], 'VILLAGER');
    }
  });
  test(seatsFor(counts).length + '人受话人、复述者和真正对跳者分别核实，确认本人身份不等于否认', () => {
    const roles = { SEER: '预言家', WITCH: '女巫', HUNTER: '猎人', GUARD: '守卫' };
    for (const [role, label] of Object.entries(roles)) {
      if (!counts[role]) continue;
      const mention = '我是' + label + '。';
      const go = events => decide({ ...game(counts).now, prior: [], role, events, limits: { speech: 210 },
        privateInfo: { checks: [], guards: [], potions: [] } }).audit.plan.rivals;
      for (const text of ['我回答8号：' + mention, '回应8号，' + mention, '8号，' + mention,
        '8号连着追问我，' + mention, '我同意8号的判断，' + mention,
        mention + '这句话是真的。', mention + '没有其他' + label + '。']) {
        assert.deepEqual(go([speech(4, text, 3)]), [4], text);
      }
      for (const text of ['我说的都是真的。', '我刚才说的身份没变。']) {
        assert.deepEqual(go([speech(4, mention + text, 3)]), [4]);
        assert.deepEqual(go([speech(4, mention), speech(4, text, 3)]), [4]);
      }
      for (const text of ['我刚才说的都是8号的原话。', '刚才这句是别人说的。', '我刚才说的都是转述。']) {
        assert.equal(go([speech(4, mention + text, 3)]), undefined, text);
      }
      const relay = speech(4, '复述一下8号。' + mention, 3);
      assert.equal(go([relay]), undefined);
      assert.deepEqual(go([speech(4, mention), relay]), [4]);
      assert.equal(go([speech(4, mention), speech(4, '我收回身份声明。'), relay]), undefined);
      const example = speech(4, '我举个例子：' + mention, 3);
      const prior = speech(4, mention, 1);
      assert.deepEqual(go([prior, example]), [4]);
      for (const withdrawal of ['我不跳了。', '我不是' + label + '。', '我退水。']) {
        const stop = speech(4, withdrawal, 2);
        assert.equal(go([prior, stop, example]), undefined, withdrawal);
        assert.equal(go([prior, stop, relay]), undefined, withdrawal);
        assert.deepEqual(go([prior, stop, example, speech(4, mention, 3)]), [4]);
      }
      if (counts === standardTwelve) {
        const leave = { ...speech(4, '我退水。', 2), sheriff: true };
        assert.deepEqual(go([prior, leave, example]), [4]);
      }
    }
  });
  test(seatsFor(counts).length + '人同一段的身份来源须逐句核对，不能用旧主张替后文背书', () => {
    const speakers = counts === standardEight ? [1, 2, 6] : [1, 2, 6, 8];
    for (const text of [
      '我学一下8号：我是平民。', '我是平民。我不认民了。', '我是预言家。我退水了。',
      '我是平民。刚才这句是我学8号的。', '复述一下8号。我是平民。',
      '我是平民。上一句不算。', '我是平民，但其实我不是。',
      '我是预言家。我退水。我举个例子：我是预言家。',
      '我是平民。我收回身份声明。我学一下8号：我是平民。',
    ]) {
      const g = game(counts, [speech(4, text)]);
      const why = explain(g);
      assert.notEqual(why?.driver, 'claim', text);
      assert.doesNotMatch(why?.text ?? '', /4号(?:认民|自称)/u, text);
      const { action } = decide({ ...g.now, limits: { speech: 210 }, events: [
        ...g.now.events, ...speakers.map(s => speech(s, '我是平民。', 3)),
        speech(7, '3号，昨天首投为什么这样投？', 3)] });
      assert.doesNotMatch(action.speech, /都自称平民|4号自称|4号认民|4号的身份自述/u, text);
    }
    const withdrawn = game(counts, [speech(4, '我是预言家。', 1), speech(4, '我退水了。')]);
    assert.doesNotMatch(explain(withdrawn)?.text ?? '', /4号自称|我才把/);
    const denied = game(counts, [speech(4, '我是平民。', 1), speech(4, '我是平民，但其实我不是。')]);
    assert.doesNotMatch(explain(denied)?.text ?? '', /4号认民|我才把/);
    for (const suffix of ['过。', '我等下一轮。', '今天大家按自己的判断投票。']) {
      const stated = game(counts, [speech(4, '我是平民。' + suffix)]);
      assert.equal(explain(stated)?.driver, 'claim', suffix);
    }
    for (const text of ['大家好，我是平民。', '我是4号，身份是平民。', '我是平民，这轮没有验人。',
      '我先说一下：我是平民。', '4号发言：我是平民。',
      '我是平民，没有夜间信息。', '我是平民，没定票。']) {
      assert.equal(explain(game(counts, [speech(4, text)]))?.driver, 'claim', text);
    }
  });
  test(seatsFor(counts).length + '人归因只说明当前采用的身份自述，重复、退水重认和换身份分别处理', () => {
    for (const history of [[speech(4, '我是平民。', 1)],
      [speech(4, '我是预言家。我退水。', 1)]]) {
      const g = game(counts, [...history, speech(4, '我是平民。')]);
      assert.equal(explain(g).driver, 'claim');
      assert.equal(g.record.audit.claimImpact.eventIndex, history[0].text === '我是平民。' ? 0 : 1);
      g.now.events.shift();
      assert.notEqual(explain(g)?.driver, 'claim');
    }
    const changed = game(counts, [speech(4, '我是预言家。', 1), speech(4, '我是平民。')]);
    assert.notEqual(explain(changed)?.driver, 'claim');
    const revised = game(counts);
    revised.now.events[0].text += '我怀疑5号。';
    assert.notEqual(explain(revised)?.driver, 'claim');
    for (const text of ['我学一下8号：我是平民。', '我是平民。我不认民了。']) {
      const g = game(counts, [speech(4, text)]);
      assert.notEqual(explain(g)?.driver, 'claim');
      assert.doesNotMatch(explain(g)?.text ?? '', /4号认民/u);
    }
  });
  test(seatsFor(counts).length + '人局两席只差自述时核对整轮得分，旧审计只能复述背景', () => {
    for (const seat of [4, 5]) {
      const other = 9 - seat;
      const g = game(counts, [speech(seat, '我是平民。'), speech(other, '我听完再说。')]);
      const before = structuredClone(g);
      assert.equal(g.ballot.target, other);
      const result = explain(g);
      assert.equal(result.driver, 'claim');
      assert.match(result.text, new RegExp(seat + '号认民'));
      assert.match(result.text, /不算.*分不出/);
      assert.doesNotMatch(result.text, /概率|估值|模型|分数|确定|好人|一定|我会投/);
      assert.deepEqual(g, before);
      delete g.record.audit.claimImpact;
      assert.equal(explain(g).driver, 'estimate');
      assert.doesNotMatch(explain(g).text, /分不出/);
    }
  });
  test(seatsFor(counts).length + '人只移除声明输入，按原候选复核反向顺序，不代替旧票决定', () => {
    const text = counts === standardEight ? '我怀疑4号。' : '我相信5号。';
    const events = [speech(4, '我是平民。'), speech(5, '先听。'), speech(7, text)];
    const g = game(counts, events);
    const { audit, action } = g.record;
    const why = explain(g);
    assert.equal(why.driver, 'claim');
    assert.match(why.text, /不算这点我更怀疑4号/);
    assert.doesNotMatch(why.text, /我会投|分不出/);
    const neutral = game(counts, [speech(4, '先听。'), ...events.slice(1)]);
    assert.equal(neutral.ballot.target, 4);
    for (const [i, row] of audit.alternatives.entries()) {
      const expected = neutral.record.audit.alternatives.find(a => a.target === row.target);
      assert.equal(audit.claimImpact.scores[i], expected.score);
      assert.equal(audit.claimImpact.estimates[row.target].wolf, neutral.record.audit.wolfProbabilities[row.target]);
    }
    const config = counts === standardEight ? versions : twelveVersions;
    const rank = (rows, ctx) => rankCandidates(rows, ctx);
    const baseline = game(counts, events, createDecider({ ...config, rank })).record;
    assert.equal(baseline.audit.claimImpact, undefined);
    assert.deepEqual(baseline.action, action);
    for (const key of ['selected', 'alternatives', 'evidence', 'votePredictions', 'roleCertainty', 'wolfProbabilities']) {
      assert.deepEqual(baseline.audit[key], audit[key], key);
    }
  });
  test(seatsFor(counts).length + '人旧票试算的时点、席位、身份来源、估计或候选分数损坏时不作归因', () => {
    const original = game(counts, [speech(4, '我是平民。'), speech(5, '听下一位。')]);
    assert.equal(explain(original).driver, 'claim');
    for (const mutate of [
      t => { t.round = 2; }, t => { t.day++; }, t => { t.role = 'SEER'; },
      t => { t.eventIndex++; }, t => { t.actor = 5; }, t => { t.pair.reverse(); },
      t => { t.original.reverse(); }, t => { t.original[1].score++; }, t => { t.original[1].wolf /= 2; },
      t => { delete t.original; }, t => { t.original.pop(); },
      t => { t.scores.pop(); }, t => { t.scores[1] += .000001; }, t => { t.estimates[5].wolf -= .2; },
      t => { t.estimates[4].goodFinish = NaN; }, t => { delete t.estimates[4]; },
    ]) {
      const g = structuredClone(original);
      mutate(g.record.audit.claimImpact);
      assert.equal(explain(g)?.driver, 'estimate', String(mutate));
      assert.doesNotMatch(explain(g).text, /我才把|不算这点/);
    }
    const ended = game(counts, [speech(4, '我是平民。'), speech(4, '我收回身份声明。'), speech(5, '我先听。')]);
    assert.notEqual(explain(ended)?.driver, 'claim');
  });
  test(seatsFor(counts).length + '人局缺失同一方的旧发言或原分项时不能凭另一方制造差异', () => {
    for (const both of [true, false]) {
      const prior = [{ type: 'vote', seat: 7, day: 1, round: 1, target: 5 },
        speech(4, '我是平民。'), speech(5, both ? '我是平民。' : '我是猎人。')];
      const original = game(counts, prior);
      assert.equal(explain(original).driver, 'estimate');
      for (const actor of [4, 5]) {
        const g = structuredClone(original);
        g.now.events = g.now.events.filter(e => e.seat !== actor);
        assert.doesNotMatch(explain(g).text, /认民|自称/);
        const missing = structuredClone(original);
        missing.record.audit.claimEvidence = missing.record.audit.claimEvidence.filter(c => c.seat !== actor);
        assert.doesNotMatch(explain(missing).text, /认民|自称/);
      }
    }
  });

  test(seatsFor(counts).length + '人局按原投票轮次引用两席当时的本人声明，只作为比较背景', () => {
    const g = game(counts, [speech(4, '我是预言家。'), speech(5, '我是平民。')]);
    const before = structuredClone(g);
    const why = explain(g);
    assert.deepEqual(g, before);
    assert.equal(why.driver, 'estimate');
    assert.match(why.text, /5号认民，4号自称预言家，只作参考。/);
    assert.match(why.text, /5号比4号狼面/);
    assert.doesNotMatch(why.text, /因为|因此|导致|身份确定|没报|未报/);
    delete g.record.audit.ballotMethod;
    g.now.events.unshift(speech(1, '我怀疑4号。', 1));
    g.now.events.push(speech(4, '我退水。', 3), speech(5, '我是猎人。', 3));
    g.record.action.voteReason = '私下记录';
    assert.deepEqual(explain(g), why);
  });

  test(seatsFor(counts).length + '人局的旧审计、可见窗口、本人原话三方均须一致', () => {
    const original = game(counts);
    assert.match(explain(original).text, /4号认民/);
    for (const mutate of [
      g => { g.record.audit.evidence.statements[0].actor = 2; },
      g => { g.record.audit.evidence.statements[0].mode = 'reported'; },
      g => { g.record.audit.evidence.statements[0].round = 2; },
      g => { g.record.audit.evidence.statements[0].day = 3; },
      g => { g.record.audit.evidence.statements[0].sheriff = true; },
      g => { g.record.audit.evidence.statements[0].estimate = {}; },
      g => { g.record.audit.evidence.claims[4] = 'SEER'; },
      g => { g.record.audit.claimEvidence.find(c => c.seat === 4).claimed = 'none'; },
      g => { delete g.record.audit.claimEvidence; },
      g => { g.record.audit.constraints.at(-1).applied = false; },
      g => { g.record.audit.constraints.push({ source: 'skillWindow', applied: true }); },
      g => { g.now.events[0].text = '他说我是平民。'; },
      g => { g.now.events[0].text = '我不是平民。'; },
      g => { g.now.events[0].hidden = true; },
      g => { g.now.events[0].phase = 'night'; },
      g => { g.now.events[0].sheriff = true; },
      g => { g.now.events[0].lastWord = true; },
      g => { g.now.events[0].afterVote = true; },
      g => { g.now.events[0].day = 3; },
      g => { g.now.events[0].round = 2; },
      g => { g.now.events.splice(1, 0, speech(4, '我退水。')); },
      g => { g.now.events.reverse(); },
      g => { g.vote.target = 4; },
      g => { g.vote.sheriff = true; },
      g => { g.vote.phase = 'night'; },
      g => { g.now.events.push({ ...g.vote, type: 'missedVote' }); },
    ]) {
      const changed = structuredClone(original);
      mutate(changed);
      assert.doesNotMatch(explain(changed).text, /认民|自称/, String(mutate));
    }
  });
}

test('复投沿用有效的先前声明，后续窗口不补写当时的身份线索', () => {
  const g = game(standardEight, [speech(4, '我是平民。'),
    { type: 'vote', seat: 2, target: 4, day: 2, round: 1 }, speech(5, '我不认。', 2, 2)], decide, 2);
  assert.match(explain(g).text, /4号认民/);
  g.record.audit.claimEvidence.find(c => c.seat === 4).eventIndex = 2;
  assert.doesNotMatch(explain(g).text, /认民/);
});

test('模型估计没有原始本人声明、缺少公开确认或两人同样自述时不补差别', () => {
  const run = createDecider({ ...versions, semanticVersion: 'fixture',
    classify: () => [{ kind: 'VILLAGER', target: 0, source: 'sequence', anchor: [2, 4], score: 0.99 }] });
  const g = game(standardEight, undefined, run);
  assert.match(explain(g).text, /4号认民/);
  delete g.record.audit.evidence.confirmed;
  assert.doesNotMatch(explain(g).text, /认民/);
  delete g.record.audit.semanticVersion;
  assert.doesNotMatch(explain(g).text, /认民/);
  const model = game(standardEight, [speech(4, '先听大家说。')], run);
  assert.equal(model.record.audit.evidence.claims[4], 'VILLAGER');
  assert.doesNotMatch(explain(model).text, /认民/);
  const shared = game(standardEight, [speech(4, '我是平民。'), speech(5, '我是平民。')]);
  assert.doesNotMatch(explain(shared).text, /认民/);
});

test('十二人询问历史投法时，成稿中的守卫声明、两名候选和实发答复一致', () => {
  const { now, record } = game(standardTwelve, [speech(10, '我是守卫。')], decide, 1, [10, 12]);
  record.action.voteReason = '本席私下投票记录';
  const { action, audit } = decide({ ...now, limits: { speech: 210 },
    events: [...now.events, speech(2, '3号，昨天首投为什么投12号？', 3)] });
  assert.match(action.speech, /首投我投了12号。当时10号自称守卫，我才把12号排在10号前。不算这点我更怀疑10号/);
  assert.doesNotMatch(action.speech, /私下|没报|未报/);
  assert.ok(audit.delivery.speech.answers.some(a => a.actor === 2 && a.topic === 'basis' && a.delivered));
});
