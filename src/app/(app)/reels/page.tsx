'use client';

// AI 선수 릴스 (테스트) — 2차 방문(12/17)에서 "가상의 AI 선수라도 보겠는가"를
// 선수 폰에서 직접 확인하려고 만든 화면. Runway·Kling으로 만든 영상을
// 인스타 릴스처럼 세로 전체 화면 + 위아래 스와이프로 본다.
//
// 영상이 끝나면(마지막 "따라 말해 보세요" 화면) 멈추고 🎤 Speak 버튼이 뜬다.
// 채점은 경기 탭과 같은 서버(/api/train/speak-score, mode=reels)를 쓰고,
// 기록은 source='reels'라 레벨에 반영되지 않는다.
//
// 기존 쇼츠(유튜브 임베드)와 섞지 않는다 — 결과가 나쁘면 이 폴더, 홈 버튼,
// lib/aiReels.ts 만 지우면 끝나도록 따로 둔다.

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { initSessionTracking, onAppLeave, trackClipView, trackEvent, trackTabEnter } from '@/lib/track';
import { silenceTailMs } from '@/lib/vadTail';
import { AI_REELS, aiReelClipId } from '@/lib/aiReels';
import styles from './reels.module.css';

const REC_MAX_SEC = 8;    // 시끄러운 곳에서 무음 감지가 못 끊을 때의 상한
const REC_MIN_MS = 1500;  // 누르자마자 끊기는 것 방지
const PAUSE_CARD_SEC = 2.95; // 영상 끝 멈춤 화면 길이(3초) — 경계 프레임 여유

/** iOS Safari는 webm 녹음이 안 된다 — 되는 포맷을 고른다 (ShortsExperience와 같은 규칙) */
function pickRecordingFormat(): { mimeType: string; ext: string } | null {
  if (typeof MediaRecorder === 'undefined') return null;
  const candidates = [
    { mimeType: 'audio/webm;codecs=opus', ext: 'webm' },
    { mimeType: 'audio/webm', ext: 'webm' },
    { mimeType: 'audio/mp4', ext: 'mp4' },
    { mimeType: 'audio/aac', ext: 'aac' },
    { mimeType: 'audio/ogg;codecs=opus', ext: 'ogg' },
  ];
  for (const c of candidates) {
    try { if (MediaRecorder.isTypeSupported(c.mimeType)) return c; } catch (e) { /* 구형 */ }
  }
  return null;
}

type Stage = 'idle' | 'recording' | 'scoring' | 'result';
type Result = { passed: boolean; heard: boolean; transcript: string } | { error: true };

type Reel = (typeof AI_REELS)[number];

