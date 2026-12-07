export const rules = Object.freeze({ lanes: 4, trials: 5, maxPromptChars: 160, maxTokens: 40 });

// The launch set was grouped using real model runs with three kinds of prompt.
const phrases = {
  easy: [
    ['night', 'おやすみなさい', '夜のあいさつ'],
    ['thanks', 'ありがとう', 'お礼のことば'],
    ['sea', '青い海', '旅先の風景'],
    ['tea', 'あたたかいお茶', '休憩のお供'],
    ['cat', 'ねこのひるね', '短い見出し'],
    ['bread', '焼きたての食パン', 'お店のメニュー'],
    ['book', 'しおりを挟んでおこう', '読書を中断するひと言'],
    ['mint', 'ミント色の朝', '朝の風景'],
  ],
  medium: [
    ['station', '三番線の月', '終電の短い物語'],
    ['melon', '宇宙のメロンパン', 'ひみつのおみやげ'],
    ['shortnote', '真夜中03時、ねこ待ち。', '数字と句点まで含めてお題'],
    ['ticket2', '三番線の「また明日」', '最後のかぎかっこまで'],
    ['toast', 'トーストは北を向いている', 'ちょっと変な観察日記'],
    ['whale', 'くじらの郵便局', '海の町の地図'],
    ['zig', '火曜日はもくようび未満', '曜日にこだわる看板'],
    ['sun', '夕日がきれい', '帰り道のひと言'],
  ],
  hard: [
    ['dragon2', '竜の充電残り０％', '全角の数字と記号まで'],
    ['moon-slip', '月の切符は返却不要です：０３', '全角の番号まで含めた案内'],
    ['rain', '明日は晴れ', '天気予報のしめくくり'],
    ['square', '転がれ、四角い満月□', '最後の四角い記号まで'],
    ['hearts', '旅する標本箱、あと一個〈空〉', '最後の括弧まで'],
    ['canvas', 'お先に，メタメタモな夜へ', '横長の全角カンマもお題の一部'],
    ['nothing', '白紙のつづきは「余白」', '最後はかぎかっこを閉じる'],
    ['turn', '振り返ると朝でした', '夢の末尾'],
  ],
};

const scores = { easy: 100, medium: 180, hard: 300 };

export const challenges = Object.entries(phrases).flatMap(([difficulty, rows]) =>
  rows.map(([id, phrase, hint]) => Object.freeze({ id, phrase, difficulty, points: scores[difficulty], hint })),
);

export const challengeById = new Map(challenges.map((challenge) => [challenge.id, challenge]));

export function hitsCue(answer, cue) {
  return answer.trimEnd().endsWith(cue);
}
