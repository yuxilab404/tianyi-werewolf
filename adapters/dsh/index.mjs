import { LlmAdapter } from '@deepseek-ai/dsh-llm';
import { probeReply } from './probe.mjs';

export const name = 'tianyi';
export const inject = ['llm'];

class LocalProbe extends LlmAdapter {
  providerInfo(id) { return { id, name: 'TianYi' }; }

  async listModels(provider) {
    return [{ provider, id: 'probe', name: 'TianYi loopback', inputModalities: ['text'] }];
  }

  async *stream({ messages, signal, model }) {
    signal?.throwIfAborted();
    if (model !== 'probe') throw new Error('Unsupported TianYi model');
    const text = probeReply(messages);
    process.stderr.write('tianyi:local-stream\n');
    yield { type: 'block-start', index: 0, blockType: 'text' };
    yield { type: 'text-delta', index: 0, text };
    yield { type: 'block-end', index: 0, block: { type: 'text', text } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  }
}

export function apply(ctx) {
  ctx.llm.registerAdapter(['tianyi'], new LocalProbe());
}
