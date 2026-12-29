import { wolfMajority } from '../core/wolf-majority.mjs';
import { rankCandidates } from '../core/candidates.mjs';

export function rankWolfMajority(candidates, view) {
  const ordered = rankCandidates(candidates, view);
  return wolfMajority(ordered, view)?.alternatives ?? ordered;
}
