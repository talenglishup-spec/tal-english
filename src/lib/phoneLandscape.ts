/**
 * "폰을 가로로 눕혔는가" — 앱 전체 가로 차단(RotateGuard)과 쇼츠 재생 정지가
 * 같은 판정을 쓰도록 한곳에 둔다. 둘이 어긋나면 안내는 떴는데 소리는 나거나,
 * 그 반대가 된다.
 *
 * 왜 CSS 의 @media (orientation: landscape) 를 쓰지 않나:
 *   그건 "화면 방향"이 아니라 "뷰포트가 가로로 긴가"다. 안드로이드 일부 브라우저
 *   (카카오톡 인앱 브라우저 등)는 키보드가 올라오면 뷰포트를 줄여서, 세로로 들고
 *   로그인 폼에 글자를 치는 중에 landscape 가 된다 — 그러면 입력 중에 화면이
 *   통째로 가려진다. screen.orientation 은 기기 방향이라 키보드와 무관하다.
 *
 * 왜 잠그지 않고 감지하나:
 *   iOS Safari 는 manifest 의 orientation 도 screen.orientation.lock() 도
 *   지원하지 않는다(2026-12 확인). 아이폰에서는 잠글 방법이 없다.
 */

/** 폰으로 보는 짧은 변의 상한. 이보다 크면 태블릿·데스크톱으로 보고 막지 않는다. */
export const PHONE_SHORT_SIDE_MAX = 520;

export type ScreenSnapshot = {
  /** screen.width / screen.height (CSS px). iOS 는 회전해도 값이 바뀌지 않는다. */
  width: number;
  height: number;
  /** screen.orientation.type — iOS 16.4+, 안드로이드. 없으면 undefined. */
  orientationType?: string;
  /** window.orientation — 구형 iOS 용(0 / 90 / -90 / 180). 없으면 undefined. */
  legacyAngle?: number;
};

/** 순수 판정 — 테스트용으로 값만 받는다. */
export function isPhoneLandscapeFrom(s: ScreenSnapshot): boolean {
  const shortSide = Math.min(s.width || 0, s.height || 0);
  if (!shortSide || shortSide > PHONE_SHORT_SIDE_MAX) return false;
  if (s.orientationType) return s.orientationType.startsWith('landscape');
  if (typeof s.legacyAngle === 'number') return Math.abs(s.legacyAngle) === 90;
  return false; // 판단할 근거가 없으면 막지 않는다 — 잘못 막는 쪽이 더 나쁘다
}

export function readScreen(): ScreenSnapshot | null {
  if (typeof window === 'undefined' || !window.screen) return null;
  const so: any = (window.screen as any).orientation;
  const legacy: any = (window as any).orientation;
  return {
    width: window.screen.width,
    height: window.screen.height,
    orientationType: typeof so?.type === 'string' ? so.type : undefined,
    legacyAngle: typeof legacy === 'number' ? legacy : undefined,
  };
}

export function isPhoneLandscape(): boolean {
  const s = readScreen();
  return s ? isPhoneLandscapeFrom(s) : false;
}

/** 방향이 바뀔 때마다 cb. 해제 함수를 돌려준다. */
export function onOrientationChange(cb: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const so: any = (window.screen as any)?.orientation;
  if (so?.addEventListener) {
    so.addEventListener('change', cb);
    return () => so.removeEventListener('change', cb);
  }
  window.addEventListener('orientationchange', cb);
  return () => window.removeEventListener('orientationchange', cb);
}
