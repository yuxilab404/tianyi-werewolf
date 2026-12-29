import { LlmAdapter } from '@deepseek-ai/dsh-llm';
import { loadPlayer } from './local-model.mjs';
import { checkLoadout } from './loadout.mjs';
import { previousUserText } from './input.mjs';
import { probeReply } from './probe.mjs';
import { currentInput, isReadyProbe, playTaskForStream } from './player.mjs';

export const name = 'tianyi';
export const inject = ['llm'];

class LocalPlayer extends LlmAdapter {
  #player = checkLoadout(loadPlayer(process.env), process.env.TIANYI_LOADOUT_SHA256);

  providerInfo(id) { return { id, name: 'TianYi' }; }

  async listModels(provider) {
    return ['player', 'probe'].map(id => ({ provider, id, name: 'TianYi ' + id, inputModalities: ['text'] }));
  }

  async *stream({ messages, signal, model, sessionId, purpose }) {
    signal?.throwIfAborted();
    if (purpose || !['player', 'probe'].includes(model)) throw new Error('Unsupported TianYi request');
    let text;
    let deadlineMs;
    let deliver;
    if (model === 'probe') text = probeReply(messages);
    else {
      try {
        const input = currentInput(messages);
        if (isReadyProbe(input)) text = 'OK';
        else {
          if (!/^\d+$/.test(process.env.TIANYI_AGENT_ID ?? '')) throw new Error('AGENT_REQUIRED');
          const result = await playTaskForStream({ player: this.#player, directory: process.env.TIANYI_STATE_DIR, sessionId, signal,
            text: input, agentId: process.env.TIANYI_AGENT_ID,
            previousText: input.startsWith('上次输出未通过校验') ? previousUserText(messages) : undefined,
          }, { deferDelivery: true });
          if (result) {
            deadlineMs = result.deadlineMs;
            deliver = result.deliver;
            text = JSON.stringify(result.action);
          }
        }
      } catch (error) {
        signal?.throwIfAborted();
        const code = /^[A-Z_]{2,40}$|^postgame-[a-z-]+$/.test(error.message) ? error.message : 'INVALID_TASK';
        process.stderr.write('tianyi:rejected ' + code + '\n');
      }
    }
    // 宿主可以在两次拉取之间暂停。用核准后的截止时间，含纠错继承的较早时限。
    function checkDelivery() {
      signal?.throwIfAborted();
      if (deadlineMs != null && Date.now() >= deadlineMs) throw new Error('EXPIRED');
    }
    checkDelivery();
    process.stderr.write('tianyi:local-stream\n');
    if (text) {
      yield { type: 'block-start', index: 0, blockType: 'text' };
      checkDelivery();
      const pending = deliver?.();
      if (pending) await pending;
      yield { type: 'text-delta', index: 0, text };
      checkDelivery();
      yield { type: 'block-end', index: 0, block: { type: 'text', text } };
    }
    signal?.throwIfAborted();
    yield { type: 'finish', reason: { kind: 'stop' } };
  }
}

export function apply(ctx) {
  ctx.llm.registerAdapter(['tianyi'], new LocalPlayer());
}
