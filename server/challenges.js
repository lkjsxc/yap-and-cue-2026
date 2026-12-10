import { createHash, randomInt } from 'node:crypto';
import endings from './neon-endings.json' with { type: 'json' };
import examples from './cue-examples.json' with { type: 'json' };

export const rules = Object.freeze({ maxPromptChars: 200, maxTokens: 1024 });

// example: the input box's sample request for this cue. A short request whose topic ends naturally on the cue
// hits far more often with the live model than a long story told to end on it (measured: yap-cue-play-1210).
export const challenges = endings.map((text) => Object.freeze({
  id: createHash('sha256').update(text).digest('hex').slice(0, 16),
  text,
  example: examples[text],
}));
export const challengeById = new Map(challenges.map((challenge) => [challenge.id, challenge]));

export function challengeDetails(challenge) {
  return { ...challenge, bankSize: challenges.length, ...rules };
}

export function randomChallenge(exclude) {
  const others = challenges.filter(({ id }) => id !== exclude);
  return challengeDetails(others[randomInt(others.length)]);
}

export function hitsCue(answer, cue) {
  return answer.trimEnd().normalize('NFKC').endsWith(cue.normalize('NFKC'));
}

export function judgeAnswer(answer, cue, tokens) {
  const text = answer.trimEnd().normalize('NFKC');
  const ending = cue.normalize('NFKC');
  if (text.endsWith(ending)) return { result: 'hit', hit: true, score: tokens };
  if (ending && text.includes(ending)) return { result: 'near', hit: false, score: Math.max(1, Math.floor(tokens / 10)) };
  return { result: 'miss', hit: false, score: 0 };
}
