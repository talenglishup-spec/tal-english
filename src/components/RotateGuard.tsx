'use client';

/**
 * 폰을 가로로 눕히면 앱을 가리고 "세로로 돌려주세요"를 띄운다 — 앱 전체.
 *
 * 잠그는 게 아니라 감지한다. iOS 는 가로 잠금 수단이 없다(lib/phoneLandscape 참고).
 * manifest 의 "orientation": "portrait" 는 설치한 안드로이드 PWA 에서만 듣는다.
 *
 * <html data-phone-landscape> 를 세우면 globals.css 가 <main> 을 visibility:hidden
 * 으로 치우고 이 안내를 보인다. display:none 이 아닌 이유 — 쇼츠 피드의 스크롤
 * 위치(보던 클립)가 날아가지 않게. 쇼츠 재생 정지는 ShortsExperience 가 같은
 * 판정(isPhoneLandscape)으로 따로 한다.
 */

import { useEffect } from 'react';
import { isPhoneLandscape, onOrientationChange } from '@/lib/phoneLandscape';

export default function RotateGuard() {
  useEffect(() => {
    const root = document.documentElement;
    const apply = () => {
      if (isPhoneLandscape()) root.setAttribute('data-phone-landscape', '');
      else root.removeAttribute('data-phone-landscape');
    };
    apply();
    const off = onOrientationChange(apply);
    // 일부 안드로이드는 orientation change 가 레이아웃보다 먼저 온다 — resize 로 한 번 더.
    window.addEventListener('resize', apply);
    return () => { off(); window.removeEventListener('resize', apply); root.removeAttribute('data-phone-landscape'); };
  }, []);

  return (
    <div className="rotateGuard" role="alert" aria-live="polite">
      <div className="rotateGuardIcon" aria-hidden>📱</div>
      <p className="rotateGuardTitle">세로로 돌려주세요</p>
      <p className="rotateGuardBody">
        TAL은 세로 화면에 맞춰 만들었습니다.<br />
        가로로는 자막과 Speak 버튼이 들어가지 않습니다.
      </p>
    </div>
  );
}
