/**
 * 듣기 트랙(인터뷰·라커룸)의 재생 순서를 섞는다.
 *
 * 왜 전부 섞지 않는가
 * -------------------
 * 두 트랙은 클립이 영상 몇 편에 몰려 있다 — 인터뷰 35개가 5편(14·7·7·5·2),
 * 라커룸 27개가 3편(14·7·6)이다. 플레이어는 **같은 영상이면 seekTo 로 즉시**
 * 넘어가고, 다른 영상이면 loadVideoById + 포스터 마스킹이다
 * (ShortsExperience 의 activateClip 세 경로 참고).
 *
 * 시트 순서는 영상별로 묶여 있어서 34번의 전환 중 30번이 같은 영상이다.
 * 평평하게 다 섞으면 거의 매 스와이프가 영상 로딩이 된다 — 느려지고 데이터도
 * 더 쓴다. 그래서 **영상 단위로 섞고, 영상 안에서 또 섞는다**:
 *
 *   · 영상 순서를 섞는다      → 들어갈 때마다 다른 영상으로 시작한다
 *   · 영상 안 순서도 섞는다   → 같은 영상이어도 매번 다른 순서다
 *   · 영상이 바뀌는 지점 수는 그대로 (= 영상 수 − 1)
 *
 * 조합 수는 사실상 무한하다(5! × 14! × 7! × …). 전환 비용은 시트 순서와 같다.
 *
 * 섞는 시점은 '트랙에 들어갈 때 한 번'이다. 렌더마다 섞으면 스크롤 중에 순서가
 * 바뀌어 같은 클립을 두 번 보거나 건너뛴다.
 */

export type RandomFn = () => number;

/** Fisher–Yates. 원본을 건드리지 않는다. */
export function shuffled<T>(arr: readonly T[], rnd: RandomFn = Math.random): T[] {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(rnd() * (i + 1));
        [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
}

/**
 * 영상 단위로 섞고, 영상 안에서도 섞는다.
 *
 * @param clips      섞을 클립들
 * @param videoKeyOf 클립 → 영상 키. 같은 영상이면 같은 키여야 한다
 *                   (URL 이 아니라 영상 id 로 묶어야 `&t=1s` 같은 꼬리가
 *                   붙은 행이 따로 떨어지지 않는다)
 * @param rnd        난수. 테스트에서 고정값을 넣는다
 */
export function shuffleByVideo<T>(
    clips: readonly T[],
    videoKeyOf: (c: T) => string,
    rnd: RandomFn = Math.random,
): T[] {
    if (clips.length < 2) return [...clips];

    // 처음 나온 순서를 지켜 묶는다 (Map 은 삽입 순서를 지킨다).
    const groups = new Map<string, T[]>();
    for (const c of clips) {
        const k = videoKeyOf(c) || '';
        const g = groups.get(k);
        if (g) g.push(c);
        else groups.set(k, [c]);
    }

    const out: T[] = [];
    for (const k of shuffled([...groups.keys()], rnd)) {
        out.push(...shuffled(groups.get(k)!, rnd));
    }
    return out;
}

/** 이웃한 클립의 영상이 바뀌는 횟수 — 비싼 전환이 몇 번인지. */
export function videoSwitchCount<T>(clips: readonly T[], videoKeyOf: (c: T) => string): number {
    let n = 0;
    for (let i = 1; i < clips.length; i++) {
        if (videoKeyOf(clips[i]) !== videoKeyOf(clips[i - 1])) n++;
    }
    return n;
}
