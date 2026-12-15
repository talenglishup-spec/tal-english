/**
 * 말하기 녹음 — 말이 끝났다고 보고 녹음을 끊기까지 기다리는 시간.
 *
 * 예전엔 늘 1.2초였다. 짧은 표현("Hold!")은 말한 뒤 1.2초를 그냥 기다렸고,
 * 그렇다고 일괄로 줄이면 선수가 긴 표현을 말하다 단어를 떠올리느라 멈칫할 때
 * ("Give me… the ball") 녹음이 잘려 오답이 된다.
 *
 * 2026-12-16 수정: 처음엔 "말한 구간이 표현 길이(단어 수로 어림)에 닿았는가"로
 * 나눴는데, 폰 테스트에서 "Take ⏸ him"이 잘렸다 — "Take"를 길게 외치면 그것만으로
 * 2단어 길이에 닿는다. 소리 크기만으로는 "Take"(길게)와 "Take him"(빠르게)을
 * 가를 수 없다. 그래서:
 *  - 한 단어 표현("Hold!", "Press!")은 소리가 잡히면 짧게(0.7초) — 중간에 멈칫할
 *    자리가 없다. 경기 94클립 중 27개, 1-10 스텝은 20개 중 13개가 한 단어다.
 *  - 두 단어 이상은 예전 그대로 1.2초 — 멈칫해도 기다려 준다.
 */

export const SILENCE_TAIL_LONG_MS = 1200;
export const SILENCE_TAIL_SHORT_MS = 700;
/** 이보다 짧은 소리는 잡음 한 번으로 보고 길게 기다린다 */
const MIN_WORD_MS = 150;

/** "(Line) Up!" → 2, "Don't rush it!" → 3 */
export function phraseWordCount(target: string): number {
  return target
    .replace(/[()]/g, ' ')
    .split(/\s+/)
    .filter(w => /[A-Za-z0-9]/.test(w)).length;
}

/** 지금까지 말한 구간(spokenMs)에서 몇 ms 조용하면 녹음을 끊을지 */
export function silenceTailMs(target: string, spokenMs: number): number {
  return phraseWordCount(target) === 1 && spokenMs >= MIN_WORD_MS
    ? SILENCE_TAIL_SHORT_MS
    : SILENCE_TAIL_LONG_MS;
}
