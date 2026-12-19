/**
 * 운영진 계정 — 쇼츠 피드 전체 보기(레벨 게이트 없음)와, 체험단 분석에서 제외할
 * 계정의 단일 목록. 둘이 따로 관리되면 한쪽만 고쳐져 분석에 운영진 기록이 섞인다.
 */
export const STAFF_EMAILS = [
  'tal.english.up@gmail.com', // 관리자
  'tal.qa.claude@gmail.com',  // QA 테스트 계정
];

/**
 * 1차 체험단 시작일(KST) — 고등부 팀 테스트 당일(2026-12-01 화).
 *
 * 제외 조건이 `가입일 < 시작일`이라 **테스트 당일 가입자는 분석에 포함된다**.
 * 그 전 가입자는 사전 확인용 계정(지인 확인용·대표 확인용·현장 시연용)이라 자동으로 빠진다.
 * /admin?since=YYYY-MM-DD 로 바꿔 볼 수 있고, ?since=all 이면 날짜로 거르지 않는다.
 */
export const TRIAL_START_KST = '2026-12-01';

/**
 * 체험단과 같은 날 가입했지만 선수가 아닌 계정 — 분석에서만 뺀다.
 * STAFF_EMAILS 에 넣지 않는 이유: 거기 넣으면 쇼츠 피드가 전체 보기로 바뀌어
 * 이 사람들이 보는 앱이 달라진다. 빼고 나면 체험단은 19명이다(2026-12-19).
 */
export const NON_TRIAL_PLAYER_IDS = new Set([
  'ad5cf119-a719-4def-85d7-fe9f3e2d6a64', // 대표 계정
  '22f678a7-bdec-4c73-b742-700ec06efdb4', // 코치
  'bb2a59c0-121f-4c26-9a62-8f1c91ab5f01', // 중복 가입(활동 0)
]);

/**
 * 전체 랜덤 미리보기 — /home?preview=mix 로 열면 스텝을 다 끝내지 않아도 전체
 * 랜덤이 보인다. 대표 계정에서만 켜진다(선수가 주소를 알아도 스텝은 그대로다).
 */
export const MIX_PREVIEW_IDS = new Set(['ad5cf119-a719-4def-85d7-fe9f3e2d6a64']);

export const isStaffEmail = (email?: string | null) =>
  !!email && STAFF_EMAILS.includes(email.trim().toLowerCase());
