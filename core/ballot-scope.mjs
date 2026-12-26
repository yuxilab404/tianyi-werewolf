// 同一段白天发言可能回顾竞选，再给出放逐票向。票种只约束投票相关的主张。
const election = /警徽|警选|选警长?|(?:警长)?竞选(?:警长)?|警上|警下|上警|退选|警长(?:票|投票|选举|首投|复投|重投)/u;
const exile = /放逐|公投|出局票|白天票|(?:白天|日间)(?:的)?(?:投票|我投)/u;
const award = /(?:投|评选?|选)MVP|MVP(?:的?票|投票|评选)|^MVP$/iu;

export function ballotTopic(text) {
  if (award.test(text)) return 'unknown';
  if (election.test(text)) return exile.test(text) ? 'unknown' : 'sheriff';
  if (exile.test(text)) return 'exile';
}

// 提及竞选不等于在问竞选票。跨分句只传递独立的票种短语，不能把完整叙述当作状语。
// 解析次序为日期的连接成分、票种、名词中心语和时间后缀。日期和轮次由调用方解析。
const phase = new RegExp('^(?:' + election.source + '|' + exile.source + ')', 'u');
// 事件名词可以直接充当状语，也可以带指示词、量词或时段中心语。
const period = /^的?(?:[这那](?:一?[轮次场]|会儿?)|[这那]?(?:时候?|阶段|期间))$/;
export function ballotQualifier(text) {
  const phrase = text.replace(/^的/, '');
  const match = phrase.match(phase);
  if (!match) return false;
  const tail = phrase.slice(match[0].length).replace(/^的?投?票/, '');
  return !tail || period.test(tail);
}

// 只读明示票种，只有末尾单独的票种说明可以回指前面的投法。
// “我投甲，警徽票，我投乙”中间的标记只管乙，“我投甲，说的是警徽票”则回指甲。
export function ballotCues(clauses) {
  const cues = clauses.map(ballotTopic);
  const last = cues.length - 1;
  if (cues[last] && !/[0-9]|谁|哪|弃票|撤票|退水/u.test(clauses[last]) &&
      cues.findIndex(Boolean) === last) cues.fill(cues[last]);
  return cues;
}

// 陈述在同句内延续票种。问句由提问解析器按听众、日期和投票窗口延续。
export function ballotTopics(clauses) {
  let topic;
  return ballotCues(clauses).map(cue => {
    topic = cue ?? topic;
    return topic;
  });
}

// 引语、栏目和句末均截断话题。竞选窗口的投票表态不建立日间承诺。
export function markBallots(parts, sheriff) {
  let start = 0;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i], next = parts[i + 1];
    if (sheriff) {
      part.ballot = 'sheriff';
      continue;
    }
    if (!part.end && !part.lineEnd && next?.scope === part.scope && next.field === part.field) continue;
    const sentence = parts.slice(start, i + 1);
    start = i + 1;
    const topics = ballotTopics(sentence.map(p => p.text));
    for (const [j, topic] of topics.entries()) {
      if (topic && topic !== 'exile') sentence[j].ballot = topic;
    }
  }
}

export const isExile = statement => !statement.sheriff && !statement.ballot;

// 同日可能既投了警长又参与放逐。先限定时间和轮次，再看提问的对象能否区分两张票。
// 问话里的前提不能更改实投。系统未投只说明该窗口存在，不能据此认领某个目标。
export function historyTopic(view, evidence, ref) {
  if (ref.ballot) return ref.ballot;
  const mine = rows => (rows ?? []).filter(b => b.actor === view.selfSeat);
  const exile = mine(evidence.ballots), sheriff = mine(evidence.sheriffBallots);
  for (const e of evidence.events ?? []) {
    if (e.type === 'missedVote' && e.seat === view.selfSeat && typeof e.sheriff === 'boolean' &&
        ['timeout', 'error', 'circuit'].includes(e.outcome)) (e.sheriff ? sheriff : exile).push(e);
  }
  if (!sheriff.length) return 'exile';
  const day = ref.day ?? (ref.previous ? (view.round === 2 ? view.day : view.day - 1) :
    Math.max(...[...exile, ...sheriff].map(b => b.day)));
  const select = rows => rows.filter(b => b.day === day && (!ref.round || ref.round === b.round));
  const dayVotes = select(exile), elections = select(sheriff);
  if (!elections.length) return 'exile';
  if (!dayVotes.length) return 'sheriff';
  if (!ref.ambiguous && Object.hasOwn(ref, 'target')) {
    const matches = b => b.target === ref.target;
    if (dayVotes.some(matches) !== elections.some(matches)) return dayVotes.some(matches) ? 'exile' : 'sheriff';
  }
  return 'unknown';
}

// 缺省轮次的旧版普通发言属于首投。警上与遗言不推进放逐轮次。
// 实投和系统未投都关闭该席本轮窗口，只有前者能写入公开票线。
export function exileWindow() {
  let day, round, numbered;
  const closed = new Set();
  return {
    closed,
    advance(e) {
      const ordinary = isExile(e) && !e.lastWord;
      const ballot = ordinary && (e.type === 'vote' || e.type === 'missedVote');
      const next = !ordinary ? null : e.type === 'exileRunoff' ? 2 :
        ballot || e.type === 'speech' || e.type === 'missedSpeech' ? e.round ?? 1 : null;
      const changed = day !== e.day || next != null && round != null && round !== next;
      if (changed) {
        closed.clear();
        round = null;
      }
      if (day !== e.day) numbered = false;
      numbered ||= next != null && (e.round != null || e.type === 'exileRunoff');
      day = e.day;
      round = next ?? round;
      if (ballot) closed.add(e.seat);
      return changed;
    },
    current(view) {
      // 未标轮次的旧视图只提供本窗口发言；任一方明示轮次后再按首投、复投隔离。
      const expected = view.round ?? (view.pk && numbered ? 2 : null);
      return day === view.day && (expected == null || round == null || expected === round);
    },
  };
}
