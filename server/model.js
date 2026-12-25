import { createHash } from 'node:crypto';
import { rules } from './challenges.js';

// The player's prompt supplies any desired ending. Keep the system message generic: it must not
// contain any cue from the bank (test). Japanese wording cut opening copies of the prompt from
// 33 to 11 of 102 held-out replay runs against the earlier English message (report echo-20261208).
export const SYSTEM_PROMPT = '日本語で回答。ユーザーの文の書き写しや復唱は禁止、最初から答えの中身を書くこと。最後の言葉の指定があれば、答えの最後をその言葉どおりにすること。';

function seedFor(id) {
  return createHash('sha256').update(`yap-cue:${id}`).digest().readUInt32BE(0) & 0x7fffffff;
}

// LFM2.5-230M often opens its answer by copying the player's prompt (measured: 10 of 34 replay
// runs at eed19be, report echo-20261208). The guard holds back the stream while the answer still
// reads like a copy of the prompt and regenerates with the next seed if it is one.
const terminators = /[。？！?!]/u;
const flat = (text) => text.normalize('NFKC').replace(/\s+/gu, '');

function common(a, b) {
  let previous = new Array(b.length + 1).fill(0);
  for (const char of a) {
    const row = [0];
    for (let j = 0; j < b.length; j++) row.push(char === b[j] ? previous[j] + 1 : Math.max(previous[j + 1], row[j]));
    previous = row;
  }
  return previous[b.length];
}
const similarity = (a, b) => (a.length + b.length ? (2 * common(a, b)) / (a.length + b.length) : 1);

