import test from 'node:test';
import assert from 'node:assert/strict';
import { shuffled, shuffleByVideo, videoSwitchCount } from '../src/lib/clipShuffle.ts';

type C = { clip_id: string; vid: string };
const vidOf = (c: C) => c.vid;

/** 실측 분포: 인터뷰 35개가 영상 5편(14·7·7·5·2)에 몰려 있다. */
function interviewLike(): C[] {
    const sizes = [14, 7, 7, 5, 2];
    const out: C[] = [];
    sizes.forEach((n, v) => {
        for (let i = 0; i < n; i++) out.push({ clip_id: `v${v}-c${i}`, vid: `vid${v}` });
    });
    return out;
}

/** 고정 난수 — 같은 입력에 같은 출력이 나오는지 보려고. */
function seeded(seed: number) {
    let s = seed >>> 0;
    return () => {
        s = (s * 1664525 + 1013904223) >>> 0;
        return s / 4294967296;
    };
}

test('영상이 바뀌는 횟수가 늘지 않는다 — 비싼 전환이 그대로여야 한다', () => {
    const clips = interviewLike();
    const before = videoSwitchCount(clips, vidOf);
    assert.equal(before, 4, '시트 순서는 영상 5편이라 전환 4번');

    for (let seed = 1; seed <= 50; seed++) {
        const out = shuffleByVideo(clips, vidOf, seeded(seed));
        assert.equal(videoSwitchCount(out, vidOf), 4,
            `seed ${seed}: 전환이 4번을 넘으면 매 스와이프가 영상 로딩이 된다`);
    }
});

test('평평하게 섞으면 전환이 폭발한다 — 이 방식이 필요한 이유', () => {
    const clips = interviewLike();
    const flat = shuffled(clips, seeded(7));
    assert.ok(videoSwitchCount(flat, vidOf) > 20,
        '단순 셔플은 전환이 20번 넘게 생긴다');
});

test('클립을 잃지도 늘리지도 않는다', () => {
    const clips = interviewLike();
    for (let seed = 1; seed <= 20; seed++) {
        const out = shuffleByVideo(clips, vidOf, seeded(seed));
        assert.equal(out.length, clips.length);
        assert.deepEqual(
            new Set(out.map(c => c.clip_id)),
            new Set(clips.map(c => c.clip_id)),
        );
    }
});

test('들어갈 때마다 순서가 달라진다', () => {
    const clips = interviewLike();
    const orders = new Set<string>();
    for (let seed = 1; seed <= 30; seed++) {
        orders.add(shuffleByVideo(clips, vidOf, seeded(seed)).map(c => c.clip_id).join(','));
    }
    assert.ok(orders.size >= 25, `서로 다른 순서가 ${orders.size}개뿐이면 랜덤이라 할 수 없다`);
});

test('첫 영상도 바뀐다 — 매번 같은 클립으로 시작하지 않는다', () => {
    const clips = interviewLike();
    const firstVids = new Set<string>();
    for (let seed = 1; seed <= 40; seed++) {
        firstVids.add(shuffleByVideo(clips, vidOf, seeded(seed))[0].vid);
    }
    assert.ok(firstVids.size >= 3, `시작 영상이 ${firstVids.size}종류뿐이다`);
});

test('라커룸처럼 영상 3편이어도 영상 안 순서가 섞여 조합이 충분하다', () => {
    const sizes = [14, 7, 6];
    const clips: C[] = [];
    sizes.forEach((n, v) => {
        for (let i = 0; i < n; i++) clips.push({ clip_id: `v${v}-c${i}`, vid: `vid${v}` });
    });
    const orders = new Set<string>();
    for (let seed = 1; seed <= 30; seed++) {
        orders.add(shuffleByVideo(clips, vidOf, seeded(seed)).map(c => c.clip_id).join(','));
    }
    assert.equal(videoSwitchCount(shuffleByVideo(clips, vidOf, seeded(3)), vidOf), 2);
    assert.ok(orders.size >= 28, `영상이 3편(6가지)뿐이어도 안쪽을 섞어 ${orders.size}가지가 나와야 한다`);
});

test('한 영상뿐이면 전환이 0으로 유지된다', () => {
    const clips: C[] = Array.from({ length: 8 }, (_, i) => ({ clip_id: `c${i}`, vid: 'only' }));
    const out = shuffleByVideo(clips, vidOf, seeded(5));
    assert.equal(videoSwitchCount(out, vidOf), 0);
    assert.equal(out.length, 8);
});

test('빈 목록·한 개에 터지지 않는다', () => {
    assert.deepEqual(shuffleByVideo([], vidOf), []);
    const one: C[] = [{ clip_id: 'a', vid: 'v' }];
    assert.deepEqual(shuffleByVideo(one, vidOf), one);
});

test('영상 키가 비어도 한 묶음으로 모아 전환을 늘리지 않는다', () => {
    const clips: C[] = [
        { clip_id: 'a', vid: '' }, { clip_id: 'b', vid: 'v1' },
        { clip_id: 'c', vid: '' }, { clip_id: 'd', vid: 'v1' },
    ];
    const out = shuffleByVideo(clips, vidOf, seeded(11));
    assert.equal(out.length, 4);
    assert.equal(videoSwitchCount(out, vidOf), 1, '빈 키끼리 묶이면 전환은 1번');
});

test('원본 배열을 건드리지 않는다', () => {
    const clips = interviewLike();
    const snapshot = clips.map(c => c.clip_id).join(',');
    shuffleByVideo(clips, vidOf, seeded(9));
    assert.equal(clips.map(c => c.clip_id).join(','), snapshot);
});

// ── 섞는 방식 고르기 (2026-12-13) ─────────────────────────────────────────

