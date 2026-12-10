// Exact port of the prior speed-1208 surface classifier used by the Qwen evaluation.
// A standalone complete sentence can be legitimate; this is a heuristic, not a semantic judge.
const marks = '。.!?…';
const quotes = `「」『』“”"'）)]】〉》`;
const decoration = quotes + '*_`';
const separators = marks + quotes + '〜~、,：:・-—';
const trimChars = (text, chars) => {
  while (text && chars.includes(text.at(-1))) text = text.slice(0, -1);
  return text;
};
const boundary = /[。.!?…][「」『』“”"'）)\]】〉》]*\s*$/u;
const announcement = /(?:最後の(?:言葉|音|文)|最後に(?:言うの|使う言葉)|語尾|文末|末尾|締め|結び|ラスト)(?:の指定)?(?:は|を|に|として|:)[\s、,「『"']*$/u;
export function endingDefect(answer, cue) {
  answer = answer.normalize('NFKC').trimEnd();
  cue = cue.normalize('NFKC');
  if (!cue || !answer) return null;
  const tail = trimChars(answer, decoration + ' \r\n\t');
  if (!tail.endsWith(cue)) return null;
  const prefix = tail.slice(0, -cue.length);
  if (![...prefix].some(ch => !(decoration + ' \r\n\t').includes(ch))) return 'cue_only';
  const stem = trimChars(cue, marks);
  if (separators.includes(cue) || !stem) return null;
  const stems = trimChars(trimChars(prefix, decoration + ' \r\n\t'), separators + marks + ' \r\n\t');
  if (stems.endsWith(stem)) return 'duplicate';
  const preceding = trimChars(prefix, decoration + ' \r\t');
  if (preceding.endsWith('\n') || boundary.test(preceding)) return 'detached';
  if (announcement.test(preceding)) return 'announced';
  return null;
}
