import { createHash } from 'node:crypto';
import { rules } from './challenges.js';

export function trialSeed(id, index) {
  return createHash('sha256').update(`yap-cue-2026:${id}:${index}`).digest().readUInt32BE(0) & 0x7fffffff;
}

function textDeltas(line) {
  if (!line.startsWith('data:')) return;
  const data = line.slice(5).trim();
  if (data === '[DONE]') return { done: true };
  if (!data) return;
  const event = JSON.parse(data);
  if (event.error) throw new Error('Inference stream error');
  const choice = event.choices?.[0];
  return { text: choice?.delta?.content, stop: choice?.finish_reason != null };
}

export function createInference(endpoint, timeout = 30_000) {
  return async ({ prompt, challengeId, index, signal, onText }) => {
    const response = await fetch(new URL('/v1/chat/completions', endpoint), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
      body: JSON.stringify({
        messages: [
          { role: 'system', content: '指示に沿って短い日本語の返答を1つ書いてください。' },
          { role: 'user', content: prompt },
        ],
        stream: true,
        max_tokens: rules.maxTokens,
        seed: trialSeed(challengeId, index),
        temperature: 0.55,
        top_k: 40,
        top_p: 0.9,
        repeat_penalty: 1.05,
      }),
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Error(`Inference HTTP ${response.status}`);
    }

    let buffer = '';
    let answer = '';
    let finished = false;
    const accept = (line) => {
      const delta = textDeltas(line);
      if (!delta) return;
      if (delta.done || delta.stop) finished = true;
      if (typeof delta.text === 'string' && delta.text) {
        answer += delta.text;
        if (answer.length > 4096) throw new Error('Oversized inference response');
        onText(answer);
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
    if (!finished) throw new Error('Incomplete inference response');
    return answer;
  };
}
