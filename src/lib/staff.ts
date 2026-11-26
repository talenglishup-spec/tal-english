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

export const isStaffEmail = (email?: string | null) =>
  !!email && STAFF_EMAILS.includes(email.trim().toLowerCase());
