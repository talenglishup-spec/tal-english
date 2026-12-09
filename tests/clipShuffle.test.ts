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
