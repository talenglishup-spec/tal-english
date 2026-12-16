/**
 * AI 선수 릴스 (테스트) — 영상 목록과 정답 문구의 단일 소스.
 *
 * 화면(/reels)과 채점 서버(/api/train/speak-score)가 함께 쓴다. 채점 서버는
 * 원래 정답을 시트에서 clip_id로 찾지만, 릴스 영상은 시트에 없으므로 여기서
 * 찾는다 — 정답을 클라이언트가 보내지 않는다는 원칙은 그대로다.
 *
 * clip_id = 'ai-reel-<key>'. 기록은 source='reels'로 남아 레벨에 반영되지 않는다.
 */
export const AI_REELS = [
  { key: '1_keep_it', phrase: 'Keep it!', ko: '(공) 지켜!' },
  { key: '2_press', phrase: 'Press!', ko: '압박해!' },
  { key: '3_turn', phrase: 'Turn!', ko: '돌아서!' },
  { key: '4_man_on', phrase: 'Man on!', ko: '(수비) 붙었다!' },
  { key: '5_over_me', phrase: 'Over me!', ko: '나 넘어간다!' },
  { key: '6_finish', phrase: 'Finish!', ko: '마무리해!' },
  { key: '7_come_here', phrase: 'Come here!', ko: '이쪽으로 와!' },
  { key: '8_stay_there', phrase: 'Stay there!', ko: '거기 있어!' },
] as const;

export const AI_REEL_PREFIX = 'ai-reel-';

export function aiReelClipId(key: string): string {
  return AI_REEL_PREFIX + key;
}

/** 릴스 clip_id면 정답 문구, 아니면 null */
export function aiReelTarget(clipId: string): string | null {
  if (!clipId.startsWith(AI_REEL_PREFIX)) return null;
  const key = clipId.slice(AI_REEL_PREFIX.length);
  return AI_REELS.find(r => r.key === key)?.phrase ?? null;
}
