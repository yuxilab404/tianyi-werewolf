import test from 'node:test';
import assert from 'node:assert/strict';
import { loadPlayer, rules } from '../adapters/dsh/local-model.mjs';
import { checkLoadout, loadoutDigest } from '../adapters/dsh/loadout.mjs';
import { standardTwelve } from '../core/board.mjs';

test('受管席核对两板实际版本，未配置的免费检出仍可独立运行', () => {
  assert.equal(checkLoadout(rules), rules);
  const expected = loadoutDigest(rules);
  assert.equal(checkLoadout(loadPlayer({}), expected), rules);
  for (const bad of ['', 'invalid', 'a'.repeat(64)]) {
    assert.throws(() => checkLoadout(rules, bad), /LOADOUT_MISMATCH/);
  }
  const shared = loadPlayer({ TIANYI_TWELVE_COORDINATION: 'shared-v1' });
  assert.throws(() => checkLoadout(shared, expected), /LOADOUT_MISMATCH/);
  for (const key of ['semanticVersion', 'tableVersion', 'evidenceVersion', 'claimVersion',
    'semanticScope', 'pairVersion', 'coordinationVersion']) {
    for (const twelve of [true, false]) {
      const changed = { forBoard: counts => ({ versions: {
        ...rules.forBoard(counts).versions, ...(twelve === (counts === standardTwelve) && { [key]: 'fixture' }),
      } }) };
      assert.notEqual(loadoutDigest(changed), expected);
    }
  }
});
