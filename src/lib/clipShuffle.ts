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
 *
 * 섞는 방식 고르기 (2026-12-13)
 * ----------------------------
 * 방식은 ShuffleMode 하나로 고른다(orderClips). 세 가지가 있다:
 *
 *   · random   — 완전 랜덤. 같은 영상이 우연히 이어지는 것도 그대로 둔다.
 *                영상이 몰려 있으면 넘길 때 약 3/4이 영상 전환, 영상이 수백 편
 *                으로 흩어지면 사실상 매번 전환이다.
 *   · maxRun n — 같은 영상은 최대 n개까지만 연속. 몰려 있으면 긴 연속을 끊고,
 *                흩어져 있으면 같은 영상 클립을 붙여 전환을 줄인다.
 *   · byVideo  — 영상 단위로 섞기(아래 shuffleByVideo). 전환이 가장 적지만
 *                한 영상이 14개 연속으로 나온다.
 *
 * "같은 영상이 연속으로 안 나오게"(maxRun 1)는 완전 랜덤이 아니라 가장 느린
 * 방식이다 — 매번 반드시 영상을 바꾼다.
 *
 * 전환 비용(PC 실측 2026-12-10): 같은 영상 seek 약 0.1초, 다른 영상(cue 후
 * 재생) 약 0.65초. 2026-12-14 폰에서 random 을 직접 넘겨 보고 괜찮다고 판단해
 * 기본값을 random 으로 바꿨다(ShortsExperience 의 DEFAULT_SHUFFLE_MODE).
 * 아래 shuffleByVideo 는 'video' 방식으로 남겨 둔다.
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

/** 섞는 방식. 기본값과 기기별 덮어쓰기는 ShortsExperience 에서 정한다. */
export type ShuffleMode =
    | { kind: 'random' }
    | { kind: 'maxRun'; n: number }
    | { kind: 'byVideo' };

/**
 * 같은 영상은 최대 n개까지만 연속으로 나오게 섞는다.
 *
 * 1) 영상마다 클립을 섞고, ceil(개수/n) 개의 덩어리로 고르게 나눈다
 *    (7개·n=3 → 3·2·2. 3·3·1 처럼 외톨이를 만들지 않는다).
 * 2) 덩어리를 하나씩 고르되 직전과 다른 영상에서 고른다. 남은 덩어리 수에
 *    비례해 뽑아, 큰 영상이 끝에 몰려 붙어 버리지 않게 한다.
 *    한 번 고를 때 O(log 영상 수) — 클립 1만 개도 수십 ms.
 * 3) 한 영상의 덩어리가 나머지 전부보다 많아지면(= 지금 안 놓으면 나중에
 *    반드시 붙는다) 그 영상을 먼저 놓는다.
 *
 * 한 영상이 너무 많아 사이를 다 채울 수 없을 때(예: 10개와 1개, n=3)는
 * 붙는 것을 피할 수 없다 — 그때만 n개를 넘는다. 클립을 버리지는 않는다.
 */
