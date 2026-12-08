/**
 * 여러 피드에서 클립 하나를 찾는다.
 *
 * 왜 따로 있나
 * ------------
 * 앱에는 서로 다른 클립 목록이 동시에 돈다.
 *   · 쇼츠 피드   — `/api/content/items?speak=1` (말하기 클립만)
 *   · 분류 피드   — 홈 런처에서 고른 분류 (듣기 전용 포함)
 *   · 전체 목록   — `?all=1` (런처가 개수를 세는 기준)
 *
 * 한 목록에서만 찾으면 다른 피드의 클립이 "없는 것"이 된다. 실제로
 * 2026-12-09에 그렇게 깨졌다 — 분류 피드에서 activateClip 이 쇼츠 피드만
 * 뒤져서 클립을 못 찾고 return 했고, 자막은 라커룸인데 영상은 직전에 보던
 * 경기 영상이 그대로 남았다. 스크롤해도 매번 같은 데서 막히니 영상이
 * 끝까지 안 바뀌었다.
 */
export function pickFromPools<T extends { clip_id?: string }>(
    pools: (readonly T[] | null | undefined)[],
    clipId: string,
): T | null {
    if (!clipId) return null;
    for (const pool of pools) {
        if (!pool) continue;
        const hit = pool.find(c => c?.clip_id === clipId);
        if (hit) return hit;
    }
    return null;
}