import { shuffleWithMaxRun, orderClips, parseShuffleMode, longestRun } from '../src/lib/clipShuffle.ts';

function bySizes(sizes: number[]): C[] {
    const out: C[] = [];
    sizes.forEach((n, v) => { for (let i = 0; i < n; i++) out.push({ clip_id: `v${v}-c${i}`, vid: `vid${v}` }); });
    return out;
}
const sameSet = (a: C[], b: C[]) =>
    a.length === b.length && new Set(a.map(c => c.clip_id)).size === b.length &&
    a.every(c => b.some(d => d.clip_id === c.clip_id));

test('최대 3개 연속 — 인터뷰·라커룸 분포에서 같은 영상이 3개를 넘지 않는다', () => {
    for (const sizes of [[14, 7, 7, 5, 2], [14, 6, 6]]) {
        const clips = bySizes(sizes);
        for (let seed = 1; seed <= 200; seed++) {
            const out = shuffleWithMaxRun(clips, vidOf, 3, seeded(seed));
            assert.ok(sameSet(out, clips), `seed ${seed}: 클립을 잃거나 늘렸다`);
            assert.ok(longestRun(out, vidOf) <= 3, `seed ${seed} ${sizes}: 최장 연속 ${longestRun(out, vidOf)}`);
        }
    }
});

test('최대 n개 연속 — 큰 영상을 끝에 몰아 두지 않는다 (마지막에 같은 덩어리가 붙지 않음)', () => {
    const clips = bySizes([14, 6, 6]);
    for (let seed = 1; seed <= 200; seed++) {
        // n=1 은 14개짜리가 나머지 12개보다 많아 원리상 불가능 — 2·3만 본다
        for (const n of [2, 3]) {
            const out = shuffleWithMaxRun(clips, vidOf, n, seeded(seed));
            assert.ok(longestRun(out, vidOf) <= n, `seed ${seed} n=${n}: ${longestRun(out, vidOf)}`);
        }
    }
});

test('최대 n개 연속 — 사이를 채울 수 없을 만큼 한 영상이 많으면 넘더라도 다 내보낸다', () => {
    const clips = bySizes([10, 1]);
    const out = shuffleWithMaxRun(clips, vidOf, 3, seeded(4));
    assert.ok(sameSet(out, clips));
    // 덩어리 4개(3·3·2·2) 사이에 끼울 다른 영상이 1개뿐 — 끊을 수 있는 곳은 한 군데
    assert.ok(longestRun(out, vidOf) < 10, `최장 연속 ${longestRun(out, vidOf)}`);
});

test('최대 n개 연속 — 영상이 많이 흩어지면 같은 영상 클립을 붙여 전환을 줄인다', () => {
    const sizes = Array.from({ length: 300 }, (_, i) => 2 + (i % 3));   // 300편 × 2~4개
    const clips = bySizes(sizes);
    const run = shuffleWithMaxRun(clips, vidOf, 3, seeded(8));
    const flat = orderClips(clips, vidOf, { kind: 'random' }, seeded(8));
    assert.ok(sameSet(run, clips));
    assert.ok(longestRun(run, vidOf) <= 3);
    const rs = videoSwitchCount(run, vidOf), fs = videoSwitchCount(flat, vidOf);
    assert.ok(rs < fs * 0.6, `max3 전환 ${rs}, 완전 랜덤 ${fs}`);
});

test('최대 n개 연속 — 들어갈 때마다 순서가 다르다', () => {
    const clips = bySizes([14, 7, 7, 5, 2]);
    const orders = new Set<string>();
    for (let seed = 1; seed <= 30; seed++) orders.add(shuffleWithMaxRun(clips, vidOf, 3, seeded(seed)).map(c => c.clip_id).join(','));
    assert.ok(orders.size >= 28);
});

test('최대 n개 연속 — 1만 개도 빠르다', () => {
    const sizes = Array.from({ length: 3000 }, (_, i) => 1 + (i % 5));
    const clips = bySizes(sizes);
    const t = Date.now();
    const out = shuffleWithMaxRun(clips, vidOf, 3, seeded(2));
    const ms = Date.now() - t;
    assert.equal(out.length, clips.length);
    assert.ok(ms < 300, `${clips.length}개에 ${ms}ms`);
});

test('orderClips — 방식대로 고른다', () => {
    const clips = interviewLike();
    assert.equal(videoSwitchCount(orderClips(clips, vidOf, { kind: 'byVideo' }, seeded(3)), vidOf), 4);
    assert.ok(videoSwitchCount(orderClips(clips, vidOf, { kind: 'random' }, seeded(3)), vidOf) > 15);
    assert.ok(longestRun(orderClips(clips, vidOf, { kind: 'maxRun', n: 2 }, seeded(3)), vidOf) <= 2);
    for (const m of [{ kind: 'byVideo' }, { kind: 'random' }, { kind: 'maxRun', n: 3 }] as const) {
        assert.ok(sameSet(orderClips(clips, vidOf, m, seeded(5)), clips));
    }
});

test('parseShuffleMode — 주소 값 해석', () => {
    assert.deepEqual(parseShuffleMode('random'), { kind: 'random' });
    assert.deepEqual(parseShuffleMode('RANDOM'), { kind: 'random' });
    assert.deepEqual(parseShuffleMode('video'), { kind: 'byVideo' });
    assert.deepEqual(parseShuffleMode('run3'), { kind: 'maxRun', n: 3 });
    assert.equal(parseShuffleMode('run0'), null);
    assert.equal(parseShuffleMode('off'), null);
    assert.equal(parseShuffleMode(''), null);
    assert.equal(parseShuffleMode(null), null);
});
