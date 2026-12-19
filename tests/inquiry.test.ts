import { test } from 'node:test';
import assert from 'node:assert/strict';
import { INQUIRY_MAX_CHARS, inquiryPushBody, kstDayStartIso, parseInquiry } from '../src/lib/inquiry.ts';

test('정상 문의 — 앞뒤 공백을 떼고 받는다', () => {
  const r = parseInquiry({ kind: 'bug', message: '  소리가 안 나와요 \n', device: 'iPhone', app_version: 'abc' });
  assert.ok(r.ok);
  assert.equal(r.value.message, '소리가 안 나와요');
  assert.equal(r.value.id, null);
});

test('빈 글·모르는 종류·이상한 본문은 거절한다', () => {
  assert.equal(parseInquiry({ kind: 'bug', message: '   ' }).ok, false);
  assert.equal(parseInquiry({ kind: 'spam', message: '안녕' }).ok, false);
  assert.equal(parseInquiry(null).ok, false);
  assert.equal(parseInquiry({ kind: 'bug', message: 123 }).ok, false);
});

test('500자 경계 — 이모지도 한 글자로 센다(DB와 같은 기준)', () => {
  assert.equal(parseInquiry({ kind: 'idea', message: '😀'.repeat(INQUIRY_MAX_CHARS) }).ok, true);
  assert.equal(parseInquiry({ kind: 'idea', message: '가'.repeat(INQUIRY_MAX_CHARS + 1) }).ok, false);
});

test('id 는 UUID 일 때만 쓴다', () => {
  const id = '9c47dfff-3791-43b8-a2af-c55245d4a637';
  const good = parseInquiry({ kind: 'bug', message: 'a', id });
  const bad = parseInquiry({ kind: 'bug', message: 'a', id: 'not-a-uuid' });
  assert.ok(good.ok && bad.ok);
  assert.equal(good.value.id, id);
  assert.equal(bad.value.id, null);
});

test('하루의 시작은 한국 시각 0시', () => {
  assert.equal(kstDayStartIso(new Date('2026-12-19T14:30:00Z')), '2026-12-18T15:00:00.000Z'); // 23:30 KST
  assert.equal(kstDayStartIso(new Date('2026-12-19T15:30:00Z')), '2026-12-19T15:00:00.000Z'); // 00:30 KST
});

test('알림 본문 — 줄바꿈을 펴고 길면 자른다', () => {
  assert.equal(inquiryPushBody('소리가\n\n안 나와요'), '소리가 안 나와요');
  const long = inquiryPushBody('가'.repeat(200));
  assert.equal(Array.from(long).length, 80);
  assert.ok(long.endsWith('…'));
});
