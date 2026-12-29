import assert from 'node:assert/strict';
import { runTwelveArena } from './twelve-arena.mjs';
import { createTwelvePressure } from './twelve-council.mjs';
import { score } from './twelve-council-probe.mjs';

for (let i = 0; i < 160; i++) {
  const seed = 6793101 + i, behaviorSeed = (280219 + 103 * i) >>> 0;
  let deck;
  for (const distancing of [false, true]) for (const seats of [0, 6, 12]) {
    for (const omit of distancing && seats ? [undefined, 'noHistory'] : [undefined]) {
      const variant = (distancing ? 'adaptive' : 'mixed') + seats + (omit ? 'off' : '');
      const opponentFactory = () => createTwelvePressure(behaviorSeed, { seats, distancing, omit });
      const game = runTwelveArena({ seed, behaviorSeed, decider: opponentFactory(), opponentFactory });
      deck ??= game.roles;
      assert.deepEqual(game.roles, deck);
      console.log(JSON.stringify({ i, variant, deck: Object.values(deck).join('/'), ...score(game) }));
    }
  }
}
