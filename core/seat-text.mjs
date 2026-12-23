// 座位只是提及对象，归属和立场由上层判断。多位数字作为整体检查。
// 保留原文 UTF-16 区间，便于切回原文。模型输入中的一个席号占一个位置。
const names = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二'];
const decimal = c => /\p{Nd}/u.test(c);
const chinese = c => '零一二三四五六七八九十百千万两'.includes(c);
const space = /[\p{White_Space}\u001c-\u001f]/u;

// 同一行的全角和排版空格可归一化，换行两侧不能拼成一个席号。
const lineBreak = /[\n\r\v\f\u001c-\u001e\u0085\u2028\u2029]/u;

export function speechLines(text) {
  return text.split(lineBreak).join('\n');
}

export function speechKey(text, size) {
  // 先归一化整段，组合字符的不同编码不能绕过去重。原文位置仍从原句独立提取。
  const normalized = text.normalize('NFKC');
  const tokens = speechTokens(normalized, size);
  const compact = normalized.replace(/[\p{White_Space}\u001c-\u001f]/gu, '');
  return JSON.stringify([compact, tokens.map(t => t.target)]);
}

export function speechTokens(text, size) {
  if (typeof text !== 'string' || !Number.isInteger(size) || size < 1 || size > 12) {
    throw new Error('INVALID_SPEECH');
  }
  const raw = [];
  let index = 0;
  for (const symbol of text) {
    for (const c of symbol.normalize('NFKC')) {
      if (lineBreak.test(c)) raw.push({ c: '\n' });
      else if (!space.test(c)) raw.push({ c, start: index, end: index + symbol.length, target: 0 });
    }
    index += symbol.length;
  }
  const result = [];
  for (let i = 0; i < raw.length;) {
    const first = raw[i];
    const match = decimal(first.c) ? decimal : chinese(first.c) ? chinese : null;
    if (!match) {
      if (first.c !== '\n') result.push(first);
      i++;
      continue;
    }
    let end = i + 1;
    while (end < raw.length && match(raw[end].c)) end++;
    const word = raw.slice(i, end).map(v => v.c).join('');
    const seat = match === decimal ? (/^[1-9]\d?$/.test(word) ? Number(word) : 0)
      : raw[end]?.c === '号' ? names.indexOf(word) : 0;
    if (seat > 0 && seat <= size) {
      result.push({ c: word, start: first.start, end: raw[end - 1].end, target: seat });
    } else {
      for (let j = i; j < end; j++) result.push(raw[j]);
    }
    i = end;
  }
  return result;
}