export function echoState(prompt, answer, done) {
  const p = [...flat(prompt)];
  const a = [...flat(answer).replace(/^[「『"“]/u, '')];
  const sentences = p.join('').match(/[^。？！?!]+[。？！?!]+/gu) ?? [];
  if (sentences.some((sentence) => sentence.length >= 6 && a.join('').startsWith(sentence))) return 'echo';
  if (a.length >= p.length) {
    if (similarity(p, a.slice(0, p.length)) < 0.9) return 'clear';
    // A short prompt such as a greeting may open a natural reply; only the bare copy counts.
    if (p.length >= 10) return 'echo';
    if (a.slice(p.length).some((char) => !terminators.test(char))) return 'clear';
    return done ? 'echo' : 'pending';
  }
  if (done) return similarity(p, a) >= 0.9 ? 'echo' : 'clear';
  // Still a near copy of the prompt's opening (one dropped or changed character allowed).
  if (a.length >= 4 && common(a, p.slice(0, a.length + 3)) < 0.85 * a.length) return 'clear';
  return 'pending';
}

// llama.cpp's completion_tokens includes hidden reasoning and delimiters. For a thinking-capable
// route the score is the model's tokenization of the visible answer only, not generation usage.
// 240 s: a full 2,048-token answer needs about 9 tokens a second, also when every slot is busy.
export function createInference(endpoint, timeout = 240_000, { thinkingBudget } = {}) {
  if (thinkingBudget !== undefined && (!Number.isInteger(thinkingBudget) || thinkingBudget < 0 || thinkingBudget > rules.maxTokens)) {
    throw new Error('Invalid thinking budget');
  }
  const answerTokens = async (answer, signal) => {
    if (!answer) return 0;
    const response = await fetch(new URL('/tokenize', endpoint), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify({ content: answer, add_special: false, parse_special: false }),
    });
    if (!response.ok) { await response.body?.cancel(); throw new Error('Answer tokenization failed'); }
    const { tokens } = await response.json();
    if (!Array.isArray(tokens) || !tokens.every(Number.isInteger)) throw new Error('Invalid answer tokenization');
    return Math.min(rules.maxTokens, tokens.length);
  };
  const attempt = async ({ prompt, seed, signal, onText, onThinking, guard }) => {
    const local = new AbortController();
    const attemptSignal = AbortSignal.any([signal, local.signal, AbortSignal.timeout(timeout)]);
    const response = await fetch(new URL('/v1/chat/completions', endpoint), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: attemptSignal,
      body: JSON.stringify({
        messages: [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: prompt }],
        stream: true,
        stream_options: { include_usage: true },
        timings_per_token: true,
        max_tokens: rules.maxTokens,
        seed,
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
    let reasoningTokens = 0;
    let beforeAnswer = 0;
    let generated = 0;
    let sawReasoning = false;
    let held = guard;
    let echo = false;
    const emit = () => {
      if (held) {
        const state = echoState(prompt, answer, false);
        if (state === 'echo') echo = true;
        if (state !== 'clear') return;
        held = false;
      }
      onText(answer, tokens);
    };
    const accept = (line) => {
      if (!line.startsWith('data:')) return;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') return;
      const event = JSON.parse(data);
      if (event.error) throw new Error('Inference stream error');
      const choice = event.choices?.[0];
      const text = choice?.delta?.content;
      const reasoning = choice?.delta?.reasoning_content;
      const predicted = event.timings?.predicted_n;
      const prior = generated;
      if (Number.isInteger(predicted) && predicted >= generated && predicted <= rules.maxTokens) generated = predicted;
      if (choice?.finish_reason) finishReason = choice.finish_reason;
      if (Number.isInteger(event.usage?.completion_tokens)) finalTokens = event.usage.completion_tokens;
      if (typeof reasoning === 'string' && reasoning) {
        // The runtime separates the thinking phase from the answer. Never retain or relay its text.
        if (answer) throw new Error('Unexpected reasoning after answer');
        sawReasoning = true;
        reasoningTokens = Math.max(reasoningTokens + 1, generated);
        onThinking(reasoningTokens);
      }
      if (thinkingBudget !== undefined || sawReasoning) {
        // Only answer deltas advance the visible token estimate. The final score is retokenized.
        if (typeof text === 'string' && text) {
          if (!answer) beforeAnswer = reasoning ? generated : prior;
          answer += text;
          if (/<\/?think>/iu.test(answer)) throw new Error('Unparsed reasoning tag');
          if (answer.length > 65_536) throw new Error('Oversized inference response');
          tokens = Math.max(tokens, generated - beforeAnswer);
          emit();
        }
      } else {
        if (typeof text === 'string' && text) answer += text;
        if (answer.length > 65_536) throw new Error('Oversized inference response');
        if (Number.isInteger(predicted) && predicted > tokens && predicted <= rules.maxTokens) {
          tokens = predicted;
          emit();
        } else if (typeof text === 'string' && text) {
          emit();
        }
      }
    };
    try {
      for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
        buffer += chunk;
        let eol = buffer.indexOf('\n');
        while (eol !== -1 && !echo) {
          accept(buffer.slice(0, eol));
          buffer = buffer.slice(eol + 1);
          eol = buffer.indexOf('\n');
        }
        if (echo) break;
        if (buffer.length > 65_536) throw new Error('Oversized inference response line');
      }
    } finally {
      if (echo) local.abort();
    }
    if (echo) return { echo: true };
    if (buffer) accept(buffer);
    if (!['stop', 'length'].includes(finishReason) || !Number.isInteger(finalTokens) || finalTokens < 0 || finalTokens > rules.maxTokens) {
      throw new Error('Incomplete token usage or stop reason');
    }
    if (held && echoState(prompt, answer, true) === 'echo') return { echo: true };
    if (thinkingBudget !== undefined || sawReasoning) finalTokens = await answerTokens(answer, attemptSignal);
    if (held && answer) onText(answer, finalTokens);
    return { answer, tokens: finalTokens, capped: finishReason === 'length', reasoningTokens };
  };

  // Up to two regenerations; the last attempt streams whatever it produces.
  return async ({ prompt, runId, seed = seedFor(runId), signal, onText, onThinking = () => {} }) => {
    for (let retry = 0; ; retry++) {
      const result = await attempt({ prompt, seed: (seed + retry) & 0x7fffffff, signal, onText, onThinking, guard: retry < 2 });
      if (!result.echo) return { ...result, regenerated: retry };
    }
  };
}