export function shuffleWithMaxRun<T>(
    clips: readonly T[],
    videoKeyOf: (c: T) => string,
    maxRun: number,
    rnd: RandomFn = Math.random,
): T[] {
    if (clips.length < 2) return [...clips];
    const n = Number.isFinite(maxRun) ? Math.max(1, Math.floor(maxRun)) : Infinity;
    if (n === Infinity) return shuffleByVideo(clips, videoKeyOf, rnd);

    const groups = new Map<string, T[]>();
    for (const c of clips) {
        const k = videoKeyOf(c) || '';
        const g = groups.get(k);
        if (g) g.push(c);
        else groups.set(k, [c]);
    }

    // 영상별 덩어리 — 고르게 나눈다
    const keys = [...groups.keys()];
    const V = keys.length;
    const chunks: T[][][] = [];
    const cnt: number[] = [];
    let remaining = 0;
    for (const k of keys) {
        const mixed = shuffled(groups.get(k)!, rnd);
        const count = Math.ceil(mixed.length / n);
        const base = Math.floor(mixed.length / count);
        const extra = mixed.length % count;
        const list: T[][] = [];
        let at = 0;
        for (let i = 0; i < count; i++) {
            const size = base + (i < extra ? 1 : 0);
            list.push(mixed.slice(at, at + size));
            at += size;
        }
        chunks.push(shuffled(list, rnd));
        cnt.push(count);
        remaining += count;
    }

    // 클립 1만 개·영상 수천 편에서도 빠르게: 남은 덩어리 수를 펜윅 트리로
    // (비례 뽑기 O(log V)), 가장 많이 남은 영상을 개수별 묶음으로 추적한다.
    const tree = new Array<number>(V + 1).fill(0);
    const add = (i: number, d: number) => { for (let x = i + 1; x <= V; x += x & -x) tree[x] += d; };
    const findByWeight = (r: number) => {                 // 누적합이 r 을 넘는 첫 칸
        let pos = 0;
        for (let step = 1 << Math.floor(Math.log2(V || 1)); step > 0; step >>= 1) {
            const nx = pos + step;
            if (nx <= V && tree[nx] <= r) { pos = nx; r -= tree[nx]; }
        }
        return Math.min(pos, V - 1);
    };
    const byCount: Set<number>[] = [];
    let maxC = 0;
    for (let i = 0; i < V; i++) {
        add(i, cnt[i]);
        (byCount[cnt[i]] ||= new Set()).add(i);
        if (cnt[i] > maxC) maxC = cnt[i];
    }

    const out: T[] = [];
    let last = -1;
    while (remaining > 0) {
        while (maxC > 0 && !(byCount[maxC] && byCount[maxC].size)) maxC--;

        // 지금 안 놓으면 끝에서 반드시 붙는 영상이 있으면 그것부터
        let pick = -1;
        if (maxC * 2 > remaining) {
            for (const i of byCount[maxC]) { if (i !== last) { pick = i; break; } }
        }
        if (pick < 0) {
            const lastW = last >= 0 ? cnt[last] : 0;
            const pool = remaining - lastW;
            if (pool <= 0) {
                pick = last;                                  // 남은 게 직전 영상뿐 — 붙는 수밖에
            } else {
                if (lastW) add(last, -lastW);                 // 직전 영상을 잠시 빼고 비례 뽑기
                pick = findByWeight(rnd() * pool);
                if (lastW) add(last, lastW);
            }
        }

        out.push(...chunks[pick].pop()!);
        byCount[cnt[pick]].delete(pick);
        cnt[pick]--;
        if (cnt[pick] > 0) (byCount[cnt[pick]] ||= new Set()).add(pick);
        add(pick, -1);
        remaining--;
        last = pick;
    }
    return out;
}

/** 설정값에 따라 섞는다 — 피드에 들어갈 때 한 번만 부른다. */
export function orderClips<T>(
    clips: readonly T[],
    videoKeyOf: (c: T) => string,
    mode: ShuffleMode,
    rnd: RandomFn = Math.random,
): T[] {
    switch (mode.kind) {
        case 'random': return shuffled(clips, rnd);
        case 'maxRun': return shuffleWithMaxRun(clips, videoKeyOf, mode.n, rnd);
        case 'byVideo': return shuffleByVideo(clips, videoKeyOf, rnd);
    }
}

/**
 * 기기에서 방식을 바꿔 보기 위한 문자열 → 방식.
 * 'random' | 'video' | 'run3'(run 뒤 숫자 = 최대 연속 수). 모르는 값은 null.
 */
export function parseShuffleMode(raw: string | null | undefined): ShuffleMode | null {
    const v = String(raw || '').trim().toLowerCase();
    if (v === 'random') return { kind: 'random' };
    if (v === 'video') return { kind: 'byVideo' };
    const m = /^run(\d{1,2})$/.exec(v);
    if (m && Number(m[1]) >= 1) return { kind: 'maxRun', n: Number(m[1]) };
    return null;
}

/** 방식 → 문자열 (parseShuffleMode 의 반대). 화면·로그 표시용. */
export function shuffleModeLabel(mode: ShuffleMode): string {
    return mode.kind === 'maxRun' ? `run${mode.n}` : mode.kind === 'byVideo' ? 'video' : 'random';
}

/** 같은 영상이 가장 길게 이어진 길이. */
export function longestRun<T>(clips: readonly T[], videoKeyOf: (c: T) => string): number {
    let best = clips.length ? 1 : 0, cur = 1;
    for (let i = 1; i < clips.length; i++) {
        cur = videoKeyOf(clips[i]) === videoKeyOf(clips[i - 1]) ? cur + 1 : 1;
        if (cur > best) best = cur;
    }
    return best;
}
