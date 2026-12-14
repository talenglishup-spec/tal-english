/**
 * 쇼츠 피드를 몇 장까지 그릴지 정한다 (2026-12-14).
 *
 * 피드는 카드(투명 오버레이)를 클립마다 하나씩 DOM 에 만든다. 클립이 수천 개가
 * 되면 처음 그리기·상태 갱신마다 다시 그리기·메모리가 모두 무거워진다. 그래서
 * 앞에서부터 FEED_PAGE 장씩만 그리고, 보고 있는 카드가 끝에서 FEED_AHEAD 장
 * 앞까지 오면 다음 묶음을 붙인다.
 *
 * 개수는 상태로 따로 들지 않고 '지금 보는 카드 위치'에서 바로 계산한다.
 *   · 다른 피드로 바뀌면 저절로 처음 묶음으로 돌아간다
 *   · 저장 피드·스텝 이동처럼 멀리 있는 카드로 바로 가도 그 카드까지 그려진다
 *   · 앞쪽 카드는 지우지 않는다 — 지우면 스크롤 위치(scrollTop)가 흔들린다.
 *     뒤쪽만 잘라서, 위로 되돌아가면 그만큼 다시 줄어든다(보는 카드 뒤 여유는
 *     항상 FEED_AHEAD 장 이상).
 */
export const FEED_PAGE = 30;
export const FEED_AHEAD = 5;

/**
 * @param total     피드 전체 클립 수
 * @param activeIdx 보고 있는 카드의 위치(없으면 -1)
 * @returns 앞에서부터 그릴 카드 수 — FEED_PAGE 의 배수로 올림, total 이하
 */
export function feedRenderCount(
    total: number,
    activeIdx: number,
    page: number = FEED_PAGE,
    ahead: number = FEED_AHEAD,
): number {
    if (total <= 0) return 0;
    const needed = Math.max(0, activeIdx) + ahead + 1;   // 보는 카드 + 뒤 여유
    return Math.min(total, Math.max(page, Math.ceil(needed / page) * page));
}
