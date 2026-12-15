/**
 * 말하기 녹음 — 말이 끝났다고 보고 녹음을 끊기까지 기다리는 시간.
 *
 * 예전엔 늘 1.2초였다. 짧은 표현("Hold!")은 말한 뒤 1.2초를 그냥 기다렸고,
 * 그렇다고 일괄로 줄이면 선수가 긴 표현을 말하다 단어를 떠올리느라 멈칫할 때
 * ("Give me… the ball") 녹음이 잘려 오답이 된다.
 *
 * 그래서 "표현 길이만큼은 이미 말했는가"로 나눈다(2026-12-15).
 *  - 말한 구간(처음 소리 ~ 마지막 소리)이 표현 길이에 닿았으면 짧게(0.7초)
 *  - 아직 모자라면 지금처럼 1.2초 — 중간에 멈칫해도 기다려 준다
 * 표현 길이는 첫 단어 0.2초 + 이후 단어당 0.3초로 어림한다.
 */

export const SILENCE_TAIL_LONG_MS = 1200;
export const SILENCE_TAIL_SHORT_MS = 700;
const FIRST_WORD_MS = 200;
const NEXT_WORD_MS = 300;

/** "(Line) Up!" → 2, "Don't rush it!" → 3 */
export function phraseWordCount(target: string): number {
  return target
    .replace(/[()]/g, ' ')
    .split(/\s+/)
    .filter(w => /[A-Za-z0-9]/.test(w)).length;
}

/** 이 표현을 다 말했다고 볼 만한 최소 발화 구간(ms) */
export function expectedSpeechMs(target: string): number {
  const words = Math.max(1, phraseWordCount(target));
  return FIRST_WORD_MS + (words - 1) * NEXT_WORD_MS;
}

/** 지금까지 말한 구간(spokenMs)에서 몇 ms 조용하면 녹음을 끊을지 */
export function silenceTailMs(target: string, spokenMs: number): number {
  return spokenMs >= expectedSpeechMs(target) ? SILENCE_TAIL_SHORT_MS : SILENCE_TAIL_LONG_MS;
}
