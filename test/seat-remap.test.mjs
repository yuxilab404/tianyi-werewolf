import assert from 'node:assert/strict';
import test from 'node:test';
import { standardTwelve, twelveSeats } from '../core/board.mjs';
import { createDecider, twelveVersions } from '../core/engine.mjs';
import { remapSeats } from '../core/seat-remap.mjs';
import { observations } from '../core/understanding.mjs';

// 只认几个固定句式的八人模型，用来核对席号、位置和来源有没有换对。
function eight(log = []) {
  const classify = speech => {
    log.push(speech);
    const { text, seat } = speech;
    const hits = [];
    const add = (kind, target, m, extra) => hits.push({ kind, target, score: .9, anchor: [m.index, m.index + m[0].length], ...extra });
    for (const m of text.matchAll(/我是猎人|猎人在此/g)) add('HUNTER', 0, m);
    for (const m of text.matchAll(/怀疑(\d+)号/g)) add('suspect', +m[1], m);
    for (const m of text.matchAll(/(\d+)号要投(\d+)号/g)) {
      if (+m[1] !== seat) add('reported', +m[2], m, { owner: +m[1], owners: [[+m[1], +m[2]]] });
    }
    assert.ok(hits.every(h => h.target <= 8));
    return hits;
  };
  return Object.assign(classify, { boardSize: 8 });
}
const listen = (text, seat = 12, log) => remapSeats(eight(log))({ seat, text, lastWord: false });
const said = (hits, text) => hits.map(h => [h.kind, h.target, text.slice(...h.anchor)]);

test('十至十二号换成八人席号听完后，席号、原文位置和转述来源都还原', () => {
  const text = '我怀疑11号，10号要投9号。';
  const log = [];
  const hits = listen(text, 12, log);
  assert.deepEqual(said(hits, text), [['suspect', 11, '怀疑11号'], ['reported', 9, '10号要投9号']]);
  assert.equal(hits[1].owner, 10);
  assert.deepEqual(hits[1].owners, [[10, 9]]);
  assert.doesNotMatch(log[0].text, /9|1\d/);
  assert.ok(log[0].seat <= 8);
  observations(hits, { seat: 12, text }, 12);
});

test('提到的席位超过八个时分批听，发言者始终在场，放不下的席位不冒充别人', () => {
  const text = twelveSeats.filter(s => s !== 6).map(s => `怀疑${s}号`).join('，');
  const log = [];
  const hits = listen(text, 6, log);
  assert.deepEqual(hits.map(h => h.target).sort((a, b) => a - b), twelveSeats.filter(s => s !== 6));
  assert.equal(log.length, 2);
  assert.match(log[0].text, /怀疑某号/);
  for (const h of hits) assert.equal(text.slice(...h.anchor), `怀疑${h.target}号`);
});

test('守卫借猎人的句式识别，猎人和守卫不会互相顶替', () => {
  const claims = text => listen(text).filter(h => !h.target).map(h => h.kind);
  assert.deepEqual(claims('我是守卫。'), ['GUARD']);
  assert.deepEqual(claims('我是猎人。'), ['HUNTER']);
  assert.deepEqual(claims('我是猎人，守卫自己藏好。'), ['HUNTER']);
  assert.deepEqual(claims('守卫自己藏好。'), []);
});

test('只接受八人模型，发言者席号越界时拒绝', () => {
  for (const f of [undefined, () => [], Object.assign(() => [], { boardSize: 12 })]) {
    assert.throws(() => remapSeats(f), /INVALID_TWELVE_MODEL/);
  }
  assert.throws(() => listen('过。', 13), /INVALID_SPEECH/);
});

test('换席号的结果可直接用于十二人决策', () => {
  const decide = createDecider({ ...twelveVersions, semanticVersion: 'fixture', classify: remapSeats(eight()) });
  const { audit } = decide({
    day: 1, selfSeat: 2, role: 'VILLAGER', alive: twelveSeats, counts: standardTwelve, phase: 'day', round: 1, pk: false,
    sheriffSeat: null, events: [{ type: 'speech', seat: 11, day: 1, round: 1, text: '我是守卫，怀疑10号。' }],
    options: [{ actionType: 'DAY_VOTE', targets: twelveSeats.filter(s => s !== 2) }], limits: { voteReason: 120 }, prior: [],
    privateInfo: { teammates: [], checks: [], victim: null, proposal: null },
  });
  assert.equal(audit.evidence.claims[11], 'GUARD');
  assert.ok(audit.evidence.signals.some(s => s.actor === 11 && s.target === 10 && s.kind === 'suspect'));
});
