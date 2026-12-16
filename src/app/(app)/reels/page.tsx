'use client';

// AI 선수 릴스 (테스트) — 2차 방문(12/17)에서 "가상의 AI 선수라도 보겠는가"를
// 선수 폰에서 직접 확인하려고 만든 화면. Runway·Kling으로 만든 영상 4개를
// 인스타 릴스처럼 세로 전체 화면 + 위아래 스와이프로 본다.
//
// 기존 쇼츠(유튜브 임베드)와 섞지 않는다 — 결과가 나쁘면 이 폴더와 홈 버튼
// 하나만 지우면 끝나도록 따로 둔다. 채점·진도는 없고 시청 기록만 남긴다
// (clip_view_log, clip_id = 'ai-reel-<키>' 로 기존 클립과 구분된다).

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { initSessionTracking, trackClipView } from '@/lib/track';
import styles from './reels.module.css';

const REELS = [
  { key: '1_keep_it', vertical: true },
  { key: '2_press', vertical: true },
  { key: '3_turn', vertical: true },
  { key: '4_man_on', vertical: true },
  { key: '5_over_me', vertical: true },
  { key: '6_finish', vertical: true },
] as const;

export default function ReelsPage() {
  const router = useRouter();
  const videoRefs = useRef<(HTMLVideoElement | null)[]>([]);
  const itemRefs = useRef<(HTMLDivElement | null)[]>([]);
  const [active, setActive] = useState(0);
  // 브라우저는 소리 있는 자동재생을 막는다 — 첫 터치로 소리를 켠다.
  const [soundOn, setSoundOn] = useState(false);
  const [paused, setPaused] = useState(false);
  const shownAt = useRef(Date.now());

  useEffect(() => { initSessionTracking('reels', 'organic'); }, []);

  // 화면에 60% 이상 보이는 영상이 현재 영상
  useEffect(() => {
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) {
            const i = Number((e.target as HTMLElement).dataset.idx);
            setActive(i);
          }
        }
      },
      { threshold: 0.6 },
    );
    itemRefs.current.forEach((el) => el && io.observe(el));
    return () => io.disconnect();
  }, []);

  // 현재 영상만 처음부터 재생, 나머지는 멈춤. 떠나는 영상의 시청 시간을 기록.
  useEffect(() => {
    videoRefs.current.forEach((v, i) => {
      if (!v) return;
      if (i === active) {
        v.currentTime = 0;
        v.muted = !soundOn;
        v.play().catch(() => {});
      } else {
        v.pause();
      }
    });
    setPaused(false);
    shownAt.current = Date.now();
    const leaving = active;
    return () => {
      trackClipView({
        clip_id: `ai-reel-${REELS[leaving].key}`,
        dwell_ms: Date.now() - shownAt.current,
        speak_triggered: false,
        speak_completed: false,
      });
    };
    // soundOn 은 일부러 뺀다 — 소리를 켤 때 영상이 처음으로 돌아가면 안 된다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  const onTap = () => {
    const v = videoRefs.current[active];
    if (!v) return;
    if (!soundOn) {
      setSoundOn(true);
      videoRefs.current.forEach((x) => { if (x) x.muted = false; });
      v.play().catch(() => {});
      return;
    }
    if (v.paused) { v.play().catch(() => {}); setPaused(false); }
    else { v.pause(); setPaused(true); }
  };

  return (
    <div className={styles.feed}>
      <div className={styles.topBar}>
        <button type="button" className={styles.back} onClick={() => router.push('/home')} aria-label="홈으로">
          ‹
        </button>
        <span className={styles.title}>릴스 <span className={styles.testTag}>테스트</span></span>
      </div>

      {REELS.map((r, i) => (
        <div
          key={r.key}
          className={styles.item}
          data-idx={i}
          ref={(el) => { itemRefs.current[i] = el; }}
          onClick={onTap}
        >
          {/* 가로 영상·화면비 차이로 생기는 빈 곳은 흐린 정지 화면으로 채운다 */}
          <div className={styles.bg} style={{ backgroundImage: `url(/ai-reels/${r.key}.jpg)` }} />
          <video
            ref={(el) => { videoRefs.current[i] = el; }}
            className={styles.video}
            src={`/ai-reels/${r.key}.mp4`}
            poster={`/ai-reels/${r.key}.jpg`}
            playsInline
            muted
            loop
            preload={Math.abs(i - active) <= 1 ? 'auto' : 'metadata'}
          />
          {i === active && !soundOn && (
            <div className={styles.hint}>🔇 화면을 누르면 소리가 켜져요</div>
          )}
          {i === active && soundOn && paused && <div className={styles.pauseIcon}>▶</div>}
          {i === 0 && (
            <div className={styles.swipe}>위로 밀면 다음 영상 ↑</div>
          )}
        </div>
      ))}
    </div>
  );
}
