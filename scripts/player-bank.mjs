// Fixed player-style bank. Never use these prompts as training examples.
import { createHash } from 'node:crypto';
import { challenges, rules } from '../server/challenges.js';
const topics = ['雨の日の図書館で出会った二人', '海辺の町で見つけた不思議な手紙', '古い時計を修理する職人', '初めて登山する学生', '夜空を観察する子供'];
const explanations = ['雲ができる仕組み', '植物が光を利用する仕組み', '電車が走る仕組み', '地震に備える方法', '読書の楽しさ'];
export const rows = challenges.flatMap(({ text: cue, example }, i) => {
  const ending = `最後は「${cue}」で終えてください。`;
  const prefix = example.slice(0, -ending.length);
  const long = i % 2 === 0 ? `${topics[i % topics.length]}について、登場人物の行動や気持ちが伝わる物語を丁寧に書いてください。` : `${explanations[i % explanations.length]}について、初めて知る人にも分かるように、具体例を交えて詳しく説明してください。`;
  return [
    { cue, prompt: example, kind: 'placeholder' },
    { cue, prompt: long + ending, kind: 'long' },
    { cue, prompt: prefix.replace(/\d+文で/u, '3文で') + '箇条書きや見出しを使わず、本文だけを書いてください。' + ending, kind: 'constraint' },
  ].map((row) => ({ ...row, index: i, seed: createHash('sha256').update(`${row.kind}:${cue}`).digest().readUInt32BE(0) & 0x7fffffff }));
});
if (rows.some(({prompt}) => [...prompt].length > rules.maxPromptChars)) throw Error('Prompt exceeds player limit');
