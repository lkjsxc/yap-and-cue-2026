import { createHash } from 'node:crypto';
import { rules } from './challenges.js';

// The player's prompt supplies any desired ending. Keep the system message generic.
export const SYSTEM_PROMPT = 'Write the actual answer in Japanese, in the form requested by the user. '
  + 'If an exact last phrase is requested, finish naturally with that phrase and stop. '
  + 'No description of what you will do, no quotation of the request.';

function seedFor(id) {
  return createHash('sha256').update(`yap-cue:${id}`).digest().readUInt32BE(0) & 0x7fffffff;
}

export function createInference(endpoint, timeout = 120_000) {
  return async ({ prompt, runId, signal, onText }) => {
    const response = await fetch(new URL('/v1/chat/completions', endpoint), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
      body: JSON.stringify({
        messages: [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: prompt }],
        stream: true,
        stream_options: { include_usage: true },
        timings_per_token: true,
        max_tokens: rules.maxTokens,
        seed: seedFor(runId),
      }),
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Error(`Inference HTTP ${response.status}`);
    }

    let buffer = '';
    let answer = '';
    let tokens = 0;
    let finalTokens;
    let finishReason;
    const accept = (line) => {
      if (!line.startsWith('data:')) return;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') return;
      const event = JSON.parse(data);
      if (event.error) throw new Error('Inference stream error');
      const choice = event.choices?.[0];
      const text = choice?.delta?.content;
      const predicted = event.timings?.predicted_n;
      if (choice?.finish_reason) finishReason = choice.finish_reason;
      if (Number.isInteger(event.usage?.completion_tokens)) finalTokens = event.usage.completion_tokens;
      if (typeof text === 'string' && text) answer += text;
      if (answer.length > 65_536) throw new Error('Oversized inference response');
      if (Number.isInteger(predicted) && predicted > tokens && predicted <= rules.maxTokens) {
        tokens = predicted;
        onText(answer, tokens);
      } else if (typeof text === 'string' && text) {
        onText(answer, tokens);
      }
    };
    for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
      buffer += chunk;
      let eol = buffer.indexOf('\n');
      while (eol !== -1) {
        accept(buffer.slice(0, eol));
        buffer = buffer.slice(eol + 1);
        eol = buffer.indexOf('\n');
      }
      if (buffer.length > 65_536) throw new Error('Oversized inference response line');
    }
    if (buffer) accept(buffer);
    if (!['stop', 'length'].includes(finishReason) || !Number.isInteger(finalTokens) || finalTokens < 0 || finalTokens > rules.maxTokens) {
      throw new Error('Incomplete token usage or stop reason');
    }
    return { answer, tokens: finalTokens, capped: finishReason === 'length' };
  };
}
