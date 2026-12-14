import test from 'node:test';
import assert from 'node:assert/strict';
import { feedRenderCount, FEED_PAGE, FEED_AHEAD } from '../src/lib/feedWindow.ts';

test('처음엔 30장만 그린다', () => {
    assert.equal(feedRenderCount(2000, 0), 30);
    assert.equal(feedRenderCount(2000, -1), 30, '보는 카드가 아직 없으면 첫 묶음');
});

test('피드가 30장보다 작으면 전부', () => {
    assert.equal(feedRenderCount(12, 0), 12);
    assert.equal(feedRenderCount(0, 0), 0);
});

test('끝에서 5장 앞에 닿으면 다음 30장을 붙인다', () => {
    assert.equal(feedRenderCount(2000, 23), 30);   // 뒤로 6장 남음
    assert.equal(feedRenderCount(2000, 24), 30);   // 뒤로 5장 남음
    assert.equal(feedRenderCount(2000, 25), 60);   // 4장 남게 되면 다음 묶음
    assert.equal(feedRenderCount(2000, 55), 90);
});

test('보는 카드 뒤에는 항상 FEED_AHEAD 장 이상 남는다 (마지막 묶음 제외)', () => {
    for (const total of [31, 95, 2000]) {
        for (let i = 0; i < total; i++) {
            const n = feedRenderCount(total, i);
            assert.ok(n > i, `total ${total} idx ${i}: 보는 카드가 안 그려짐`);
            assert.ok(n === total || n - 1 - i >= FEED_AHEAD, `total ${total} idx ${i}: 여유 ${n - 1 - i}`);
            assert.equal(n === total || n % FEED_PAGE === 0, true);
        }
    }
});

test('멀리 있는 카드로 바로 가도 그 카드까지 그린다', () => {
    assert.equal(feedRenderCount(2000, 500), 510);
    assert.equal(feedRenderCount(2000, 1999), 2000);
});
