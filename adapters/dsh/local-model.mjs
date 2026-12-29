import { createHash } from 'node:crypto';
import { readVerified } from './verified.mjs';
import { loadEvidence } from './speech-evidence.mjs';
import { wrapStatement } from './statement.mjs';
import { isAbsolute } from 'node:path';
import { eightSeats, isEight, isTwelve, twelveSeats } from '../../core/board.mjs';
import { createPairWeight } from '../../core/pair-weight.mjs';
import { createPairDecider } from '../../core/pair-decision.mjs';
import { createEnsemble, formats } from '../../core/ensemble.mjs';
import { createClassifier } from '../../core/cnn.mjs';
import { createSequence } from '../../core/sequence.mjs';
import { splitClaims } from '../../core/split-claims.mjs';
import { remapSeats } from '../../core/seat-remap.mjs';
import { createTableModel } from '../../core/table-model.mjs';
import { createDecider, decide, isSemanticScope, versions, twelveVersions } from '../../core/engine.mjs';

const eightRules = Object.freeze({ versions, decide });
const twelveRules = Object.freeze({ versions: twelveVersions, decide });

function select(eight, twelve) {
  const forBoard = counts => {
    if (counts === undefined || isEight(counts)) return eight;
    if (isTwelve(counts)) return twelve;
    throw new Error('UNKNOWN_BOARD');
  };
  return Object.freeze({ versions: eight.versions, forBoard, decide: view => forBoard(view.counts).decide(view) });
}

export const rules = select(eightRules, twelveRules);
export { readVerified };

// 同一段发言在后续回合还会用到。只按内容摘要保留最近的估计，不留原文，换局后自然淘汰。
export function remember(classify, limit = 128) {
  const recent = new Map();
  return Object.assign(speech => {
    const { seat, text, lastWord } = speech;
    const key = createHash('sha256').update(JSON.stringify([seat, text, !!lastWord])).digest('base64');
    const result = recent.get(key) ?? classify(speech);
    recent.delete(key);
    recent.set(key, result);
    if (recent.size > limit) recent.delete(recent.keys().next().value);
    return structuredClone(result);
  }, { boardSize: classify.boardSize, ...(classify.voteSource && { voteSource: classify.voteSource }) });
}

export function loadClassifier(env, size) {
  const { TIANYI_SEMANTIC_FILE: file, TIANYI_SEMANTIC_SHA256: sha } = env;
  if (file === undefined && sha === undefined) return null;
  if (typeof file !== 'string' || !isAbsolute(file) || typeof sha !== 'string' || !/^[0-9a-f]{64}$/.test(sha)) {
    throw new Error('SEMANTIC_CONFIG');
  }
  return readVerified(file, sha, 16 * 1024 * 1024, (data, length) => {
    if (data?.boardSize !== size) throw new Error();
    const ensemble = formats.includes(data.format);
    if (!ensemble && length > 8 * 1024 * 1024) throw new Error();
    const classify = ensemble ? createEnsemble(data) : createClassifier(data);
    return { classify: remember(classify), semanticVersion: data.format + ':' + sha };
  }, 'INVALID_SEMANTIC_MODEL');
}

function loadTable(env, size) {
  const prefix = size === eightSeats.length ? 'TIANYI_EIGHT_TABLE' : 'TIANYI_TWELVE_TABLE';
  const file = env[prefix + '_FILE'], sha = env[prefix + '_SHA256'];
  if (file === undefined && sha === undefined) return;
  if (typeof file !== 'string' || !isAbsolute(file) ||
      typeof sha !== 'string' || !/^[0-9a-f]{64}$/.test(sha)) throw new Error('TABLE_CONFIG');
  const tableModel = readVerified(file, sha, 2 * 1024 * 1024, data => createTableModel(data, size), 'INVALID_TABLE_MODEL');
  return { tableModel, tableVersion: 'seat-table-v1:' + sha };
}

