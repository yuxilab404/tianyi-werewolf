import assert from 'node:assert/strict';
import { isWolf } from '../core/board.mjs';
import { runTwelveArena } from './twelve-arena.mjs';
import { createTwelvePool } from './twelve-pool.mjs';
import { createTwelveCouncil } from './twelve-council.mjs';
import { score } from './twelve-council-probe.mjs';

const branches = ['mixed', 'noFollow', 'noBlast', 'noSkills', 'council', 'noExileVotes',
  'noElectionVotes', 'noHistory', 'noDeaths', 'noRivals', 'noBoth'];

for (let i = 0; i < 128; i++) {
  const seed = 9561801 + i, behaviorSeed = (506223 + 67 * i) >>> 0;
  let deck;
  for (const variant of branches) {
    const opponentFactory = () => {
      const mixed = createTwelvePool(behaviorSeed);
      const block = variant === 'noBlast' || variant === 'noSkills';
      const noFollow = variant === 'noFollow' || variant === 'noSkills';
      const decide = createTwelveCouncil(behaviorSeed, { omit: noFollow ? 'noStrikeFollow' : variant });
      return view => {
        if (!isWolf(view.role) && (variant === 'mixed' || block || noFollow)) return mixed(view);
        if (block && view.role === 'WHITE_WOLF_KING') {
          view = { ...view, options: view.options.filter(o => o.actionType !== 'WOLF_KING_EXPLODE') };
        }
        return decide(view);
      };
    };
    const game = runTwelveArena({ seed, behaviorSeed, decider: opponentFactory(), opponentFactory });
    deck ??= game.roles;
    assert.deepEqual(game.roles, deck);
    console.log(JSON.stringify({ i, variant, deck: Object.values(deck).join('/'), ...score(game) }));
  }
}
