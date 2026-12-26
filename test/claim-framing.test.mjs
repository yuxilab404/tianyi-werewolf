import assert from 'node:assert/strict';
import test from 'node:test';
import { seatsFor, standardEight, standardTwelve } from '../core/board.mjs';
import { citationTable } from '../core/citations.mjs';
import { activeDeclarations } from '../core/claim-likelihood.mjs';
import { createDecider, decide, versions, twelveVersions } from '../core/engine.mjs';
import { readTable } from '../core/evidence.mjs';

const say = (text, day = 2, seat = 3) => ({ type: 'speech', seat, day, round: 1, text });
const previous = say('我是平民。', 1);

for (const [counts, role, name, version] of [
  [standardEight, 'WITCH', '女巫', versions], [standardTwelve, 'GUARD', '守卫', twelveVersions],
]) {
  const alive = seatsFor(counts);
  const selfSeat = alive.at(-1);
  const source = selfSeat - 1;
  const view = events => ({
    counts, alive, selfSeat, role, phase: 'day', day: 2, round: 1, sheriffSeat: null, events,
    privateInfo: role === 'WITCH' ? { potions: [{ day: 1, seat: 4, kind: 'save' }] } : { guards: [{ day: 1, seat: 4 }] },
    options: [{ actionType: 'DAY_SPEAK', targets: [] }], limits: { speech: 260 },
  });
  const claim = '我才是' + name;
  const hit = '我验' + selfSeat + '号是狼';
  const miss = '我验' + selfSeat + '号是好人';
  const quote = source + '号申辩：\n我投5号。\n【身份声明】' + claim + '。\n【查验结果】' + hit + '。';
  const classify = ({ text }) => [name, hit, miss].flatMap((word, i) => {
    const at = text.indexOf(word);
    if (at < 0) return [];
    const start = at + (i ? 2 : 0);
    return [{ kind: [role, 'wolf', 'good'][i], target: i ? selfSeat : 0, score: .99,
      anchor: [start, start + (i ? String(selfSeat).length : word.length)] }];
  });
  const merged = createDecider({ ...version, classify, semanticVersion: 'synthetic-framing' });

  test(name + '先核对转述主体，未标栏的首句不会让后文变成本人声明', () => {
    const rows = readTable(view([say(quote)])).statements;
    assert.deepEqual(rows.map(s => [s.actor, s.mode, s.kind]), ['vote', 'claim', 'checkWolf']
      .map(kind => [source, 'reported', kind]));
    for (const run of [decide, merged]) {
      const { action, audit } = run(view([previous, say(quote)]));
      const table = readTable(view([previous, say(quote)]), run === merged ? classify : undefined);
      assert.equal(table.claims[3], 'VILLAGER');
      assert.equal(activeDeclarations(table.statements).get(3)?.claimed, 'VILLAGER');
      assert.deepEqual(citationTable(table.confirmed ?? table).claims, { 3: 'VILLAGER' });
      assert.deepEqual(table.signals, []);
      assert.equal(audit.plan.identity, undefined);
      assert.doesNotMatch(action.speech, /对跳|报我查杀|女巫|解药|守卫|守护/u);
      const restored = run(view([previous, say(quote + '\n说回我本人，' + claim + '。')]));
      assert.deepEqual(restored.audit.plan.rivals, [3]);
      assert.match(restored.action.speech, /解药救了4号|守护了4号/u);
      const revoked = run(view([previous, say('我撤回平民身份。' + quote)]));
      assert.deepEqual(revoked.audit.evidence.claims, {});
      assert.equal(revoked.audit.plan.identity, undefined);
    }
  });

  test(name + '报身份和查验前后说明是样稿时不得亮牌，另起的本人声明仍生效', () => {
    for (const run of [decide, merged]) {
      for (const sentence of [claim, hit]) {
        const line = sentence + '。';
        for (const sample of ['我给大家一个范本。' + line, line + '上面那句话是例句。',
          '给你个模板。' + line + '上面这句是例句。', '下面是一份样例：' + line,
          line + '我刚才这句只是例句。', '送给你们一个范例。' + line + '这句话只作参考。',
          line + '上面这句是我的例句。', '我先说个范本。' + line, '我给4号写了一份样例。' + line,
          '我这轮给4号抄一份模板。' + line]) {
          const { action, audit } = run(view([previous, say(sample)]));
          assert.equal(audit.plan.identity, undefined, sample);
          assert.deepEqual(citationTable(readTable(view([previous, say(sample)]))).claims, { 3: 'VILLAGER' }, sample);
          assert.doesNotMatch(action.speech, /女巫|守卫|解药|守护|报我查杀|对跳/u, sample);
          const mine = run(view([previous, say(sample + '说回我本人，' + claim + '。')]));
          assert.equal(mine.audit.plan.identity, role, sample);
          assert.match(mine.action.speech, /解药救了4号|守护了4号/u, sample);
        }
        for (const actual of [line + '上面这句不是例句。', line + '上面这句是例句吗？',
          '我没给你例句。' + line, '我不照着模板。' + line, '我不是说范本。' + line,
          line + '2号的例句有问题。',
          line + '我暂时不定票。上面这句是例句。', line + '2号说：“这句是例句。”']) {
          assert.equal(run(view([say(actual)])).audit.plan.identity, role, actual);
        }
      }
    }
    assert.equal(decide(view([say(claim + '。上面这句只是个例句，' + hit + '。')])).audit.plan.identity, role);
    assert.equal(decide(view([say(hit + '。上面这句只是个例句，这局' + claim + '。')])).audit.plan.identity, role);
  });

  test(name + '异局、假设和来源不明的稿件同样限制查杀、金水和身份，不清除旧声明', () => {
    for (const what of [claim, hit, miss]) {
      for (const text of [
        source + '号当时说的是，' + what + '。', '【' + source + '号自辩】\r\n【身份声明】' + what + '。',
        source + '号\n【身份声明】' + what + '。', '这是' + source + '号的记录：\n【身份声明】' + what + '。',
        '我是在打比方，' + what + '。', '我准备假跳，' + what + '。', '【行动计划】' + what + '。',
        what + '，不过这是上一盘的事。', what + '，仅当我们还在模拟发言时才成立。', what + '，我装的。',
      ]) {
        for (const model of [undefined, classify]) {
          const table = readTable(view([previous, say(text)]), model);
          for (const t of [table, citationTable(table.confirmed ?? table)]) {
            assert.deepEqual(t.claims, { 3: 'VILLAGER' }, text);
            assert.deepEqual(t.signals, [], text);
          }
        }
      }
    }
  });

  test(name + '本人回应、真实更正和受条件限制的撤回各自按原句生效', () => {
    for (const text of [source + '号，' + claim + '。', '我回应' + source + '号：' + claim + '。',
      '我不是在打比方，' + claim + '。', claim + '，如果有人想对跳就现在说。',
      claim + '。我撤回' + name + '身份，只限于刚才的假设。']) {
      assert.deepEqual(decide(view([say(text)])).audit.plan.rivals, [3], text);
    }
    const corrected = say(quote + '\n说回本局，我更正：' + miss + '。');
    for (const run of [decide, merged]) {
      const { action, audit } = run(view([say(hit + '。', 1), corrected]));
      assert.deepEqual(audit.evidence.signals.map(s => [s.kind, s.target]), [['checkGood', selfSeat]]);
      assert.equal(audit.plan.identity, undefined);
      assert.doesNotMatch(action.speech, /对跳|报我查杀|解药|守护/u);
    }
  });
}
