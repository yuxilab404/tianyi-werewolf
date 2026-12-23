import { speechTokens } from './seat-text.mjs';

// 关系分类器只接收公开发言及已经由调用者核验来源的模型数据。
// 数值格式为 [格式版本, 训练人数, 目标模型组, 来源模型组]。
const targets = ['reported', 'vote', 'lean', 'conditional', 'denied'];
const roles = {
  actor: /我|本人|自己/g,
  verb: /投|票|归|出|推|挂|冲|放逐|抬|走|选/g,
  cast: /投|票|归|挂|放逐/g,
  order: /大家|都|全|一起|跟|建议|请|让|听|带/g,
  soft: /倾向|暂|先|偏|优先|想|想法|考虑|打算|可能|大概|首选|目前|更|犹豫|备选/g,
  final: /确定|定|就|直接|决定|坚持|必|锁|死|不改|明确/g,
  cond: /如|要是|除非|才|就|若|否则|再|一旦|只要|除|看|的话|不给|不然|前提/g,
  neg: /不|没|别|未|拒|否|绝|无/g,
  past: /昨天|上轮|之前|当时|前面|第一天|刚才|本来|曾|先前|历史|了|过/g,
  report: /说|讲|表示|喊|提|明确|提到|发言|表态|声称|原话|称|指出|转述/g,
  change: /改|换|撤|转|变/g,
  coor: /和|跟|一起|也|都|与|及|、/g,
  quote: /[“”「」『』‘’"]/g,
  question: /[？?]|吗|为何|为什么|怎么|是不是|谁/g,
  group: /人|一起|几|两|三个|四个|皆|全|都|分别|同时/g,
  pronoun: /他|她|你|大家|自己|这位|那位/g,
  other: /查|验|毒|救|枪|刀|守|狼|金水|警|预|猎|巫/g,
};
const roleNames = Object.keys(roles);

// 与离线导出使用相同的特征编号。特征名不随权重交付。
function featureId(key) {
  let x = 2166136261, y = 5381;
  for (let i = 0; i < key.length; i++) {
    const c = key.charCodeAt(i);
    x = Math.imul(x ^ c, 16777619);
    y = (y * 33 ^ c) & 0x1fffff;
  }
  return y * 4294967296 + (x >>> 0);
}

function check(ok) {
  if (!ok) throw new TypeError('关系模型格式、形状、数值或适用人数不匹配');
}

function vector(a, n) {
  check(Array.isArray(a) && a.length === n && Array.from(a).every(x => Number.isFinite(x) && Number.isFinite(Math.fround(x))));
  return Float64Array.from(a);
}

function tree(raw, width) {
  check(Array.isArray(raw) && raw.length > 0 && raw.length % 4 === 0);
  const data = vector(raw, raw.length);
  // 每个节点四个数。要求子节点下标严格递增，避免无效树在推理时循环。
  for (let i = 0; i < data.length; i += 4) {
    const id = data[i];
    if (id === -1) continue;
    check(Number.isInteger(id) && id >= 0 && id < width);
    for (const child of [data[i+2], data[i+3]]) {
      check(Number.isInteger(child) && child > i/4 && child < data.length/4);
    }
  }
  return data;
}

function group(input, labels) {
  check(Array.isArray(input) && input.length === 3);
  const [ids, scales, classifiers] = input;
  check(Array.isArray(ids) && ids.length && ids.every(v => Number.isSafeInteger(v) && v >= 0));
  const index = new Map(ids.map((v, i) => [v, i]));
  check(index.size === ids.length);
  const inv = vector(scales, ids.length);
  check(inv.every(x => Math.fround(x) > 0));
  check(Array.isArray(classifiers) && classifiers.length === labels.length);
  const heads = classifiers.map((head, j) => {
    check(Array.isArray(head) && head.length === 5);
    const [cut, blend, bias, weights, forest] = head;
    check([cut, blend].every(v => Number.isFinite(v) && v >= 0 && v <= 1) && Number.isFinite(bias) && Number.isFinite(Math.fround(bias)));
    check(Array.isArray(forest) && forest.length > 0);
    return { kind: labels[j], cut, blend, bias, coef: vector(weights, ids.length),
      trees: forest.map(v => tree(v, ids.length)) };
  });
  const dense = new Float32Array(ids.length);
  return { heads, score(features) {
    const used = [];
    try {
      for (const [name, v] of features) {
        const pos = index.get(featureId(name));
        if (pos !== undefined && v !== 0) {
          dense[pos] = v;
          used.push(pos);
        }
      }
      used.sort((a,b) => a-b);
      const sigmoid = x => 1 / (1 + Math.exp(-x));
      return heads.map(({trees, coef, bias, blend}) => {
        let forest = 0, linear = 0;
        for (const nodes of trees) {
          let i = 0;
          while (nodes[i] !== -1) {
            i = nodes[i + (dense[nodes[i]] <= nodes[i+1] ? 2 : 3)] * 4;
          }
          forest += nodes[i+1];
        }
        for (const p of used) {
          const x = Math.fround(dense[p] * inv[p]);
          check(Number.isFinite(x));
          linear += x * coef[p];
        }
        const score = (1 - blend) * sigmoid(forest) + blend * sigmoid(linear + bias);
        check(Number.isFinite(score));
        return score;
      });
    } finally {
      for (const p of used) dense[p] = 0;
    }
  }};
}

function lower(a, value) {
  let l = 0, r = a.length;
  while (l < r) {
    const mid = (l+r) >>> 1;
    if (a[mid] < value) l = mid + 1;
    else r = mid;
  }
  return l;
}

function bounds(a, i, n) {
  const j = lower(a, i);
  return [j ? a[j-1]+1 : 0, a[j] ?? n];
}

function segment(text, count) {
  const groups = [], mentions = [], chars = [];
  const seats = speechTokens(text, count).filter(token => token.target);
  let cursor = 0;
  function append(stop) {
    for (const c of text.slice(cursor, stop)) {
      chars.push(/[０-９]/.test(c) ? String.fromCharCode(c.charCodeAt(0) - 0xfee0) : c);
    }
  }
  for (const { target: seat, start, end } of seats) {
    append(start);
    const i = chars.length;
    chars.push(String(seat));
    cursor = end;
    const span = [start, end + Number(text[end] === '号')];
    const prev = mentions.at(-1);
    if (!prev || chars.slice(prev.i+1,i).some(c => !'号號、和与及跟还有以及/ ,，+&或加'.includes(c))) groups.push([]);
    const mention = {i, seat, span};
    groups.at(-1).push(mention);
    mentions.push(mention);
  }
  append(text.length);
  // 一个席号只占一个位置，其他字符按码点计算距离。返回位置使用原文 UTF-16。
  const scanned = chars.map(c => c.length === 1 ? c : '\ufffd').join('');
  const marks = {};
  for (const k of roleNames) marks[k] = Array.from(scanned.matchAll(roles[k]), m => m.index);
  marks.num = mentions.map(m => m.i);
  marks.stop = Array.from(scanned.matchAll(/[。！？!?；;\n]/g), m => m.index);
  marks.partial = Array.from(scanned.matchAll(/[。！？!?；;\n，,:：]/g), m => m.index);
  const masked = chars.map(c => +c >= 1 && +c <= count ? 'N' : c);
  return {groups, chars, masked, marks, entries: Object.entries(marks)};
}

function context(doc, speech) {
  const {groups, chars, marks, entries} = doc;
  const contexts = new Map(), n = chars.length;
  for (const list of groups) {
    const head = list[0].i, tail = list.at(-1).i;
    for (const [index, {i, seat, span}] of list.entries()) {
      const [left,right] = bounds(marks.stop,i,n);
      const [cl,cr] = bounds(marks.partial,i,n);
      const f = {position:i/n,end:n-i,begin:i,group:list.length,index,self:+(seat===speech.seat),
        own:+!!speech.lastWord,first:i-left,last:right-i,front:i-cl,back:cr-i,hasnumber:+(chars[i+1]==='号')};
      for (const [k,xs] of entries) {
        const h = lower(xs,i), j = h + Number(k === 'num');
        const di = h ? i-xs[h-1] : 99, dj = j < xs.length ? xs[j]-i : 99;
        f['before'+k] = Math.min(di,40);
        f['after'+k] = Math.min(dj,32);
        f['clause'+k] = +(i-di >= cl && di < 99);
        f['scope'+k] = +(i-di >= left && di < 99);
      }
      f.strength = -40;
      let v = -1;
      for (const b of marks.verb) {
        const d = b-i;
        if (d < -14 || d > 9) continue;
        const strength = -Math.abs(d)*1.1 - 5*(d>0) + 2*'投票归'.includes(chars[b]);
        if (strength >= f.strength) { f.strength = strength; v = b; }
      }
      if (v >= 0) {
        f.vo = i-v;
        f.prior = marks.num.filter(a => v<a && a<i).length;
        f.same = +(cl<=v && v<cr);
        for (const [k,xs] of entries) {
          const h = lower(xs,v);
          if (h) f['pred'+k] = Math.min(32,v-xs[h-1]);
        }
      }
      const rank = f.strength + 2.5*f.clauseactor + .6*f.position - f.clausereport;
      if (!contexts.has(seat)) contexts.set(seat,[]);
      contexts.get(seat).push({i,seat,span,head,tail,f,left,right,cl,cr,rank});
    }
  }
  for (const list of contexts.values()) list.sort((a,b) => b.rank-a.rank || b.i-a.i);
  return contexts;
}

function grams(features, key, chars, max) {
  for (let i = 0; i < chars.length; i++) {
    let s = key;
    for (let j = i; j < Math.min(chars.length, i+max); j++) {
      s += chars[j];
      features.set(s,1);
    }
  }
}

function targetFeatures(list, size, masked) {
  const row = new Map([['n',list.length],['others',size]]);
  const top = list[0], last = list.reduce((a,b) => a.i>b.i ? a : b);
  for (const [key,m] of [['top',top],['last',last]]) {
    for (const [k,v] of Object.entries(m.f)) row.set(key+k,v);
  }
  for (const m of list) {
    const {i,head,tail,f,left,right,cl} = m;
    grams(row,'w',[...masked.slice(Math.max(i-12,0),i),'@',...masked.slice(i+1,i+10)],4);
    for (const n of [1,2,3,4,5,6,8]) {
      const l = 'L'+masked.slice(Math.max(head-n,0),head).join('');
      const r = 'R'+masked.slice(tail+1,tail+1+n).join('');
      row.set(l,1);
      row.set(r,1);
      if (m === top) {
        row.set('top'+l,1);
        row.set('top'+r,1);
      }
    }
    for (const k of Object.keys(f)) {
      if (k.startsWith('before') || k.startsWith('after')) {
        row.set('min'+k, Math.min(row.get('min'+k) ?? 99, f[k]));
      }
    }
    const prefix = masked.slice(Math.max(left,i-18),i), suffix = masked.slice(i+1,Math.min(right,i+12));
    grams(row,'bagp',prefix,3);
    grams(row,'bags',suffix,3);
    for (const role of roleNames) {
      const v = f['before'+role];
      if (v <= i-left && v <= 22) {
        for (const r of [3,8,22]) if (v<=r) row.set('pos'+role+r,1);
        if (v<=i-cl) row.set('cl'+role,1);
        if (f.beforeverb <= Math.min(7,v)) {
          row.set('vo'+role,1);
          if (v<=i-cl) row.set('cv'+role,1);
        }
        if (f.beforeactor<=i-cl) row.set('ag'+role,1);
      }
      if (f['after'+role]<=Math.min(right-i,10)) row.set('post'+role,1);
    }
    if (f.beforeverb<=6) grams(row,'vbag',[...prefix,'@',...suffix],3);
  }
  return row;
}

// 同一来源和目标可被多次提及。先按句法邻近程度聚合，再由分类器打分。
function pairFeatures(doc, targets, sources) {
  const {entries, masked} = doc;
  let first, second, count = 0;
  for (const t of targets) {
    for (const o of sources) {
      const i = t.i, b = o.i;
      if (i === b) continue;
      const inv = +(b>i);
      let [a,z] = inv ? [t.tail,o.head] : [o.tail,t.head];
      if (z < a) { a = Math.min(i,b); z = Math.max(i,b); }
      const f = {inv, distance:Math.abs(i-b), gap:z-a, same:+(t.left<=b && b<t.right),
        clause:+(t.cl<=b && b<t.cr),source_count:o.f.group,tgt_count:t.f.group,self_vote:+(o.seat===t.seat),
        tgt_self:t.f.self, subject:o.f.front,tgt_pos:t.f.position,source_pos:o.f.position,tgt_strength:t.f.strength};
      for (const [k,xs] of entries) {
        const lo = lower(xs,a+1), hi = lower(xs,z);
        f['gap'+k] = hi-lo;
        if (hi>lo) {
          f['left'+k] = xs[lo]-a;
          f['right'+k] = z-xs[hi-1];
        }
      }
      for (const k of ['verb','cast','num','actor','neg','soft','report']) {
        f['src'+k] = o.f['before'+k];
        f['tgt'+k] = t.f['after'+k];
      }
      f.strength = 4*!!f.gapverb + 3*!!f.gapcast - .26*(z-a) - 1.5*f.gapnum + 3*f.same
        + 2*f.clause - 4*inv - 1.5*f.gapactor - .5*Math.min(f.rightverb ?? 12,12);
      const pair = {f,i,b,a,z};
      count++;
      if (!first || f.strength>first.f.strength) { second = first; first = pair; }
      else if (!second || f.strength>second.f.strength) second = pair;
    }
  }
  if (!first) return null;
  const row = new Map(Object.entries(first.f));
  row.set('second',second?.f.strength ?? -16);
  row.set('total',count);
  for (const m of [first,second]) {
    if (!m) continue;
    const {i,b,a,z} = m;
    grams(row,'g',['S',...masked.slice(a+1,Math.min(z,a+21)),'T'],4);
    for (let l=1; l<=5; l++) {
      row.set('b'+masked.slice(Math.max(b-l,0),b).join(''),1);
      row.set('v'+masked.slice(Math.max(i-l,0),i).join(''),1);
      row.set('x'+masked.slice(i+1,i+1+l).join(''),1);
    }
  }
  return row;
}

/** 输入仅限公开发言。分数未经校准，不能当成已投票或已确认的承诺。 */
export function createRelations(data, seatCount = 8) {
  check(Array.isArray(data) && data.length === 4 && data[0] === 1 && [8, 12].includes(data[1]) && seatCount === data[1]);
  const targetModel = group(data[2], targets);
  const sourceModel = group(data[3], ['owner']);
  return speech => {
    if (!Number.isInteger(speech?.seat) || speech.seat < 1 || speech.seat > seatCount
        || typeof speech.text !== 'string' || !speech.text) return [];
    if (speech.lastWord) return [];
    const doc = segment(speech.text,seatCount);
    const contexts = context(doc,speech);
    const results = [];
    for (const [target, list] of contexts) {
      const owners = [];
      for (const [source, sources] of contexts) {
        if (source === speech.seat) continue;
        const pairs = pairFeatures(doc,list,sources);
        if (!pairs) continue;
        const [score] = sourceModel.score(pairs);
        if (score >= sourceModel.heads[0].cut) owners.push({source,score});
      }
      owners.sort((a,b) => b.score-a.score || b.source-a.source);
      const scores = targetModel.score(targetFeatures(list,contexts.size,doc.masked));
      for (const [j,{kind,cut}] of targetModel.heads.entries()) {
        const score = kind === 'reported' ? Math.max(scores[j], owners[0]?.score ?? 0) : scores[j];
        if (scores[j] < cut && !(kind === 'reported' && owners.length)) continue;
        const result = {kind, target, score, anchor:[...list[0].span]};
        if (kind === 'reported' && owners.length) {
          if (owners.length === 1) result.owner = owners[0].source;
          result.owners = owners.map(({source}) => [source,target]);
        }
        results.push(result);
      }
    }
    return results;
  };
}

// 供离线训练使用。0 表示只判断目标，非零来源表示估计该席的投票对象。
export function relationFeatures(speech, boardSize) {
  check(boardSize === 8 || boardSize === 12);
  const doc = segment(speech.text, boardSize);
  const contexts = context(doc, speech);
  const rows = [];
  function add(target, source, features) {
    const flat = [];
    for (const [key, value] of features) flat.push(featureId(key), value);
    rows.push([target, source, flat]);
  }
  for (const [target, list] of contexts) {
    add(target, 0, targetFeatures(list, contexts.size, doc.masked));
    for (const [source, sources] of contexts) {
      if (source === speech.seat) continue;
      const pairs = pairFeatures(doc, list, sources);
      if (pairs) add(target, source, pairs);
    }
  }
  return rows;
}
