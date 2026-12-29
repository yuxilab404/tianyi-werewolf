// 中文 BERT 的基本分词和最长前缀匹配。空白和连续数字先按识狼模型的训练口径归一。
const special = /(\[(?:PAD|UNK|CLS|SEP|MASK)\])/gu;
const separate = /[\p{P}!-/:-@[-\x60{-~\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u{20000}-\u{2a6df}\u{2a700}-\u{2b73f}\u{2b740}-\u{2b81f}\u{2b920}-\u{2ceaf}\u{2f800}-\u{2fa1f}]/gu;

export function wordPieces(vocabulary, limit) {
  const tokens = vocabulary.replace(/\n$/, '').split('\n');
  const ids = new Map(tokens.map((word, id) => [word, id]));
  if (!['[CLS]', '[SEP]', '[UNK]', '[PAD]', '[MASK]'].every(s => ids.has(s)) ||
      !Number.isSafeInteger(limit) || limit < 3 || limit > 512) throw new Error('INVALID_VOCABULARY');

  function pieces(word) {
    const characters = Array.from(word);
    const unknown = [ids.get('[UNK]')];
    if (characters.length > 100) return unknown;
    const found = [];
    for (let at = 0; at < characters.length;) {
      let end = characters.length;
      for (; end > at; end--) {
        const id = ids.get((at ? '##' : '') + characters.slice(at, end).join(''));
        if (id !== undefined) {
          found.push(id);
          break;
        }
      }
      if (end === at) return unknown;
      at = end;
    }
    return found;
  }

  return { ids, pieces, tokens };
}

export function basicWords(part) {
  const plain = part.replace(/[\p{Cc}\p{Cf}\p{Co}\ufffd]/gu, '').normalize('NFD').replace(/\p{Mn}/gu, '');
  return Array.from(plain, c => c.toLowerCase()).join('').replace(separate, ' $& ').split(/\s+/u);
}

export function wordPiece(vocabulary, limit) {
  const { ids, pieces } = wordPieces(vocabulary, limit);
  return text => {
    const inputs = [ids.get('[CLS]')];
    const parts = text.replace(/\s+/gu, '').replace(/\d+/gu, 'N').split(special);
    for (const [i, part] of parts.entries()) {
      if (i % 2) inputs.push(ids.get(part));
      else {
        for (const word of basicWords(part)) {
          if (word) inputs.push(...pieces(word));
          if (inputs.length >= limit - 1) break;
        }
      }
      if (inputs.length >= limit - 1) break;
    }
    return [...inputs.slice(0, limit - 1), ids.get('[SEP]')];
  };
}
