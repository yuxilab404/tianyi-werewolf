import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createVoteEstimator } from '../core/ballot-forecast.mjs';
import { evaluateFirstBallots } from '../evaluation/first-ballot.mjs';

// 只接收 Python 校验过的整局数组，终端只写汇总和模型版本。
try {
  const [encoder, forecast, choice] = process.argv.slice(2);
  const model = readFileSync(forecast);
  const estimate = createVoteEstimator(JSON.parse(model.toString('utf8')), readFileSync(encoder));
  const games = JSON.parse(readFileSync(0, 'utf8'));
  if (!['allow', 'forbid'].includes(choice)) throw new Error();
  const stats = evaluateFirstBallots(games, estimate, { allowAbstain: choice === 'allow' });
  console.log(JSON.stringify({ ...stats, encoderSha256: estimate.cnnSha256,
    modelSha256: createHash('sha256').update(model).digest('hex') }));
} catch {
  console.error('请核对首投模型、配套编码器与评测输入');
  process.exitCode = 1;
}
