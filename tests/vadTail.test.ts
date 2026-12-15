import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  phraseWordCount, silenceTailMs, SILENCE_TAIL_LONG_MS, SILENCE_TAIL_SHORT_MS,
} from '../src/lib/vadTail.ts';

test('단어 수 — 괄호·구두점은 단어가 아니다', () => {
  assert.equal(phraseWordCount('Hold!'), 1);
  assert.equal(phraseWordCount('(Line) Up!'), 2);
  assert.equal(phraseWordCount("Don't rush it!"), 3);
  assert.equal(phraseWordCount('Stay with the runner!'), 4);
  assert.equal(phraseWordCount(''), 0);
});

test('한 단어 표현은 소리가 잡히면 짧게 끊는다', () => {
  assert.equal(silenceTailMs('Hold!', 250), SILENCE_TAIL_SHORT_MS);
  assert.equal(silenceTailMs('Press!', 400), SILENCE_TAIL_SHORT_MS);
});

test('두 단어 이상은 길게 외쳐도 1.2초 기다린다 — "Take ⏸ him"이 잘렸다(12/16 폰)', () => {
  assert.equal(silenceTailMs('Take him!', 900), SILENCE_TAIL_LONG_MS);
  assert.equal(silenceTailMs('Give me the ball!', 3000), SILENCE_TAIL_LONG_MS);
});

test('아주 짧은 소리(잡음 한 번)는 한 단어 표현이어도 길게 기다린다', () => {
  assert.equal(silenceTailMs('Hold!', 50), SILENCE_TAIL_LONG_MS);
  assert.equal(silenceTailMs('', 500), SILENCE_TAIL_LONG_MS); // 정답을 못 찾으면 기존과 같다
});
