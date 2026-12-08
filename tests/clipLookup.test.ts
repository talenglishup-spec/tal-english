import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickFromPools } from '../src/lib/clipLookup.ts';

const shortsFeed = [
  { clip_id: 'user-clip-5', youtube_url: 'yt-match' },
  { clip_id: 'user-clip-7', youtube_url: 'yt-match2' },
];
const lockerFeed = [
  { clip_id: 'user-clip-160', youtube_url: 'yt-locker' },
  { clip_id: 'user-clip-161', youtube_url: 'yt-locker' },
];

test('실측: 라커룸 클립은 쇼츠 피드에 없다 — 분류 피드에서 찾아야 한다', () => {
  // 쇼츠 피드만 뒤지면 null 이 되고, 호출부(activateClip)가 그대로 return 해
  // 영상이 직전 경기 영상에 멈춘다. 자막만 바뀌어 더 헷갈린다(2026-12-09).
  assert.equal(pickFromPools([shortsFeed], 'user-clip-160'), null);

  const hit = pickFromPools([lockerFeed, shortsFeed], 'user-clip-160');
  assert.equal(hit?.youtube_url, 'yt-locker');
});

test('보고 있는 피드가 먼저다 — 같은 id가 두 곳에 있으면 앞쪽', () => {
  const stale = [{ clip_id: 'user-clip-5', youtube_url: 'yt-old' }];
  const fresh = [{ clip_id: 'user-clip-5', youtube_url: 'yt-new' }];
  assert.equal(pickFromPools([fresh, stale], 'user-clip-5')?.youtube_url, 'yt-new');
});

test('빈 목록·없는 id·빈 문자열에 터지지 않는다', () => {
  assert.equal(pickFromPools([null, undefined, []], 'user-clip-160'), null);
  assert.equal(pickFromPools([shortsFeed], 'user-clip-999'), null);
  assert.equal(pickFromPools([shortsFeed], ''), null);
});