function loadEight(env, model) {
  const evidence = loadEvidence(env, eightSeats.length);
  const table = loadTable(env, eightSeats.length);
  const { TIANYI_PAIR_FILE: file, TIANYI_PAIR_SHA256: sha } = env;
  if (file !== undefined || sha !== undefined) {
    if (!model || evidence || table || env.TIANYI_EIGHT_STATEMENT_FILE !== undefined ||
        env.TIANYI_EIGHT_STATEMENT_SHA256 !== undefined || typeof file !== 'string' || !isAbsolute(file) ||
        typeof sha !== 'string' || !/^[0-9a-f]{64}$/.test(sha)) throw new Error('PAIR_CONFIG');
    return readVerified(file, sha, 256 * 1024, data => {
      if (data?.semanticVersion !== model.semanticVersion) throw new Error();
      const estimate = createPairWeight(data);
      const selected = Object.freeze({ ...versions, semanticVersion: model.semanticVersion,
        pairVersion: data.version + ':' + sha });
      return Object.freeze({ versions: selected, decide: createPairDecider(selected, model.classify, estimate) });
    }, 'INVALID_PAIR_MODEL');
  }
  const { classify, semanticVersion, prepare } = wrapStatement(env, eightSeats.length, model, evidence?.prepare);
  if (!model && !evidence && !table) return eightRules;
  const selected = Object.freeze({ ...versions, ...(semanticVersion && { semanticVersion }),
    ...(table && { tableVersion: table.tableVersion }),
    ...(evidence && { evidenceVersion: evidence.evidenceVersion }) });
  return Object.freeze({ versions: selected, prepare,
    decide: createDecider({ ...selected, classify, ...table, ...evidence }) });
}

// 没有十二人专用权重时，借用八人组合模型换席号来听。只对实测过的第三版开放，其余版本仍走规则。
function borrowEight(model) {
  if (!model?.semanticVersion.startsWith('seat-ensemble-v3:')) return {};
  return { classify: remember(remapSeats(model.classify)), semanticVersion: 'seat-remap-v1:' + model.semanticVersion };
}

function loadTwelveSpeech(env, model) {
  const { TIANYI_TWELVE_CNN_FILE: cnn, TIANYI_TWELVE_CNN_SHA256: a,
    TIANYI_TWELVE_SEQUENCE_FILE: sequence, TIANYI_TWELVE_SEQUENCE_SHA256: b } = env;
  if ([cnn, a, sequence, b].every(v => v === undefined)) return borrowEight(model);
  if (![cnn, sequence].every(v => typeof v === 'string' && isAbsolute(v)) ||
      ![a, b].every(v => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v))) throw new Error('TWELVE_CONFIG');
  const load = (file, sha, format, create) => readVerified(file, sha, 8 * 1024 * 1024, data => {
    if (data?.format !== format || data.boardSize !== twelveSeats.length) throw new Error();
    return create(data);
  }, 'INVALID_TWELVE_MODEL');
  return { classify: remember(splitClaims(load(cnn, a, 'seat-cnn-v2', createClassifier),
    load(sequence, b, 'seat-bilstm-v2', createSequence))), semanticVersion: 'twelve-split-v1:' + a + ':' + b };
}

function loadTwelve(env, eight) {
  const coordinationVersion = env.TIANYI_TWELVE_COORDINATION;
  if (coordinationVersion !== undefined && coordinationVersion !== 'shared-v1') throw new Error('TWELVE_COORDINATION_CONFIG');
  const model = loadTwelveSpeech(env, eight);
  const semanticScope = env.TIANYI_TWELVE_SEMANTIC_SCOPE;
  if (semanticScope !== undefined && (env.TIANYI_TWELVE_CNN_FILE === undefined || !isSemanticScope(semanticScope))) throw new Error('TWELVE_SCOPE_CONFIG');
  const table = loadTable(env, twelveSeats.length);
  const evidence = loadEvidence(env, twelveSeats.length);
  const { classify, semanticVersion, prepare } = wrapStatement(env, twelveSeats.length, model, evidence?.prepare);
  if (!classify && !table && !evidence && !coordinationVersion) return twelveRules;
  const selected = Object.freeze({ ...twelveVersions, ...(semanticVersion && { semanticVersion }),
    ...(semanticScope && { semanticScope }),
    ...(coordinationVersion && { coordinationVersion }),
    ...(evidence?.claimVersion && { claimVersion: evidence.claimVersion }),
    ...(classify?.voteSource === 'rules' && { algorithmVersion: twelveVersions.algorithmVersion + '-rule-votes' }),
    ...(table && { tableVersion: table.tableVersion }),
    ...(evidence && { evidenceVersion: evidence.evidenceVersion }) });
  return Object.freeze({ versions: selected, prepare,
    decide: createDecider({ ...selected, classify, ...table, ...evidence }) });
}

export function loadPlayer(env) {
  // 两种板型共用同一份八人权重，不重复占内存。
  const model = loadClassifier(env, eightSeats.length);
  const eight = loadEight(env, model);
  const twelve = loadTwelve(env, model);
  return eight === eightRules && twelve === twelveRules ? rules : select(eight, twelve);
}
