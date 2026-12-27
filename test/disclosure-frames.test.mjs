import assert from 'node:assert/strict';
import test from 'node:test';
import { seatsFor, standardEight, standardTwelve } from '../core/board.mjs';
import { citationTable } from '../core/citations.mjs';
import { createDecider, decide, versions, twelveVersions } from '../core/engine.mjs';
import { readTable } from '../core/evidence.mjs';

// 故意给每处命中高分，检验模型不能替跟读和假设补上公开许可。
const classify = ({ text }) => [...text.matchAll(/([1-9]\d*)号(查杀|金水)/gu)].map(m => ({
  kind: m[2] === '查杀' ? 'wolf' : 'good', target: +m[1], score: .99, anchor: [m.index, m.index + m[1].length],
}));

for (const [counts, role, selfSeat, version] of [
  [standardEight, 'WITCH', 8, versions], [standardTwelve, 'GUARD', 11, twelveVersions],
]) {
  const view = text => ({
    counts, role, selfSeat, alive: seatsFor(counts), phase: 'day', day: 3, round: 1, sheriffSeat: null,
    events: [{ type: 'speech', day: 3, round: 1, seat: 3, text }],
    options: [{ actionType: 'DAY_SPEAK', targets: [] }], limits: { speech: 300 },
    privateInfo: role === 'WITCH' ? { potions: [{ day: 1, seat: 5, kind: 'save' }] } : { guards: [{ day: 1, seat: 5 }] },
  });
  const model = createDecider({ ...version, classify, semanticVersion: 'synthetic-framing' });
  const hit = '第1夜我验' + selfSeat + '号查杀。';
  const claim = '我是预言家。';
  const cancel = '我撤销对' + selfSeat + '号的查杀。';
  const read = text => citationTable(readTable(view(text)));
  function disclosure(text, expected) {
    for (const run of [decide, model]) {
      const { action, audit } = run(view(text));
      assert.equal(audit.plan.identity, expected ? role : undefined, text);
      if (expected) assert.match(action.speech, /解药救了5号|守护了5号/u, text);
      else {
        assert.equal(audit.plan.potions, undefined, text);
        assert.equal(audit.plan.guards, undefined, text);
        assert.doesNotMatch(action.speech, /报我查杀|守卫|女巫|守护|解药|用药记录/u, text);
      }
    }
  }

  for (const lead of ['请跟我念：', '如果2号不改票，']) {
    test(role + ' 不因“' + lead + '”中的连续报验公开身份和技能', () => {
      const text = lead + claim + hit + '这几位本轮都还没开口。';
      disclosure(text, false);
      const table = readTable(view(text));
      const copy = structuredClone(table);
      assert.deepEqual(citationTable(table).signals, []);
      assert.deepEqual(table, copy);
      assert.ok(table.signals.some(s => s.kind === 'checkWolf' && s.target === selfSeat));
      for (const line of ['我拿的是预言家。', claim + '第二夜我验4号金水。', claim + '各位，',
        '我是预言家，第二夜我验4号金水。', claim + '第二夜，我验4号金水。']) {
        const example = lead + line + hit;
        assert.deepEqual(read(example).signals, [], example);
        disclosure(example, false);
      }
    });

    test(role + ' 保留本人重报、改票和撤回，未获准的重复不能恢复已撤查杀', () => {
      const example = lead + claim + hit;
      for (const text of [example + '说回我本人，' + hit, lead + claim + '本局' + hit,
        lead + claim + '说回本局，我正式重申' + hit, example + '我投6号。' + hit]) disclosure(text, true);
      assert.deepEqual(read(example + '我投6号。').announced, { 3: 6 });
      disclosure(hit + cancel + example, false);
      disclosure(example + '说回我本人，' + hit + cancel, false);
      disclosure(hit + lead + claim + '第二夜我验4号金水。我撤回首夜的查验。', false);
    });
  }

  test(role + ' 朗读动词带稿件、语气或来源时仍须确认身份和查验由本人认领', () => {
    const card = '我是' + (role === 'WITCH' ? '女巫' : '守卫') + '。';
    for (const intro of ['我照读6号的留言。', '我来试读这段台词：', '轮到我复读发言稿了。', '我给大家演一遍发言的语气。',
      '我把这份稿子念一遍。', '以下是别人的两句话：']) {
      for (const statement of [card, claim + hit]) disclosure(intro + statement, false);
    }
    for (const intro of ['不要跟读台词。', '我拒绝模仿。', '你们的发言稿很好。',
      '他复读了别人的留言。', '我读过你的发言。', '我演过这段台词。', '我照读4号原话并反对他的发言。']) {
      disclosure(intro + hit, true);
    }
    disclosure('我跟读一下他的台词。说回本局，' + hit, true);
  });

  test(role + ' 只有转述来源时连续报验仍属引文，后置的局次和跟读限制紧前主张', () => {
    const card = '我拿的是' + (role === 'WITCH' ? '女巫' : '守卫') + '。';
    for (const text of [card + '我说的是上局。', hit + '我刚才讲的是上一盘。', hit + '我只是跟读。',
      hit + '我只是在试读而已。', '给大家做个示范：' + hit, '我转述6号的话。' + hit,
      '我来转述一下别人的话。' + hit, '我来给大家做个示范：' + hit, hit + '我只是跟读了一遍。',
      '我复述6号的发言。' + claim + '第二夜我验4号金水。' + hit,
      '我转述6号的话。我拿的是预言家。各位，第1夜，我验' + selfSeat + '号查杀。']) {
      assert.deepEqual(read(text).claims, {}, text);
      assert.deepEqual(read(text).signals, [], text);
      disclosure(text, false);
    }
    for (const text of [hit + '6号说的是上局。', hit + '我没有跟读。', hit + '我只是跟读吗？',
      '我转述6号说他投2号。' + hit, '我转述6号的话。我正式重申' + hit, '请别跟读别人的话。' + hit,
      card + '我说的是上局。说回本局，' + card, hit + '我只是跟读。本局' + hit]) disclosure(text, true);
    const other = '第二夜我验4号金水。';
    assert.deepEqual(read(hit + '我准备跟读。' + other).signals.map(s => s.target), [selfSeat]);
    assert.deepEqual(read(hit + '我只是跟读。' + other).signals.map(s => s.target), [4]);
    disclosure('我转述6号的话。' + hit + '说回本局，' + hit + cancel, false);
  });

  test(role + ' 先确定话语归属的方向和范围，再引用相邻的持牌和报验', () => {
    const card = '我拿的是' + (role === 'WITCH' ? '女巫' : '守卫') + '。';
    for (const report of [card, hit]) {
      for (const tail of ['但这是假设。', '不过刚才只是举例。', '我跟读的。', '我刚才照念的。', '这句话我只是跟读的。']) {
        disclosure(report + tail, false);
        disclosure(report + tail + '说回本局，' + report, true);
      }
      for (const lead of ['我被要求照念下面这句话：', '我被6号要求朗读：', '下面这句不是我说的。',
        '以下这段是6号说的：', '把6号的原话复述一遍。', '我把他的话转述一下。']) {
        disclosure(lead + report, false);
        disclosure(lead + claim + hit, false);
        disclosure(lead + report + '说回我本人，' + report, true);
      }
      for (const tail of ['但这不是假设。', '不过他跟读的。', '我没有跟读。', '我跟读的？']) {
        disclosure(report + tail, true);
      }
      disclosure('我拒绝照念下面这句话。' + report, true);
    }
    disclosure('下面这句是我说的。' + hit, true);
    disclosure('我把6号的原话复述给他听了。' + hit, true);
    disclosure(hit + '下面这句不是我说的。第二夜我验4号金水。', true);
    for (const lead of ['我被要求照念下面两句话：', '下面两句不是我说的。', '以下两句是6号说的：']) {
      disclosure(lead + '我投6号。' + hit, false);
      disclosure(lead + '我投6号。我还没听完。' + hit, true);
    }
    disclosure('我被要求照念下面一句话：我投6号。' + hit, true);
    disclosure(hit + '把6号的原话复述一遍。' + claim + cancel, false);
  });

  test(role + ' 否定跟读和回指不会让本人的明确撤销失效', () => {
    for (const phrase of ['请别跟读这两句。', '请别重复这句话。', '请勿跟读这句话。', '请停止复读那句话。',
      '请跟读上一句话。', '请勿复读这句话。', '请跟读刚才那句话。']) {
      const line = hit + phrase + cancel;
      disclosure(line, false);
      assert.deepEqual(read(line).signals, [], line);
      disclosure(phrase + claim + hit, true);
    }
  });

  test(role + ' 转述材料有宾语也先核对回指，另起引文不反向撤销本人报验', () => {
    const card = '我是' + (role === 'WITCH' ? '女巫' : '守卫') + '。';
    for (const tail of ['我只是转述6号的话，不是我自己说的。', '我只是复述6号的原话，别误会。',
      '我刚才引用6号的发言，不代表我的立场。', '我只是把6号的原话复述一遍。']) {
      disclosure(hit + tail, false);
      disclosure(card + tail, false);
    }
    for (const lead of ['我引用一下，6号的原话是', '这两句是6号说的：', '我转述一下，6号说：']) {
      disclosure('我正式重申首夜验' + selfSeat + '号查杀。' + lead + '“我投5号。我不站边。”', true);
    }
  });

  test(role + ' 回指上一句没有给随后的独立查验指定来源', () => {
    for (const intro of ['请重复上一句话。', '请勿重复我刚才的话。', '请跟读那句话。']) {
      disclosure(intro + claim + hit, true);
    }
  });

  test(role + ' 明示两句时疑问和非身份句也算一句，超出部分另行判断', () => {
    const request = '请你跟读两句：';
    for (const sentence of ['第二夜我验6号金水。', '我是预言家？', '我投5号。', '你为什么改票？']) {
      disclosure(request + sentence + hit, false);
      disclosure(request + sentence + '我投4号。' + hit, true);
      disclosure(request + sentence + '说回我本人，' + hit, true);
    }
  });

  test(role + ' 明确重申可省略逗号，仍尊重已指定的跟读句数', () => {
    for (const verb of ['我本人现在正式确认', '我正式重申', '我正式追认']) {
      for (const pause of ['', '，']) {
        const report = verb + pause + '首夜验' + selfSeat + '号查杀。';
        for (const lead of ['请跟我念：', '如果2号不改票，']) disclosure(lead + claim + report, true);
        disclosure('请跟我念两句：' + claim + report, false);
      }
    }
  });

  test(role + ' 未出现查验用语也要检查身份自述的跟读范围', () => {
    const claims = text => read(text).statements.filter(s => s.kind === 'claim');
    assert.equal(claims('请跟读两句：我投3号。我是女巫。').length, 0);
    assert.equal(claims('请跟读一句：我投3号。我是女巫。').length, 1);
  });

  test(role + ' 称呼和附加语不解除指令或条件，明确重开本人话题则结束', () => {
    for (const intro of ['请跟我念：', '如果2号不改票，']) {
      for (const body of ['首先，' + claim, claim + '首先，', '各位，先听完，' + claim, claim + '第二夜我验4号金水。然后，']) {
        disclosure(intro + body + hit, false);
        disclosure(intro + body + '说回我本人，' + hit, true);
      }
      disclosure(intro + claim + '我正式重申，' + hit, true);
    }
  });

  test(role + ' 限定句数只覆盖指定的正文，连续引述内的多夜查验共用来源', () => {
    for (const intro of ['请跟我念两句：', '请跟我念这段话：', '麻烦你跟读以下两句：']) {
      disclosure(intro + claim + hit, false);
    }
    for (const intro of ['请跟我念一句：' + claim, '请跟我念两句：' + claim + '第二夜我验4号金水。',
      '请你复述两句：' + claim + '第二夜我验4号金水。',
      '6号说了两句：我投2号。' + claim, '6号说了两句：' + claim + '第二夜我验4号金水。']) {
      disclosure(intro + hit, true);
    }
    for (const intro of ['请跟我念：', '6号说：', '我举个例：', '请你复述：']) {
      disclosure(intro + claim + '第二夜我验4号金水。' + hit, false);
    }
  });

  test(role + ' 明确结束的转述和无关条件不限制本人另起的查杀', () => {
    for (const intro of ['6号说他是预言家。', '6号说：“我是预言家。”', '请跟我念：“我是预言家。”',
      '如果2号不改票，我投6号。', '如果2号不改票，我是预言家？', '请不要跟读。',
      '请别跟读，我是预言家。', '你先别重复，我是预言家。', '我对6号说：我是预言家。']) {
      disclosure(intro + hit, true);
    }
    for (const cue of ['请你跟着我重复一遍：', '照着念，', '麻烦跟读：', '2号不改票的话，', '假如']) {
      disclosure(cue + claim + hit, false);
    }
  });
}
