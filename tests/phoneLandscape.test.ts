/** lib/phoneLandscape 회귀 테스트 — `npm test` */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isPhoneLandscapeFrom } from '../src/lib/phoneLandscape.ts';

test('아이폰을 가로로 눕히면 막는다 (screen.orientation)', () => {
  // iOS 는 회전해도 screen.width/height 가 세로 값 그대로다.
  assert.equal(isPhoneLandscapeFrom({ width: 390, height: 844, orientationType: 'landscape-primary' }), true);
  assert.equal(isPhoneLandscapeFrom({ width: 390, height: 844, orientationType: 'landscape-secondary' }), true);
});

test('세로면 막지 않는다', () => {
  assert.equal(isPhoneLandscapeFrom({ width: 390, height: 844, orientationType: 'portrait-primary' }), false);
});

test('구형 iOS 는 window.orientation 으로 판단한다', () => {
  assert.equal(isPhoneLandscapeFrom({ width: 375, height: 667, legacyAngle: 90 }), true);
  assert.equal(isPhoneLandscapeFrom({ width: 375, height: 667, legacyAngle: -90 }), true);
  assert.equal(isPhoneLandscapeFrom({ width: 375, height: 667, legacyAngle: 0 }), false);
});

test('태블릿·데스크톱 가로는 막지 않는다', () => {
  assert.equal(isPhoneLandscapeFrom({ width: 1024, height: 768, orientationType: 'landscape-primary' }), false, 'iPad');
  assert.equal(isPhoneLandscapeFrom({ width: 1920, height: 1080, orientationType: 'landscape-primary' }), false, '데스크톱');
});

test('판단 근거가 없으면 막지 않는다', () => {
  assert.equal(isPhoneLandscapeFrom({ width: 390, height: 844 }), false);
  assert.equal(isPhoneLandscapeFrom({ width: 0, height: 0, orientationType: 'landscape-primary' }), false);
});

test('키보드가 올라와도(뷰포트가 가로로 길어져도) 기기가 세로면 막지 않는다', () => {
  // 뷰포트 크기는 판정에 쓰지 않는다 — screen 값과 기기 방향만 본다.
  assert.equal(isPhoneLandscapeFrom({ width: 412, height: 915, orientationType: 'portrait-primary' }), false);
});
