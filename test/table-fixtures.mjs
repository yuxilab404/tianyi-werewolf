// 零参数网络用于验证加载、版本和跨板隔离。默认每个目标概率相等。
export function tableFixture(size = 12) {
  const zeros = size => Buffer.alloc(size * 4).toString('base64');
  const linear = (inputs, outputs) => ({ weight: zeros(inputs * outputs), bias: zeros(outputs) });
  const member = {
    embedding: zeros(4096 * 8),
    read: linear(160, 32), phrase: linear(32, 8),
    edge: linear(18, 16), relation: linear(16, 12),
    table: linear(60, 24), score: linear(24, 1),
  };
  return { format: 'seat-table-v1', boardSize: size, temperature: 1, members: [member] };
}
