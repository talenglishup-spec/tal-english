import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  phraseWordCount, expectedSpeechMs, silenceTailMs, SILENCE_TAIL_LONG_MS, SILENCE_TAIL_SHORT_MS,
} from '../src/lib/vadTail.ts';

test('단어 수 — 괄호·구두점은 단어가 아니다', () => {
  assert.equal(phraseWordCount('Hold!'), 1);
  assert.equal(phraseWordCount('(Line) Up!'), 2);
  assert.equal(phraseWordCount("Don't rush it!"), 3);
  assert.equal(phraseWordCount('Stay with the runner!'), 4);
  assert.equal(phraseWordCount(''), 0);
});

test('짧은 표현은 한 단어만 말하면 바로 짧게 끊는다', () => {
  assert.equal(silenceTailMs('Hold!', 250), SILENCE_TAIL_SHORT_MS);
  assert.equal(silenceTailMs('Press!', 400), SILENCE_TAIL_SHORT_MS);
});

test('긴 표현을 말하다 멈칫하면 지금처럼 기다려 준다', () => {
  // "Give me…" 까지만 말한 상태(0.5초) — 4단어 표현엔 모자란다
  assert.equal(silenceTailMs('Give me the ball!', 500), SILENCE_TAIL_LONG_MS);
  // 끝까지 말했으면 짧게
  assert.equal(silenceTailMs('Give me the ball!', expectedSpeechMs('Give me the ball!')), SILENCE_TAIL_SHORT_MS);
});

test('아직 소리가 아주 짧으면(잡음 한 번) 길게 기다린다', () => {
  assert.equal(silenceTailMs('Hold!', 50), SILENCE_TAIL_LONG_MS);
  assert.equal(silenceTailMs('', 50), SILENCE_TAIL_LONG_MS); // 정답을 못 찾아도 기존과 같다
});
