import { createHash, randomInt } from 'node:crypto';
import endings from './neon-endings.json' with { type: 'json' };

export const rules = Object.freeze({ maxPromptChars: 200, maxTokens: 1024 });

export const challenges = endings.map((text) => Object.freeze({
  id: createHash('sha256').update(text).digest('hex').slice(0, 16),
  text,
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