/** 들어올 때마다 순서를 섞는다 (Fisher–Yates) */
function shuffled(list: readonly Reel[]): Reel[] {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// 순서는 브라우저에서만 정한다 — 서버에서 섞으면 화면과 순서가 어긋난다
// (하이드레이션 불일치). 정해지기 전엔 검은 화면 한 프레임.
export default function ReelsPage() {
  const [reels, setReels] = useState<Reel[] | null>(null);
  useEffect(() => { setReels(shuffled(AI_REELS)); }, []);
  if (!reels) return <div className={styles.feed} />;
  return <ReelsFeed reels={reels} />;
}

function ReelsFeed({ reels }: { reels: Reel[] }) {
  const router = useRouter();
  const videoRefs = useRef<(HTMLVideoElement | null)[]>([]);
  const itemRefs = useRef<(HTMLDivElement | null)[]>([]);
  const [active, setActive] = useState(0);
  // 브라우저는 소리 있는 자동재생을 막는다 — 첫 터치로 소리를 켠다.
  const [soundOn, setSoundOn] = useState(false);
  const [paused, setPaused] = useState(false);
  const [ended, setEnded] = useState(false);
  const [stage, setStage] = useState<Stage>('idle');
  const [result, setResult] = useState<Result | null>(null);
  const shownAt = useRef(Date.now());
  const viewFlags = useRef({ triggered: false, completed: false });

  // 녹음
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const vadRef = useRef<{ ctx: AudioContext; timer: ReturnType<typeof setInterval> } | null>(null);
  const maxTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 녹음·채점 회차. 영상을 넘기거나 다시 보면 올려서, 늦게 온 결과를 버린다.
  const tokenRef = useRef(0);

  // 소리 듣기 — 모범 발음(영상에서 외침만 잘라 둔 /ai-reels/<키>_model.mp3)과
  // 방금 녹음한 내 발음. 한 번에 하나만 재생한다.
  const [myUrl, setMyUrl] = useState<string | null>(null);
  const [playing, setPlaying] = useState<'model' | 'mine' | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const stopAudio = () => {
    if (audioRef.current) { try { audioRef.current.pause(); } catch (e) { /* 이미 멈춤 */ } audioRef.current = null; }
    setPlaying(null);
  };
  const playAudio = (which: 'model' | 'mine', url: string) => {
    stopAudio();
    trackEvent({ event: 'reel_action', tab: `${which}:${reels[activeRef.current].key}` });
    const a = new Audio(url);
    audioRef.current = a;
    setPlaying(which);
    const done = () => { if (audioRef.current === a) { audioRef.current = null; setPlaying(null); } };
    a.onended = done;
    a.play().catch((err) => {
      done();
      trackEvent({ event: 'playback_error', tab: `reels:${which}:${String(err?.name || 'unknown')}` });
    });
  };
  const replaceMyUrl = (u: string | null) =>
    setMyUrl((prev) => { if (prev) URL.revokeObjectURL(prev); return u; });

  // 홈에서 넘어왔으면 추적은 이미 켜져 있다 — 체류 시간이 홈에 붙지 않게
  // 여기서 '릴스' 탭으로 바꿔 단다.
  useEffect(() => { initSessionTracking('reels', 'organic'); trackTabEnter('reels'); }, []);

  // 앱을 떠나면(백그라운드·닫기) 보던 릴스를 그 자리에서 기록한다. 넘기거나
  // 뒤로 가기를 해야만 기록되던 탓에 마지막 한 편이 빠지던 문제.
  // 돌아오면 같은 영상의 새 시청으로 다시 잰다.
  const activeRef = useRef(active);
  activeRef.current = active;
  const awayRef = useRef(false);
  useEffect(() => onAppLeave(
    () => {
      if (awayRef.current) return; // hidden 뒤 pagehide — 한 번만
      awayRef.current = true;
      trackClipView({
        clip_id: aiReelClipId(reels[activeRef.current].key),
        dwell_ms: Date.now() - shownAt.current,
        speak_triggered: viewFlags.current.triggered,
        speak_completed: viewFlags.current.completed,
      });
    },
    () => {
      awayRef.current = false;
      shownAt.current = Date.now();
      viewFlags.current = { triggered: false, completed: false };
    },
  ), [reels]);

  // 화면에 60% 이상 보이는 영상이 현재 영상
  useEffect(() => {
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) setActive(Number((e.target as HTMLElement).dataset.idx));
        }
      },
      { threshold: 0.6 },
    );
    itemRefs.current.forEach((el) => el && io.observe(el));
    return () => io.disconnect();
  }, []);

  const cleanupRecording = () => {
    if (vadRef.current) {
      clearInterval(vadRef.current.timer);
      try { vadRef.current.ctx.close(); } catch (e) { /* 이미 닫힘 */ }
      vadRef.current = null;
    }
    if (maxTimerRef.current) { clearTimeout(maxTimerRef.current); maxTimerRef.current = null; }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
  };

  const stopRecording = () => {
    const r = recorderRef.current;
    if (r && r.state !== 'inactive') r.stop();
  };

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
    setEnded(false);
    setStage('idle');
    setResult(null);
    replaceMyUrl(null);
    shownAt.current = Date.now();
    viewFlags.current = { triggered: false, completed: false };
    const leaving = active;
    return () => {
      tokenRef.current += 1;
      stopRecording();
      cleanupRecording();
      stopAudio();
      if (awayRef.current) return; // 앱을 떠날 때 이미 기록했다
      trackClipView({
        clip_id: aiReelClipId(reels[leaving].key),
        dwell_ms: Date.now() - shownAt.current,
        speak_triggered: viewFlags.current.triggered,
        speak_completed: viewFlags.current.completed,
      });
    };
    // soundOn 은 일부러 뺀다 — 소리를 켤 때 영상이 처음으로 돌아가면 안 된다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  const onTap = () => {
    if (ended) return; // 끝난 화면에서는 Speak 패널만 쓴다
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

  const replay = () => {
    const v = videoRefs.current[active];
    if (!v) return;
    trackEvent({ event: 'reel_action', tab: `replay:${reels[active].key}` });
    tokenRef.current += 1;
    stopRecording();
    cleanupRecording();
    stopAudio();
    replaceMyUrl(null);
    setEnded(false);
    setStage('idle');
    setResult(null);
    v.currentTime = 0;
    v.play().catch(() => {});
  };

  const goNext = () => {
    const next = active + 1 < reels.length ? active + 1 : 0;
    itemRefs.current[next]?.scrollIntoView({ behavior: 'smooth' });
  };

  const score = async (idx: number, blob: Blob, ext: string, token: number) => {
    setStage('scoring');
    try {
      const fd = new FormData();
      fd.append('audio', blob, `speech.${ext}`);
      fd.append('clip_id', aiReelClipId(reels[idx].key));
      fd.append('mode', 'reels');
      const controller = new AbortController();
      const t = setTimeout(() => controller.abort(), 12000);
      const res = await fetch('/api/train/speak-score', { method: 'POST', body: fd, signal: controller.signal });
      clearTimeout(t);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (token !== tokenRef.current) return;
      setResult({ passed: !!data.passed, heard: data.heard !== false, transcript: String(data.transcript || '') });
    } catch (err: any) {
      trackEvent({ event: 'score_error', tab: `reels:${String(err?.name || err?.message || 'unknown').slice(0, 40)}` });
      if (token !== tokenRef.current) return;
      setResult({ error: true });
    }
    setStage('result');
  };

  const startSpeak = async () => {
    if (stage === 'recording') { stopRecording(); return; }
    const idx = active;
    viewFlags.current.triggered = true;
    const token = ++tokenRef.current;
    stopAudio(); // 소리가 나는 채로 녹음하면 그 소리가 채점된다
    setResult(null);

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err: any) {
      trackEvent({ event: 'mic_denied', tab: `reels:${String(err?.name || 'unknown')}` });
      alert('마이크 접근이 거부되었습니다. 브라우저 마이크 권한을 허용해 주세요.');
      return;
    }
    streamRef.current = stream;

    try {
      const fmt = pickRecordingFormat();
      const recorder = fmt ? new MediaRecorder(stream, { mimeType: fmt.mimeType }) : new MediaRecorder(stream);
      recorderRef.current = recorder;
      const chunks: Blob[] = [];
      recorder.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data); };
      recorder.onstop = () => {
        cleanupRecording();
        if (token !== tokenRef.current) return;
        const type = fmt?.mimeType || recorder.mimeType || 'audio/webm';
        const ext = fmt?.ext || (type.includes('mp4') ? 'mp4' : type.includes('ogg') ? 'ogg' : 'webm');
        viewFlags.current.completed = true;
        const blob = new Blob(chunks, { type });
        replaceMyUrl(URL.createObjectURL(blob));
        score(idx, blob, ext, token);
      };
      recorder.start();
      setStage('recording');

      // 무음 감지 — 첫 400ms로 주변 소음 바닥을 재고, 말이 끝나면 끊는다.
      try {
        const Ctx: typeof AudioContext = (window as any).AudioContext || (window as any).webkitAudioContext;
        const ctx = new Ctx();
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 1024;
        ctx.createMediaStreamSource(stream).connect(analyser);
        const buf = new Float32Array(analyser.fftSize);
        const startedAt = Date.now();
        let floorSum = 0, floorN = 0, spoke = false, firstLoudAt = 0, lastLoudAt = 0;
        const target = reels[idx].phrase;
        const timer = setInterval(() => {
          analyser.getFloatTimeDomainData(buf);
          let sum = 0;
          for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
          const rms = Math.sqrt(sum / buf.length);
          const age = Date.now() - startedAt;
          if (age < 400) { floorSum += rms; floorN += 1; return; }
          const threshold = Math.max((floorN ? floorSum / floorN : 0.005) * 3, 0.015);
          if (rms > threshold) {
            if (!spoke) firstLoudAt = Date.now();
            spoke = true; lastLoudAt = Date.now(); return;
          }
          if (!spoke || age < REC_MIN_MS) return;
          if (Date.now() - lastLoudAt >= silenceTailMs(target, lastLoudAt - firstLoudAt)) stopRecording();
        }, 50);
        vadRef.current = { ctx, timer };
      } catch (e) { /* 상한 타이머가 받아 준다 */ }

      maxTimerRef.current = setTimeout(stopRecording, REC_MAX_SEC * 1000);
    } catch (err: any) {
      const noRecorder = typeof MediaRecorder === 'undefined';
      trackEvent({ event: 'record_error', tab: `reels:${noRecorder ? 'no_mediarecorder' : String(err?.name || 'unknown')}` });
      alert(noRecorder
        ? '이 브라우저는 녹음을 지원하지 않습니다. Safari 또는 Chrome 최신 버전에서 열어 주세요.'
        : '녹음을 시작할 수 없습니다. 다른 앱이 마이크를 쓰고 있지 않은지 확인해 주세요.');
      cleanupRecording();
      setStage('idle');
    }
  };

  const reel = reels[active];
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();

  return (
    <div className={styles.feed}>
      <div className={styles.topBar}>
        <button type="button" className={styles.back} onClick={() => router.push('/home')} aria-label="홈으로">
          ‹
        </button>
        <span className={styles.title}>릴스 <span className={styles.testTag}>테스트</span></span>
      </div>

      {reels.map((r, i) => (
        <div
          key={r.key}
          className={styles.item}
          data-idx={i}
          ref={(el) => { itemRefs.current[i] = el; }}
          onClick={onTap}
        >
          {/* 화면비 차이로 생기는 빈 곳은 흐린 정지 화면으로 채운다 */}
          <div className={styles.bg} style={{ backgroundImage: `url(/ai-reels/${r.key}.jpg)` }} />
          <video
            ref={(el) => { videoRefs.current[i] = el; }}
            className={styles.video}
            src={`/ai-reels/${r.key}.mp4`}
            poster={`/ai-reels/${r.key}.jpg`}
            playsInline
            muted
            preload={Math.abs(i - active) <= 1 ? 'auto' : 'metadata'}
            // 영상 끝 3초는 "따라 말해 보세요" 멈춤 화면(make_sample.sh가 붙임) —
            // 뜻이 나오는 그 순간부터 Speak 패널을 띄운다. 끝나도 마찬가지.
            onTimeUpdate={(e) => {
              const v = e.currentTarget;
              if (i === active && !ended && v.duration && v.currentTime >= v.duration - PAUSE_CARD_SEC) setEnded(true);
            }}
            onEnded={() => { if (i === active) setEnded(true); }}
          />
          {i === active && !soundOn && !ended && (
            <div className={styles.hint}>🔇 화면을 누르면 소리가 켜져요</div>
          )}
          {i === active && soundOn && paused && !ended && <div className={styles.pauseIcon}>▶</div>}
          {i === 0 && !ended && <div className={styles.swipe}>위로 밀면 다음 영상 ↑</div>}

          {i === active && ended && (
            <>
            {/* 🎤 + 결과는 영상에 새겨진 "따라 말해 보세요" 바로 위에 둔다 */}
            <div className={styles.speakBox} onClick={stop}>
              {stage === 'result' && result && (
                'error' in result ? (
                  <p className={styles.resultBad}>채점이 안 됐어요. 다시 해 주세요.</p>
                ) : result.passed ? (
                  <p className={styles.resultGood}>✓ 통과! <span>{reel.phrase}</span></p>
                ) : !result.heard ? (
                  <p className={styles.resultBad}>소리가 안 들렸어요. 조금 더 크게!</p>
                ) : (
                  <p className={styles.resultBad}>
                    다시 해 볼까요?
                    <span className={styles.heard}>들린 말: “{result.transcript}”</span>
                  </p>
                )
              )}
              {stage === 'recording' && <p className={styles.prompt}>말해 보세요… <span>다 말하면 저절로 멈춰요</span></p>}
              {stage === 'scoring' && <p className={styles.prompt}>듣는 중…</p>}

              <div className={styles.micRow}>
                <button
                  type="button"
                  className={`${styles.side} ${playing === 'model' ? styles.sideOn : ''}`}
                  onClick={() => (playing === 'model' ? stopAudio() : playAudio('model', `/ai-reels/${reel.key}_model.mp3`))}
                  disabled={stage === 'recording' || stage === 'scoring'}
                >
                  <span className={styles.sideIcon}>{playing === 'model' ? '■' : '🔊'}</span>
                  모범 발음
                </button>

                <div className={styles.micCol}>
                  <button
                    type="button"
                    className={`${styles.mic} ${stage === 'recording' ? styles.micOn : ''}`}
                    onClick={startSpeak}
                    disabled={stage === 'scoring'}
                    aria-label={stage === 'recording' ? '녹음 멈추기' : '말하기'}
                  >
                    {stage === 'scoring' ? <span className={styles.spinner} /> : stage === 'recording' ? '■' : '🎤'}
                  </button>
                  <span className={styles.micLabel}>
                    {stage === 'result' ? '다시 말하기' : stage === 'idle' ? 'Speak' : ''}
                  </span>
                </div>

                <button
                  type="button"
                  className={`${styles.side} ${playing === 'mine' ? styles.sideOn : ''}`}
                  onClick={() => (playing === 'mine' ? stopAudio() : myUrl && playAudio('mine', myUrl))}
                  disabled={!myUrl || stage === 'recording' || stage === 'scoring'}
                >
                  <span className={styles.sideIcon}>{playing === 'mine' ? '■' : '▶'}</span>
                  내 발음
                </button>
              </div>
            </div>

            <div className={styles.panelRow} onClick={stop}>
                <button type="button" className={styles.ghost} onClick={replay}>↺ 다시 보기</button>
                <button type="button" className={styles.ghost} onClick={goNext}>
                  {active + 1 < reels.length ? '다음 영상 ↓' : '처음으로 ↑'}
                </button>
            </div>
            </>
          )}
        </div>
      ))}
    </div>
  );
}
