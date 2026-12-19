'use client';

import React, { useState, useEffect, useRef, useMemo } from 'react';
import { flushSync } from 'react-dom';
import { useRouter } from 'next/navigation';
import { getSupabase } from '@/utils/supabase';
import GuideDocent from '@/components/GuideDocent';
import { useShortsMonitor } from '@/hooks/useShortsMonitor';
import styles from '@/app/shorts/ShortsPage.module.css';

// 🎤 챌린지 탭 — 오늘의 랜덤 드릴 (MVP 중고등). 기존 인터뷰 챌린지는
// /challenge 라우트에 코드 보존(추후 상급자 모드로 부활 가능).
import ChallengeDrill from '@/components/ChallengeDrill';
import CollectionBoard from '@/components/CollectionBoard';
import PushSettings from '@/components/PushSettings';
import { isPhoneLandscape, onOrientationChange } from '@/lib/phoneLandscape';
import InquiryForm from '@/components/InquiryForm';
import { STAFF_EMAILS, MIX_PREVIEW_IDS } from '@/lib/staff';
import { splitCaption, captionText } from '@/lib/caption';
import { pickFromPools } from '@/lib/clipLookup';
import { feedRenderCount } from '@/lib/feedWindow';
import { silenceTailMs } from '@/lib/vadTail';
import { orderClips, parseShuffleMode, shuffleModeLabel, type ShuffleMode } from '@/lib/clipShuffle';
import { sortClipsByLevel, getCurrentLevel, clipsOfLevel, getLevels, isLevelCleared, levelLabel, expressionsOfLevel, levelProgress, getUnlockedLevels, expressionKeyOf, passedExpressionKeysByLevel, isExpressionPassedInItsLevel, isExpressionPassed, isCourseComplete, mixFeedOrder } from '@/lib/levels';
import { initSessionTracking, trackTabEnter, trackClipView, trackEvent } from '@/lib/track';

// ── 플레이어 아키텍처: 단일 영구 플레이어 ──────────────────────────
// YouTube 플레이어(iframe)를 딱 1개만 만들어 스크롤 피드 "뒤" 고정 레이어에
// 두고, 클립 전환 시 파괴/재생성 없이 그 하나를 재타깃한다:
//   · 같은 video_id → seekTo(start)만 (즉시 전환)
//   · 다른 video_id → loadVideoById (플레이어는 이미 초기화된 상태)
//
// 왜 이렇게 하는가 — per-clip iframe 방식은 두 함정을 피할 수 없었다:
//   (a) 스크롤 시점 즉석 생성(window=0): 새 iframe이 준비되기 전에 도착 → 검은 화면
//   (b) 이웃 프리로드(window≥1): 우리 콘텐츠는 인터뷰 영상 1개에서 표현 여러 개가
//       나와 인접 클립이 같은 video_id를 공유 → 같은 영상의 동시 중복 임베드 →
//       두 번째 인스턴스부터 검은 화면
// 단일 인스턴스 재타깃은 두 함정 모두 원리적으로 제거한다 (쇼츠형 웹 표준 패턴).
//
// 포인터 모델(정책 준수 유지): 플레이어 레이어(z0)는 pointer-events:auto —
// 네이티브 컨트롤/로고 직접 클릭 가능. 스크롤 컨테이너(z1)는 pointer-events:none
// 이라 터치가 iframe에 도달하고, iframe 위 세로 스와이프는 브라우저 스크롤
// 체이닝으로 부모 스크롤러(컨테이너)를 굴린다(기존 per-clip 구조와 동일한 원리).
// 조작 UI(자막 토글·Speak·칩·스픽 오버레이)만 개별 pointer-events:auto.

// 쇼츠 피드 전체 열람 계정(관리자·QA) — 레벨 게이트 없이 전 클립을 순서대로 본다.
// 일반 유저는 현재 진행 레벨의 클립만 보이고, 레벨 클리어 시 다음 레벨로 전환된다.
// (UX 필터일 뿐 보안 경계가 아님 — 서버 권한은 requireStaffAuth가 별도로 담당)
// 관리자·QA — 목록은 lib/staff 한 곳에서 관리(체험단 분석 제외 목록과 같다)
const PRIVILEGED_FEED_EMAILS = STAFF_EMAILS;

// 관리자가 "일반 유저 시점"으로 보고 있는지 (브라우저에 유지)
const PREVIEW_AS_USER_KEY = 'tal_preview_as_user';
const HANDS_FREE_KEY = 'tal_hands_free';
const SPEAK_HINT_KEY = 'tal_speak_hint_seen';

// 듣기 트랙(인터뷰·라커룸)을 섞는 방식 — 모두에게 적용되는 기본값.
// 'video'(영상 단위) · 'random'(완전 랜덤) · 'run3'(같은 영상 최대 3개 연속).
// 비교와 근거는 lib/clipShuffle 머리 주석.
// 2026-12-14 완전 랜덤으로 바꿨다 — 폰에서 ?shuffle=random 으로 직접 넘겨 보고
// 넘김 속도가 괜찮다고 판단했다. 영상이 몰려 있어 넘길 때 약 2/3~3/4 가
// 다른 영상 전환이다. 느리다는 말이 나오면 'run3' 이 다음 후보다.
const DEFAULT_SHUFFLE_MODE: ShuffleMode = { kind: 'random' };
// 기기별 시험용 덮어쓰기. 주소에 ?shuffle=random 처럼 붙여 한 번 열면 이 기기에
// 저장되고, ?shuffle=off 로 지운다. 덮어쓰기가 있는 동안에만 화면 왼쪽 위에
// 방식과 넘김 시간(실측)을 작게 띄운다 — 폰에서 방식을 고를 숫자를 얻으려고.
const SHUFFLE_OVERRIDE_KEY = 'tal_shuffle_mode';
function readShuffleOverride(): ShuffleMode | null {
  try { return parseShuffleMode(localStorage.getItem(SHUFFLE_OVERRIDE_KEY)); } catch (e) { return null; }
}
const SPEAK_HINT_MS = 5000; // 확인 버튼이 없는 대신 이만큼 뒤 저절로 사라진다

/**
 * 이 브라우저가 실제로 녹음할 수 있는 포맷을 고른다.
 *
 * iOS Safari는 audio/webm을 지원하지 않는다 — webm을 그대로 넘기면
 * MediaRecorder 생성자가 NotSupportedError를 던져 아이폰에서는 말하기를
 * 한 번도 완주할 수 없었다. Safari는 audio/mp4를 지원하므로 먼저 확인한다.
 * 확장자는 STT가 포맷을 판별하는 근거라 MIME과 함께 들고 다녀야 한다.
 */
function pickRecordingFormat(): { mimeType: string; ext: string } | null {
  if (typeof MediaRecorder === 'undefined') return null;
  const candidates: { mimeType: string; ext: string }[] = [
    { mimeType: 'audio/webm;codecs=opus', ext: 'webm' },
    { mimeType: 'audio/webm',             ext: 'webm' },
    { mimeType: 'audio/mp4',              ext: 'mp4'  }, // iOS Safari
    { mimeType: 'audio/aac',              ext: 'aac'  },
    { mimeType: 'audio/ogg;codecs=opus',  ext: 'ogg'  },
  ];
  for (const c of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(c.mimeType)) return c;
    } catch (e) { /* isTypeSupported 자체가 없는 구형 브라우저 */ }
  }
  return null; // 브라우저 기본값에 맡긴다
}

// 스픽 훈련 진행 단계 (clipId별)
//   armed     : pause_at에서 영상이 멈추고 "말하기 시작" 버튼 대기
//   recording : 마이크 녹음 중
//   review    : 녹음 완료 → 내 발음 듣기 / 모범 답안 듣기 / 넘어가기
type SpeakStage = 'armed' | 'recording' | 'review';
// 녹음 종료 — 평소엔 "말이 끝나면" 무음 감지로 끊고, 안 되면 상한으로 끊는다.
// 예전에는 상한(12초)만 있었다. 2단어를 2초에 말하고 10초를 기다리게 되니
// 선수들이 "채점이 안 된다"고 느꼈다(체험단 1일차: 마이크 21 → 녹음완료 11).
const REC_MAX_SEC = 8;        // 안전 상한 — 시끄러운 곳에서 무음 감지가 못 끊을 때
const REC_MIN_MS = 1500;      // 최소 녹음 — 누르자마자 끊기는 것 방지
// 말이 끝난 뒤 몇 ms 조용하면 끊을지는 표현 길이에 맞춰 정한다(lib/vadTail).

// ⑥ 연속 학습: 오늘의 스픽 훈련 목표 시청 시간(초)
const DAILY_GOAL_SEC = 120;


// 레벨 클리어 축하 종이 꽃가루 색
const CELEBRATE_COLORS = ['#0A228F', '#2563eb', '#fbbf24', '#f59e0b', '#10b981', '#93c5fd'];
// 오늘 날짜 키 (KST 기준 로컬 저장용)
function todayKey() {
  const kst = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Seoul' }));
  return `${kst.getFullYear()}-${String(kst.getMonth() + 1).padStart(2, '0')}-${String(kst.getDate()).padStart(2, '0')}`;
}

function getYoutubeId(url: string) {
  if (!url) return '';
  const regExp = /^.*(?:(?:youtu\.be\/|v\/|vi\/|u\/\w\/|embed\/|shorts\/)|(?:(?:watch)?\?v(?:i)?=|\&v(?:i)?=))([^#\&\?]*).*/;
  const match = url.match(regExp);
  return (match && match[1].length === 11) ? match[1] : '';
}

// 유튜브 공개 썸네일 — 로딩 갭 마스킹 포스터 및 프리로드용.
// mqdefault(320×180)는 모든 영상에 존재하는 16:9 프레임이라 영상과 비율이
// 맞는다(hqdefault는 4:3이라 검은 띠가 생겨 영상 레터박스와 어긋난다).
function thumbUrl(videoId: string) {
  return videoId ? `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg` : '';
}

/**
 * 홈 분류 런처 — 세 분류와 각각의 소리 조건.
 *
 * 2026-12-04에 확정한 B안이다. 합숙방에서 폰을 켠 선수가 가장 먼저 알고 싶은
 * 것은 "소리를 내야 하나"다 — 체험단 20명 중 15명이 마이크를 한 번도 누르지
 * 않았는데 체류 시간은 같았다. 그래서 카드마다 🎤/🎧를 붙여, 세 줄을
 * 내려보는 것만으로 답이 나오게 한다.
 *
 * types 는 시트의 `type` 칸(sheets.ts 의 ClipType)이다. 경기 카드만 둘을
 * 묶는다 — 운영 중인 95개가 training 88 + match 7 로 섞여 있지만 선수에게는
 * 둘 다 "그라운드에서 쓰는 말"이라, 나눠 보여줄 이유가 없다.
 */
const FEED_GROUPS = [
  {
    key: 'pitch', label: '경기', sound: '🎤',
    desc: '그라운드에서 쓰는 말 · 소리 내서 따라 말해요',
    types: ['training', 'match'] as const,
  },
  {
    key: 'interview', label: '인터뷰', sound: '🎧',
    desc: '경기 후 인터뷰 · 듣기만 해도 돼요',
    types: ['interview'] as const,
  },
  {
    key: 'locker', label: '라커룸', sound: '🎧',
    desc: '감독의 팀 토크 · 듣기만 해도 돼요',
    types: ['off_pitch'] as const,
  },
] as const;

type FeedGroup = (typeof FEED_GROUPS)[number];

export default function ShortsPage() {
  const router = useRouter();
  const [clips, setClips] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  // 'challenge'는 코드만 남겨둔 보류 기능 — 탭 바·홈 어디에서도 진입로를 주지
  // 않으므로 현재 도달 불가다. 재개할 때 탭 버튼만 되살리면 된다.
  const [activeTab, setActiveTab] = useState<'home' | 'shorts' | 'challenge' | 'collection' | 'my'>('home');
  const [guideOpen, setGuideOpen] = useState(false);

  // 시트의 speak_mode 를 피드가 지킨다.
  //
  // 이 컴포넌트는 speak_mode 를 전혀 읽지 않았다. 말하기 여부는 선수가 🎙️를
  // 눌렀는지로만 갈렸고, pause_at 이 비면 '시작+2.5초'로 떨어졌다. 그래서
  // 듣기 전용으로 올린 클립도 피드에 뜨면 🎙️ 버튼이 보이고, 엉뚱한 지점에서
  // 멈춘다. 라커룸과 인터뷰는 듣기만 하는 분류라 이걸 먼저 막아야 한다.
  //
  // sheets.ts 가 빈 칸을 false 로 바꿔 주므로 === true 로 본다. 빈 칸을
  // '말하기 가능'으로 보면 시트에 TRUE 를 적는 일이 무의미해진다.
  const isSpeakable = (clip: any) => clip?.speak_mode === true;

  // 클립별 스픽 모드 (1회성): 쇼츠 피드에서 🎙️ 버튼을 누른 영상만 true.
  // true인 동안 1회차·1배속 고정 + pause_at 자동 정지가 활성화되고,
  // 발화 종료(넘어가기)·다른 영상으로 스크롤 시 false(쇼츠 모드)로 복귀한다.
  const [speakMode, setSpeakMode] = useState<Record<string, boolean>>({});
  const speakModeRef = useRef<Record<string, boolean>>({});
  const setClipSpeakMode = (clipId: string, on: boolean) => {
    speakModeRef.current = { ...speakModeRef.current, [clipId]: on };
    setSpeakMode(prev => ({ ...prev, [clipId]: on }));
  };
  const [myStats, setMyStats] = useState<any>(null);
  const [myLoading, setMyLoading] = useState<boolean>(false);
  const [shareMsg, setShareMsg] = useState<string>('');
  // ── 자동 갱신 ──────────────────────────────────────────────
  // 이미 앱을 열어 둔 선수에게는 새 배포가 닿지 않는다. 다른 앱을 보다
  // 돌아오는 순간(어차피 흐름이 끊긴 때)에 배포가 바뀌었는지 보고 조용히
  // 다시 읽는다. 계속 보고 있는 중에는 건드리지 않는다 — 화면이 갑자기
  // 깜빡이는 쪽이 더 나쁘다.
  const appVersionRef = useRef<string | null>(null);
  useEffect(() => {
    let alive = true;
    const readVersion = async (): Promise<string | null> => {
      try {
        const r = await fetch('/api/version', { cache: 'no-store' });
        if (!r.ok) return null;
        const j = await r.json();
        return typeof j?.v === 'string' ? j.v : null;
      } catch (e) { return null; }
    };

    (async () => {
      const v = await readVersion();
      if (alive && v) appVersionRef.current = v;
    })();

    const onVisible = async () => {
      if (document.visibilityState !== 'visible') return;
      // 말하는 중에는 절대 새로고침하지 않는다 — 녹음과 채점이 통째로 날아간다.
      if (mediaRecorderRef.current) return;
      if (Object.values(speakStageRef.current).some(Boolean)) return;
      const v = await readVersion();
      if (!alive || !v || !appVersionRef.current) return;
      if (v !== appVersionRef.current) window.location.reload();
    };

    document.addEventListener('visibilitychange', onVisible);
    return () => { alive = false; document.removeEventListener('visibilitychange', onVisible); };
  }, []);

  // ── 말하기 안내 ────────────────────────────────────────────
  // 체험단 1일차: 21명이 영상을 평균 23개씩 봤는데 🎙️를 누른 사람은 5명뿐이었다.
  // 관심이 없는 게 아니라 "눌러야 하는 줄 몰랐다"에 가깝다. 처음 한 번만,
  // 버튼 바로 위에 띠로 알려 주고 저절로 사라지게 한다(확인 버튼 없음).
  const [showSpeakHint, setShowSpeakHint] = useState(false);
  useEffect(() => {
    try { if (localStorage.getItem(SPEAK_HINT_KEY) !== '1') setShowSpeakHint(true); } catch (e) {}
  }, []);
  const dismissSpeakHint = () => {
    setShowSpeakHint(false);
    try { localStorage.setItem(SPEAK_HINT_KEY, '1'); } catch (e) {}
  };
  // 쇼츠를 실제로 보고 있을 때만 시간을 센다 — 홈 탭에 머무는 동안
  // 8초가 흘러 버리면 정작 피드에 왔을 때 안내가 없다.
  useEffect(() => {
    if (!showSpeakHint || activeTab !== 'shorts') return;
    const t = setTimeout(dismissSpeakHint, SPEAK_HINT_MS);
    return () => clearTimeout(t);
  }, [showSpeakHint, activeTab]);

  // 문의하기 — 펼침 상태와 기기 한 줄. navigator는 SSR에 없으므로 마운트 후 채운다.
  const [contactOpen, setContactOpen] = useState(false);
  const [deviceLine, setDeviceLine] = useState('');
  useEffect(() => {
    try {
      const ua = navigator.userAgent;
      const os = /iPhone|iPad|iPod/.test(ua) ? 'iPhone' : /Android/.test(ua) ? 'Android' : '기타';
      const browser = /KAKAOTALK/i.test(ua) ? '카카오톡 안'
        : /CriOS|Chrome/.test(ua) ? 'Chrome'
        : /Safari/.test(ua) ? 'Safari' : '기타';
      const installed = window.matchMedia?.('(display-mode: standalone)').matches
        || (navigator as any).standalone === true;
      setDeviceLine(`${os} · ${browser} · ${installed ? '홈 화면 설치됨' : '브라우저'}`);
    } catch (e) {}
  }, []);
  // 스픽 성공한 clip_id 집합 (표현 레벨 계산용)
  const [passedClips, setPassedClips] = useState<Set<string>>(new Set());
  // 도장판(🟡) 판정용: 시도(성공 여부 무관) 이력이 있는 clip_id
  const [attemptedIds, setAttemptedIds] = useState<Set<string>>(new Set());
  // 오늘 세션에서 새로 완료한 표현 — Collection 하이라이트용
  const [todayPassed, setTodayPassed] = useState<Set<string>>(new Set());
  // Collection 카드 탭 → 단일 표현 연습 모드
  const [practiceClip, setPracticeClip] = useState<any | null>(null);
  // 피드 권한 판별용 (관리자·QA = 전체 열람)
  const [userEmail, setUserEmail] = useState<string>('');
  // 쇼츠 speak로 레벨을 완성한 순간 띄우는 축하 (레벨업의 유일한 성취 순간)
  const [celebrateLevel, setCelebrateLevel] = useState<string | null>(null);
  // 저장(북마크)한 clip_id 집합 — 우측 레일 저장 버튼 + 마이 탭 "저장한 영상"
  const [savedClips, setSavedClips] = useState<Set<string>>(new Set());
  // 저장 피드 모드 — 마이 탭 썸네일 탭 시 진입. 진입 시점의 저장 목록을
  // 스냅샷으로 고정해(재생 중 언세이브해도 카드가 튀지 않음) 쇼츠 플레이어로
  // 스와이프해 본다. null이면 일반(레벨 게이트) 피드.
  const [savedFeedSnapshot, setSavedFeedSnapshot] = useState<any[] | null>(null);
  // 분류 피드 — 홈 런처에서 인터뷰·라커룸을 고르면 레벨 게이트 없이 그 분류만
  // 보여준다. 경기 카드는 지금의 쇼츠 피드(레벨 게이트)로 그냥 들어간다 —
  // 1주차 리텐션 측정이 그 게이트를 전제로 돌고 있어 건드리지 않는다.
  const [groupFeed, setGroupFeed] = useState<{ group: FeedGroup; clips: any[] } | null>(null);
  // 전체 랜덤 피드 — 모든 스텝을 끝낸 선수가 이어서 보는 피드(2026-12-19).
  // 끝낸 뒤에는 마지막 스텝 3개만 계속 돌아서 할 게 없었다. 섞은 순서를 clip_id
  // 로만 들고 있는다 — 시트에서 끈 클립은 목록 새로고침 때 저절로 빠진다.
  const [mixIds, setMixIds] = useState<string[] | null>(null);
  // 전체 랜덤 미리보기(/home?preview=mix, 대표 계정만 — lib/staff)
  const [mixPreview, setMixPreview] = useState(false);
  const mixPreviewRef = useRef(false);
  // 홈 런처에서 고른 카드 (아직 "시작하기"를 누르지 않은 상태)
  const [pickedGroup, setPickedGroup] = useState<string>(FEED_GROUPS[0].key);
  // 런처용 전체 목록. 쇼츠 피드(clips)는 `speak=1` 로 받아 말하기 클립만 들어
  // 있어서, speak_mode 가 꺼진 라커룸·인터뷰는 그 요청에 애초에 잡히지 않는다.
  // clips 에 합치면 레벨 진행·도장판의 분모가 바뀌므로 따로 둔다.
  const [catalog, setCatalog] = useState<any[]>([]);
  const catalogRef = useRef<any[]>([]);
  useEffect(() => { catalogRef.current = catalog; }, [catalog]);
  // 공유(클립 링크) 후 클립보드 폴백 시 잠깐 뜨는 안내
  const [railToast, setRailToast] = useState('');
  const [activePresetId, setActivePresetId] = useState<string>('');
  const [playerId, setPlayerId] = useState<string | null>(null);
  

  // 플레이어 제어 및 상태
  const [isApiReady, setIsApiReady] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [hasInteracted, setHasInteracted] = useState(false);
  // 콜백/타이머 내부에서 최신 상호작용 여부를 읽기 위한 ref 미러.
  // 브라우저 자동재생 정책상 사용자 제스처 전에는 unMute()가 무시되므로,
  // 제스처가 발생하기 전에는 muted 자동재생만 하고 unMute를 호출하지 않는다.
  const hasInteractedRef = useRef(false);
  // 활성 클립의 "실제" 음소거 여부 — 폴링으로 동기화한다.
  // 기기(특히 iOS)에 따라 전환 시 프로그램적 unMute가 무시될 수 있어,
  // hasInteracted 플래그가 아닌 플레이어의 isMuted()가 진실이다.
  // 이 값이 true인 동안 "🔇 탭하여 소리 켜기" 칩을 영상마다 노출한다.
  const [isSoundMuted, setIsSoundMuted] = useState(true);
  // 사용자가 🔊 버튼으로 "직접" 끈 상태. 자동재생 때문에 꺼진 것(isSoundMuted)과
  // 구분한다 — 직접 끈 동안은 다음 클립에서 소리를 되살리지 않고, "탭하여 소리
  // 켜기" 칩도 띄우지 않는다. 앱을 다시 열면 풀린다(다음 날 "소리가 고장났다"로
  // 읽히지 않게 저장하지 않는다).
  //
  // 왜 필요한가: YouTube 정책 가이드는 볼륨 조절을 없애면 안 되는 표준 기능으로
  // 꼽는다. controls:0 이라 유튜브 볼륨 버튼이 없고, 예전엔 소리를 한 번 켜면
  // 앱 안에서 다시 끌 방법이 없었다. 음소거 오버레이는 가이드가 허용하는 종류다.
  const [userMuted, setUserMuted] = useState(false);
  const userMutedRef = useRef(false);

  // 섞기 시험 모드(?shuffle=…) — 켜져 있을 때만 넘김 시간을 잰다.
  // 스와이프로 activateClip 이 불린 순간부터 앞 플레이어가 PLAYING 이 될 때까지.
  const [shuffleTest, setShuffleTest] = useState<ShuffleMode | null>(null);
  const switchProbeRef = useRef<{ t0: number; sameVideo: boolean } | null>(null);
  const shuffleTestRef = useRef(false); // activateClip 은 effect 안 클로저에서도 불려 state 대신 ref
  const [switchStats, setSwitchStats] = useState({ lastMs: 0, lastSame: true, sameN: 0, sameSum: 0, diffN: 0, diffSum: 0 });
  useEffect(() => {
    try {
      const q = new URLSearchParams(window.location.search).get('shuffle');
      if (q === 'off') localStorage.removeItem(SHUFFLE_OVERRIDE_KEY);
      else if (q && parseShuffleMode(q)) localStorage.setItem(SHUFFLE_OVERRIDE_KEY, q.toLowerCase());
    } catch (e) {}
    const o = readShuffleOverride();
    shuffleTestRef.current = !!o;
    setShuffleTest(o);
  }, []);

  // 모범답안 억양 선택 (AI TTS: 미국식/영국식) — localStorage에 유지
  const [accent, setAccentState] = useState<'us' | 'uk'>('us');
  // AI 모범 답안 재생에 실패한 클립 → "모범 답안 준비 중" 표시.
  // 예전엔 실패하면 영상 구간을 소리와 함께 재생했는데, 그때 흰 Speak 패널이
  // 영상을 덮고 있어 "가려진 플레이어의 소리만" 나갔다(Developer Policies
  // III.I.9 화면에 없는 플레이어 재생, III.I.7 오디오 분리 사용). 폴백을 없앴다.
  const [modelPending, setModelPending] = useState<Record<string, boolean>>({});
  const modelAudioRef = useRef<HTMLAudioElement | null>(null);
  useEffect(() => {
    const saved = typeof window !== 'undefined' ? localStorage.getItem('tal_accent') : null;
    if (saved === 'us' || saved === 'uk') setAccentState(saved);
  }, []);
  const setAccent = (a: 'us' | 'uk') => {
    setAccentState(a);
    try { localStorage.setItem('tal_accent', a); } catch (e) {}
  };
  const [isListOpen, setIsListOpen] = useState(false);
  // 진행 칩 펼침 — 이번 스텝의 표현 목록(무엇을 했고 무엇이 남았나)
  const [progressOpen, setProgressOpen] = useState(false);
  const [subtitleOn, setSubtitleOn] = useState(true);
  const [selectedClub, setSelectedClub] = useState<'tottenham' | 'mancity' | 'realmadrid'>('tottenham');

  // 스픽 훈련 상태 (clipId별)
  const [speakStage, setSpeakStage] = useState<Record<string, SpeakStage>>({});
  const [recElapsed, setRecElapsed] = useState<number>(0);
  const [myAudioUrl, setMyAudioUrl] = useState<string | null>(null);
  // "내 발음" 재생이 실패했을 때 리뷰 화면에 띄우는 안내 (예전엔 에러를 삼켜 버튼이 먹통처럼 보였다)
  const [playMsg, setPlayMsg] = useState('');
  const [seqResult, setSeqResult] = useState<{ [presetId: string]: 'pass' | 'fail' | null }>({});
  // 채점 단어별 피드백 (clipId별): target 단어 순서대로 [{w, ok}]
  const [wordFeedback, setWordFeedback] = useState<Record<string, { w: string; ok: boolean }[]>>({});
  // 소리가 아예 안 잡힌 시도 — "틀렸다"와 구분해 안내한다. 둘을 같은 빨간
  // 화면으로 보여주면 선수는 자기 발음이 틀린 줄 알고 같은 표현을 반복한다
  // (실측: 잡소리가 싱할라어로 받아적혀 user-clip-124를 6번 다시 말함).
  const [notHeard, setNotHeard] = useState<Record<string, boolean>>({});
  // 틀렸을 때(또는 채점이 안 됐을 때) 표현 위에 띄우는 한 줄. 예전엔 ↻ 배지와
  // 회색 단어뿐이라 "아무것도 안 뜬다"로 읽혔다(12/15 폰 테스트).
  const [failNote, setFailNote] = useState<Record<string, string>>({});
  // clipId별 "이번 클립 스픽 완료" 여부 — 완료 후엔 pause_at 자동정지를 재발동하지 않는다
  const [spokenDone, setSpokenDone] = useState<Record<string, boolean>>({});

  // 핸즈프리: 합격 후 자동으로 다음 클립으로 넘어감
  // 선택을 localStorage에 유지한다. 앱을 다시 열 때마다 OFF로 돌아가면 쓰는
  // 선수가 매 세션 다시 눌러야 해서, 실제로 쓰이는지조차 알 수 없었다.
  const [handsFree, setHandsFree] = useState<boolean>(false);
  const handsFreeRef = useRef(false);
  // 핸즈프리 자동 넘김 예약 — 채점 화면을 한 번이라도 누르면 취소한다.
  // 예전엔 통과 1.5초 뒤 무조건 넘어가서 "내 발음"을 누를 틈이 없었다(12/15).
  const autoNextTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 채점 결과가 오기 전(로딩 중)에 누른 것도 "잠깐 볼게"로 친다 — 그땐 아직
  // 취소할 예약이 없어서, 이 표시가 없으면 결과가 오자마자 넘어가 버린다.
  const reviewTouchedRef = useRef(false);
  const cancelAutoNext = () => {
    if (autoNextTimerRef.current) { clearTimeout(autoNextTimerRef.current); autoNextTimerRef.current = null; }
  };
  const onReviewPointerDown = () => {
    if (speakStageRef.current[activePresetIdRef.current] === 'review') reviewTouchedRef.current = true;
    cancelAutoNext();
  };
  useEffect(() => { handsFreeRef.current = handsFree; }, [handsFree]);
  useEffect(() => {
    try { setHandsFree(localStorage.getItem(HANDS_FREE_KEY) === '1'); } catch (e) {}
  }, []);
  const toggleHandsFree = () => {
    setHandsFree(prev => {
      const next = !prev;
      try { localStorage.setItem(HANDS_FREE_KEY, next ? '1' : '0'); } catch (e) {}
      return next;
    });
  };

  // ⑥ 연속 학습 카운트다운 (오늘 스픽 활성 시청 누적초 → 일일 목표)
  const [dailyStudied, setDailyStudied] = useState<number>(0);
  const [goalCelebrated, setGoalCelebrated] = useState<boolean>(false);
  const dailyStudiedRef = useRef(0);
  const isPlayingRef = useRef(false);
  useEffect(() => { isPlayingRef.current = isPlaying; }, [isPlaying]);

  // 로딩 갭 마스킹(접근 A): 다른 video_id로 전환해 loadVideoById가 새 영상을
  // 버퍼링하는 동안 검은 화면 대신 그 클립의 유튜브 썸네일을 포스터로 덮는다.
  // PLAYING 진입 시 제거. 같은 영상 seekTo(즉시 전환)에는 띄우지 않는다.
  const [posterUrl, setPosterUrl] = useState<string>('');

  const [scores, setScores] = useState<Record<string, number>>({});

  const activePresetIdRef = useRef<string>('');
  const containerRef = useRef<HTMLDivElement | null>(null);

  // ── 제한된 2-플레이어 풀 ────────────────────────────────────
  // 예전 "클립마다 플레이어(N개)" 지옥과 달리, 정확히 2개만 둔다.
  //   front = 보이며 재생 중. 소리·모니터·스픽 오버레이를 "전부 여기만" 소유.
  //   back  = 가려진 채(opacity 0) 다음 클립을 불러만 둔다(cue — 재생하지 않음).
  // 스크롤로 다른 영상으로 넘어갈 때 back(이미 cue)을 앞으로 스왑 → 거기서 버퍼링 시작.
  // 보이지 않는 플레이어는 재생하지 않는다 — prepareBack·onState 주석 참고.
  // 같은 video_id(클러스터)는 스왑 없이 front에서 seekTo로 즉시.
  const playerARef = useRef<any>(null);
  const playerBRef = useRef<any>(null);
  const frontIsARef = useRef(true);            // true = A가 front
  const getPlayer = () => (frontIsARef.current ? playerARef.current : playerBRef.current);
  const getBackPlayer = () => (frontIsARef.current ? playerBRef.current : playerARef.current);
  const loadedVideoIdRef = useRef<string>('');  // front에 로드된 video_id
  const backVideoIdRef = useRef<string>('');    // back에 불러둔(cue) video_id
  const backReadyRef = useRef(false);           // back에 다음 영상이 올라갔는가(CUED)
  const backStartRef = useRef<number>(-1);      // back을 cue한 시작 초
  const soundRestoreTriedRef = useRef<Record<string, boolean>>({}); // clipId → unMute 시도 1회 제한

  // 폰을 가로로 눕히면 재생을 멈춘다. RotateGuard(layout)가 <main> 을 숨기지만
  // 숨기기만 하면 소리가 계속 나고, "화면에 없는 플레이어가 재생"하는 상태가 된다
  // (Developer Policies III.I.9). 판정은 RotateGuard 와 같은 isPhoneLandscape.
  useEffect(() => {
    const pauseIfLandscape = () => {
      if (!isPhoneLandscape()) return;
      try { playerARef.current?.pauseVideo?.(); } catch (e) {}
      try { playerBRef.current?.pauseVideo?.(); } catch (e) {}
    };
    pauseIfLandscape();
    const off = onOrientationChange(pauseIfLandscape);
    window.addEventListener('resize', pauseIfLandscape);
    return () => { off(); window.removeEventListener('resize', pauseIfLandscape); };
  }, []);

  // 어느 host가 앞/뒤인지 DOM 스타일로 직접 토글(React 리렌더 없이 — YT가
  // host 자식 iframe을 직접 관리하므로 재조정 충돌을 피한다).
  const applyFrontVisual = () => {
    const aFront = frontIsARef.current;
    const a = document.getElementById('yt-host-a');
    const b = document.getElementById('yt-host-b');
    if (a) { a.style.opacity = aFront ? '1' : '0'; a.style.zIndex = aFront ? '2' : '0'; a.style.pointerEvents = aFront ? 'auto' : 'none'; }
    if (b) { b.style.opacity = aFront ? '0' : '1'; b.style.zIndex = aFront ? '0' : '2'; b.style.pointerEvents = aFront ? 'none' : 'auto'; }
  };

  // 클립 찾기 — 지금 보고 있는 피드가 먼저다.
  //
  // clipsRef 는 쇼츠 피드(`/api/content/items?speak=1`)라 말하기 클립만 들어
  // 있다. 거기서만 찾으면 분류 피드에서 activateClip 이 클립을 못 찾고 그대로
  // return 해버려서, 자막은 인터뷰·라커룸 것인데 영상은 직전에 보던 경기
  // 영상이 그대로 남는다(실측 2026-12-09). 스크롤해도 매번 같은 곳에서
  // 막히므로 영상이 끝까지 안 바뀐다.
  const findClip = (clipId: string) =>
    pickFromPools<any>([feedClipsRef.current, clipsRef.current, catalogRef.current], clipId);

  // 다음 클립을 back에 "불러오기만" 한다(cueVideoById — 재생하지 않는다).
  // 다음이 같은 영상(seek 즉시)이면 생략.
  //
  // 2026-12-10 까지는 back 을 음소거·투명(opacity 0) 상태로 최대 12초 "재생"해
  // 버퍼를 채웠다(스와이프 전환 ~2초 → ~1초). 근거 문서가 RMF 를 "동시 자동재생
  // 최대 2개"로 옮겨 적었는데, 원문은 "more than one ... simultaneously" 금지
  // = 1개다. 또 RMF 는 "플레이어가 절반 이상 보이기 전엔 자동재생을 시작하지
  // 말 것"을 요구하는데 back 은 0% 보이는 채로 재생을 시작했다(Developer
  // Policies III.I.9 "화면에 표시되지 않는 플레이어로 재생"과도 닿는다).
  // 음소거·버퍼링 목적의 예외는 어디에도 없다.
  //
  // cue 는 재생하지 않으므로 세 조항 모두에서 벗어난다. 대신 버퍼는 채우지
  // 못한다(실측: CUED 상태 loadedFraction 0) — 스왑 시점에 버퍼링이 시작된다.
  // 플레이어 생성·영상 메타·썸네일은 미리 끝나 있어 ③(새로 로드)보다는 빠르다.
  const prepareBack = (currentClipId: string) => {
    const back = getBackPlayer();
    if (!back || !back.cueVideoById) return;
    const list = feedClipsRef.current.length > 0 ? feedClipsRef.current : feedClips;
    const idx = list.findIndex((c: any) => c.clip_id === currentClipId);
    const next = idx >= 0 ? list[idx + 1] : null;
    if (!next) { backVideoIdRef.current = ''; backReadyRef.current = false; return; }
    const nextVid = getYoutubeId(next.youtube_url);
    const nextStart = Number(next.start_sec || 0);
    // 다음이 front와 같은 영상 → seekTo로 즉시라 미리 불러둘 필요 없음
    if (!nextVid || nextVid === loadedVideoIdRef.current) {
      backVideoIdRef.current = ''; backReadyRef.current = false; return;
    }
    if (backVideoIdRef.current === nextVid) return; // 이미 준비/준비 중
    backVideoIdRef.current = nextVid;
    backReadyRef.current = false;
    console.log('[Shorts] 다음 클립 불러오기(재생 없음) — 다음=' + next.clip_id + ' video=' + nextVid);
    try {
      back.mute();
      // 재생하지 않는다 — onState(back, CUED) 에서 backReady 를 세운다.
      backStartRef.current = nextStart;
      back.cueVideoById({ videoId: nextVid, startSeconds: nextStart });
    } catch (e) {}
  };

  // 재생 감시 엔진 (배속 3단계 전이 · pause_at 자동 정지 · 버퍼링 가드)
  const monitor = useShortsMonitor();

  const activeRecordIntervalRef = useRef<any>(null);
  const modelWatchRef = useRef<any>(null);      // (예전 영상 소리 폴백용 감시 인터벌 — 정리 코드만 남음)
  const myAudioElRef = useRef<HTMLAudioElement | null>(null); // 내 발음 재생 엘리먼트
  const myAudioUrlRef = useRef<string | null>(null);
  // 녹음 URL 교체 — 이전 blob URL 해제는 여기서만 한다. 예전엔
  // setMyAudioUrl(prev => { revokeObjectURL(prev); ... }) 처럼 상태 업데이터
  // 안에서 해제했는데, 업데이터는 순수해야 한다(React가 다시 실행할 수 있어
  // 방금 만든 URL을 해제해 버릴 여지가 생긴다).
  const replaceMyAudioUrl = (next: string | null) => {
    const prev = myAudioUrlRef.current;
    if (prev && prev !== next) { try { URL.revokeObjectURL(prev); } catch (e) {} }
    myAudioUrlRef.current = next;
    setMyAudioUrl(next);
    setPlayMsg('');
  };

  // onError 자동 복구용 — 재생 불가 클립을 자동으로 넘길 때, 연속 실패가
  // 무한 스킵으로 번지지 않게 막는다. 정상 재생(PLAYING) 진입 시 0으로 리셋.
  const errorSkipCountRef = useRef(0);

  // ── 클립 시청 추적 (체험단 분석: 클립별 체류 · Speak 포기율) ──────
  // 클립이 활성화된 시각과 그 클립에서 Speak를 눌렀는지/녹음까지 갔는지를
  // 들고 있다가, 비활성화되는 순간(다음 클립·탭 이탈·앱 종료) 1건 기록한다.
  const clipViewRef = useRef<{ clipId: string; startedAt: number; triggered: boolean; completed: boolean } | null>(null);

  /** 현재 보고 있던 클립의 시청 기록을 마감해 전송 버퍼에 넣는다 */
  const closeClipView = () => {
    const cv = clipViewRef.current;
    if (!cv) return;
    clipViewRef.current = null;
    trackClipView({
      clip_id: cv.clipId,
      dwell_ms: Date.now() - cv.startedAt,
      speak_triggered: cv.triggered,
      speak_completed: cv.completed,
    });
  };

  /** 새 클립 시청 시작 (이전 것은 마감) */
  const openClipView = (clipId: string) => {
    closeClipView();
    clipViewRef.current = { clipId, startedAt: Date.now(), triggered: false, completed: false };
  };

  // 녹음 관련 Refs
  const streamRef = useRef<MediaStream | null>(null);
  // 무음 감지 — 녹음 스트림의 음량을 재서 말이 끝나는 순간을 잡는다.
  const vadRef = useRef<{ ctx: AudioContext; timer: ReturnType<typeof setInterval> } | null>(null);
  const stopVad = () => {
    if (!vadRef.current) return;
    clearInterval(vadRef.current.timer);
    try { vadRef.current.ctx.close(); } catch (e) {}
    vadRef.current = null;
  };
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  // 이번 녹음에 실제로 쓴 포맷 — Blob·업로드 파일명에 그대로 따라가야 한다
  const recordFormatRef = useRef<{ mimeType: string; ext: string } | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);

  // 배속 (현재 재생 위치 currentTime은 더 이상 부모 state로 두지 않는다 —
  // 진행바는 ClipProgressBar가 자체 rAF로 폴링하므로 매 프레임 리렌더 제거)
  const [phases, setPhases] = useState<Record<string, number>>({});
  const [playbackRates, setPlaybackRates] = useState<Record<string, number>>({});

  // 감시 루프 콜백은 항상 아래 ref들을 통해 최신값을 읽는다 (stale closure 방지).
  const phasesRef = useRef<Record<string, number>>({});
  const activeTabRef = useRef(activeTab);
  const speakStageRef = useRef<Record<string, SpeakStage>>({});
  const spokenDoneRef = useRef<Record<string, boolean>>({});
  // 이미 통과한 "표현"들 — 같은 말의 다른 장면에서 말하기를 또 강요하지 않으려고
  // 클립이 아니라 표현 단위로 들고 있는다.
  // 레벨 → 그 레벨에서 통과한 표현 키. 같은 스텝의 중복 장면만 말하기를 면제한다.
  const passedExprRef = useRef<Map<string, Set<string>>>(new Map());
  const clipsRef = useRef<any[]>([]);

  useEffect(() => { phasesRef.current = phases; }, [phases]);
  useEffect(() => { activeTabRef.current = activeTab; }, [activeTab]);
  useEffect(() => { speakStageRef.current = speakStage; }, [speakStage]);
  useEffect(() => { spokenDoneRef.current = spokenDone; }, [spokenDone]);
  // 렌더에서도 읽어야 해서(중복 장면의 Speak 버튼 숨김) ref 대신 memo로 둔다.
  // ref는 값이 바뀌어도 리렌더를 일으키지 않아 화면이 갱신되지 않는다.
  const passedExprByLevel = useMemo(
    () => passedExpressionKeysByLevel(clips, passedClips),
    [clips, passedClips],
  );
  useEffect(() => { passedExprRef.current = passedExprByLevel; }, [passedExprByLevel]);
  useEffect(() => { clipsRef.current = clips; }, [clips]);
  const passedClipsRef = useRef<Set<string>>(new Set());
  useEffect(() => { passedClipsRef.current = passedClips; }, [passedClips]);

  // ⑥ 오늘 훈련 활성 시청 누적초 로드 + 1초 틱 (통합 쇼츠 탭 재생 중일 때 증가)
  useEffect(() => {
    const key = `tal_speak_secs_${todayKey()}`;
    const goalKey = `tal_speak_goal_${todayKey()}`;
    const saved = Number(localStorage.getItem(key) || '0');
    dailyStudiedRef.current = saved;
    setDailyStudied(saved);
    setGoalCelebrated(localStorage.getItem(goalKey) === '1');

    // 성능: 매초 setState하면 이 큰 컴포넌트(카드 14장 포함)가 초당 1회
    // 전체 리렌더돼 스크롤과 겹칠 때 프레임 드랍의 원인이 된다. 초 누적은
    // ref+localStorage로만 하고, 화면 게이지 갱신(setState)은 5초마다 한 번
    // 또는 목표 달성 순간에만 한다("N초 남음"은 초 단위 정확도가 UX에
    // 중요하지 않은 진행 게이지라 5초 스텝으로도 체감 차이가 없다).
    const id = setInterval(() => {
      if (activeTabRef.current === 'shorts' && isPlayingRef.current) {
        const v = dailyStudiedRef.current + 1;
        dailyStudiedRef.current = v;
        localStorage.setItem(key, String(v));
        if (v >= DAILY_GOAL_SEC && localStorage.getItem(goalKey) !== '1') {
          localStorage.setItem(goalKey, '1');
          setDailyStudied(v);      // 목표 달성 순간은 즉시 반영
          setGoalCelebrated(true);
        } else if (v % 5 === 0) {
          setDailyStudied(v);      // 그 외에는 5초마다만 게이지 갱신
        }
      }
    }, 1000);
    return () => clearInterval(id);
  }, []);

  const supabase = getSupabase();

  // ── 쇼츠 피드 레벨 게이트 ────────────────────────────────
  // 관리자·QA: 전 클립(레벨 순 정렬 그대로).
  //
  // 일반 유저: "지금 보고 있는 레벨" 하나만. 예전에는 이 레벨을 매번
  // getCurrentLevel로 다시 구해서, 레벨을 클리어하는 순간 피드가 통째로 다음
  // 레벨로 갈려버렸다 — 방금 끝낸 레벨의 남은 중복 장면(같은 표현의 다른
  // 영상)을 볼 기회가 사라진 것이다. 그래서 보고 있는 레벨을 state로 붙잡아
  // 두고, 클리어해도 자리를 지킨다. 다음 레벨로는 사용자가 직접 버튼을 눌러
  // 넘어간다(안 누르면 계속 지금 레벨을 본다).
  // 관리자·QA 계정인가 — 계정 자체의 권한.
  const isPrivilegedAccount = PRIVILEGED_FEED_EMAILS.includes(userEmail);
  // "일반 유저 시점으로 보기" — 관리자가 체험단이 실제로 보는 화면(레벨 게이트,
  // 다음 스텝 버튼, 말하기 강제)을 그대로 확인하기 위한 스위치.
  // 새로고침해도 유지되게 localStorage에 둔다(QA 중 계속 껐다 켜지 않도록).
  const [previewAsUser, setPreviewAsUser] = useState(false);
  useEffect(() => {
    try { setPreviewAsUser(localStorage.getItem(PREVIEW_AS_USER_KEY) === '1'); } catch (e) {}
  }, []);
  // 실제 피드 권한 — 토글이 켜져 있으면 관리자여도 일반 유저처럼 본다.
  const isPrivilegedFeed = isPrivilegedAccount && !previewAsUser;
  const [viewingLevel, setViewingLevel] = useState<string | null>(null);
  // 지금 보는 피드가 전체 랜덤인가 — 분류·저장 피드를 보는 동안은 아니다.
  const isMixFeed = !!mixIds && !groupFeed && !savedFeedSnapshot && !isPrivilegedFeed;
  const isMixFeedRef = useRef(false);
  isMixFeedRef.current = isMixFeed;
  const courseComplete = useMemo(
    () => mixPreview || isCourseComplete(clips, passedClips),
    [clips, passedClips, mixPreview],
  );

  // 피드에 실제로 쓸 레벨 — 붙잡아 둔 레벨이 아직 해금 목록에 있으면 그것,
  // 아니면(최초 진입·데이터 교체 등) 현재 진행 레벨로 되돌린다.
  const activeLevel = useMemo(() => {
    const unlocked = getUnlockedLevels(clips, passedClips);
    if (unlocked.length === 0) return null;
    if (viewingLevel && unlocked.includes(viewingLevel)) return viewingLevel;
    return getCurrentLevel(clips, passedClips);
  }, [clips, passedClips, viewingLevel]);

  // 최초 1회 고정 — 클립이 로드되는 즉시 붙잡아 둔다. 이게 없으면 첫 클리어
  // 순간 activeLevel이 getCurrentLevel을 따라 다음 레벨로 튄다.
  useEffect(() => {
    if (viewingLevel) return;
    const lv = getCurrentLevel(clips, passedClips);
    if (lv) setViewingLevel(lv);
  }, [clips, passedClips, viewingLevel]);

  // 상황 필터 — 지금 스텝 안에서만 거른다. 레벨 진행·완료 판정은 건드리지
  // 않는다(필터는 보기 방식일 뿐, 과제 범위를 바꾸면 진도가 꼬인다).
  const [categoryFilter, setCategoryFilter] = useState<string>('');

  // 필터를 걸기 전의 이번 스텝 피드 — 칩 목록과 개수의 기준
  const levelClips = useMemo(() => {
    // 분류 피드가 가장 먼저다 — 레벨도 해금도 보지 않는다. 레벨을 요구하면
    // 시트의 level 이 빈 인터뷰·라커룸은 영원히 안 보인다(levels.ts 참조).
    if (groupFeed) return groupFeed.clips;
    if (savedFeedSnapshot) return savedFeedSnapshot;
    if (isPrivilegedFeed) return clips;
    if (mixIds) {
      const byId = new Map(clips.map((c: any) => [c.clip_id, c]));
      const mixed = mixIds.map(id => byId.get(id)).filter(Boolean) as any[];
      if (mixed.length > 0) return mixed;
    }
    return activeLevel ? clipsOfLevel(clips, activeLevel) : clips;
  }, [clips, activeLevel, isPrivilegedFeed, savedFeedSnapshot, groupFeed, mixIds]);

  // 콘텐츠가 있는 분류만 카드로 낸다 — 눌러도 빈 화면이 나오는 입구는
  // "고장난 앱"으로 읽힌다(상단 카테고리 칩과 같은 규칙).
  const groupCards = useMemo(() => FEED_GROUPS
    .map(group => ({
      group,
      clips: catalog.filter((c: any) =>
        (group.types as readonly string[]).includes(String(c.type || ''))),
    }))
    .filter(x => x.clips.length > 0), [catalog]);

  // 고른 카드가 사라지면(콘텐츠 교체 등) 첫 카드로 되돌린다.
  useEffect(() => {
    if (groupCards.length === 0) return;
    if (!groupCards.some(x => x.group.key === pickedGroup)) {
      setPickedGroup(groupCards[0].group.key);
    }
  }, [groupCards, pickedGroup]);

  // 이번 스텝에 실제로 있는 카테고리만 칩으로 낸다 — 눌러도 빈 화면이 나오는
  // 필터는 "고장난 앱"으로 보인다.
  const categoryChips = useMemo(() => {
    const m = new Map<string, number>();
    for (const c of levelClips) {
      const k = String((c as any).category || '').trim();
      if (k) m.set(k, (m.get(k) || 0) + 1);
    }
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [levelClips]);

  const feedClips = useMemo(() => {
    if (!categoryFilter) return levelClips;
    const filtered = levelClips.filter(c => String((c as any).category || '').trim() === categoryFilter);
    return filtered.length > 0 ? filtered : levelClips;   // 빈 결과는 내보내지 않는다
  }, [levelClips, categoryFilter]);

  // 스텝이 바뀌면 필터는 푼다 — 다음 스텝에 그 카테고리가 없을 수 있다.
  useEffect(() => { setCategoryFilter(''); }, [activeLevel]);

  // 지금 레벨 다음으로 열려 있는 레벨 — 없으면(아직 미클리어·마지막) null.
  const nextUnlockedLevel = useMemo(() => {
    if (!activeLevel) return null;
    const unlocked = getUnlockedLevels(clips, passedClips);
    const i = unlocked.indexOf(activeLevel);
    return i >= 0 && i + 1 < unlocked.length ? unlocked[i + 1] : null;
  }, [clips, passedClips, activeLevel]);

  // 지나온 바로 앞 레벨 — 되돌아가기용. 첫 레벨이면 null.
  // 앞으로만 갈 수 있으면 "다음 스텝 시작"을 누르는 게 되돌릴 수 없는 선택이
  // 되어버린다. 이미 지난 표현을 다시 보고 싶을 때 돌아올 길을 남긴다.
  const prevUnlockedLevel = useMemo(() => {
    if (!activeLevel) return null;
    const unlocked = getUnlockedLevels(clips, passedClips);
    const i = unlocked.indexOf(activeLevel);
    return i > 0 ? unlocked[i - 1] : null;
  }, [clips, passedClips, activeLevel]);
  const feedClipsRef = useRef<any[]>([]);
  useEffect(() => { feedClipsRef.current = feedClips; }, [feedClips]);

  // 실제로 그리는 카드 — 앞에서부터 30장씩, 보는 카드가 끝에서 5장 앞에 닿으면
  // 다음 30장을 붙인다(lib/feedWindow). 클립 순서·다음 클립 계산은 계속
  // feedClips 전체 기준이고, DOM·IntersectionObserver 만 이 목록을 쓴다.
  // 개수와 목록을 따로 메모한다 — 넘길 때마다 새 배열이 생기면 스크롤 감지
  // effect 가 매번 다시 설치된다. 개수가 바뀔 때(30장 단위)만 새 목록.
  const renderCount = useMemo(
    () => feedRenderCount(feedClips.length, feedClips.findIndex((c: any) => c.clip_id === activePresetId)),
    [feedClips, activePresetId],
  );
  const renderedClips = useMemo(
    () => (renderCount === feedClips.length ? feedClips : feedClips.slice(0, renderCount)),
    [feedClips, renderCount],
  );

  // 다음 클립 썸네일 프리로드 — 활성 클립이 바뀔 때마다 뒤 2개 클립의
  // 썸네일을 미리 받아, 스크롤로 도착하는 순간 포스터가 지연 없이 뜨게 한다.
  // (같은 video_id는 seekTo 즉시 전환이라 포스터가 안 뜨므로, 다른 영상만 대상)
  useEffect(() => {
    if (activeTab !== 'shorts' || feedClips.length === 0) return;
    const idx = feedClips.findIndex((c: any) => c.clip_id === activePresetId);
    if (idx < 0) return;
    const curVid = getYoutubeId(feedClips[idx]?.youtube_url || '');
    for (let i = 1; i <= 2; i++) {
      const next = feedClips[idx + i];
      if (!next) break;
      const vId = getYoutubeId(next.youtube_url);
      if (vId && vId !== curVid) {
        const img = new Image();
        img.src = thumbUrl(vId);
      }
    }
  }, [activePresetId, activeTab, feedClips]);

  // 레벨 클리어로 피드가 다음 레벨로 바뀌면, 활성 클립을 새 피드의 첫
  // 클립으로 옮기고 스크롤을 맨 위로 되돌린다.
  useEffect(() => {
    if (feedClips.length === 0) return;
    if (!feedClips.find((c: any) => c.clip_id === activePresetIdRef.current)) {
      containerRef.current?.scrollTo({ top: 0 });
      handlePresetTransition(feedClips[0].clip_id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [feedClips]);

  // 클립 목록 새로 받기 — 앱이 다시 화면에 올라올 때(12/16).
  // 목록은 앱이 켜질 때 한 번만 받아서, 폰에서 백그라운드로 켜 둔 동안 시트에서
  // 끈 클립(active=FALSE)이 계속 보였다(실측: user-clip-21). 2분 넘게 지났으면
  // 다시 받고, 내용이 같으면 상태를 건드리지 않는다(피드가 다시 그려지지 않게).
  // 보던 클립이 빠졌으면 feedClips 교체 effect가 새 피드의 첫 클립으로 옮긴다.
  const clipsLoadedAtRef = useRef(0);
  const clipsSigRef = useRef('');
  const catalogSigRef = useRef('');
  useEffect(() => {
    const CLIPS_REFRESH_MS = 2 * 60 * 1000;
    const onVisible = async () => {
      if (document.visibilityState !== 'visible') return;
      if (!clipsLoadedAtRef.current || Date.now() - clipsLoadedAtRef.current < CLIPS_REFRESH_MS) return;
      clipsLoadedAtRef.current = Date.now();
      try {
        const [rSpeak, rAll] = await Promise.all([
          fetch('/api/content/items?speak=1&all=1'),
          fetch('/api/content/items?all=1'),
        ]);
        if (!rSpeak.ok || !rAll.ok) return;
        const [dSpeak, dAll] = await Promise.all([rSpeak.json(), rAll.json()]);
        // 빈 목록은 시트 조회 실패일 수 있다 — 지금 보던 걸 지우지 않는다
        if (Array.isArray(dSpeak.items) && dSpeak.items.length > 0) {
          const sig = JSON.stringify(dSpeak.items);
          if (sig !== clipsSigRef.current) {
            clipsSigRef.current = sig;
            setClips(sortClipsByLevel(dSpeak.items));
          }
        }
        if (Array.isArray(dAll.items) && dAll.items.length > 0) {
          const sig = JSON.stringify(dAll.items);
          if (sig !== catalogSigRef.current) {
            catalogSigRef.current = sig;
            setCatalog(dAll.items);
          }
        }
      } catch (e) { /* 다음에 다시 올라올 때 또 시도한다 */ }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);

  // 학습 활동 추적 — 세션 시작(유입 경로 포함) + 탭별 체류시간
  // (학습 시간대·요일별 체류·지속율 분석의 원천 데이터, /api/track로 적재)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const fromPush = params.get('from') === 'push';
    const fromShare = !!params.get('clip'); // 클립 공유 링크 유입
    initSessionTracking('home', fromPush ? 'push' : fromShare ? 'share' : 'organic');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    trackTabEnter(activeTab);
  }, [activeTab]);

  // 1. 세션 및 클립 데이터 동적 가져오기
  useEffect(() => {
    async function loadData() {
      try {
        const { data: { session } } = await supabase.auth.getSession();
        if (session?.user) {
          setPlayerId(session.user.id);
        } else {
          router.push('/login');
          return;
        }

        // 온보딩 게이트: 아직 온보딩을 안 거친 유저는 /onboarding으로.
        // localStorage 캐시로 재방문 유저는 DB 조회를 건너뛴다.
        if (localStorage.getItem('tal_onboarded') !== '1') {
          try {
            const { data: prof } = await supabase
              .from('profiles')
              .select('onboarded_at')
              .eq('id', session.user.id)
              .maybeSingle();
            if (!prof?.onboarded_at) {
              router.replace('/onboarding');
              return;
            }
            localStorage.setItem('tal_onboarded', '1');
          } catch (e) {
            // 조회 실패 시 앱은 계속 진입시킨다(온보딩만 다음 기회로)
          }
        }

        const email = session.user.email || '';
        setUserEmail(email);

        const res = await fetch('/api/content/items?speak=1&all=1');
        const data = await res.json();
        // S1부터 순서대로 노출 (왕기초 원칙 — 신규 유저 진입점 고정)
        const items = sortClipsByLevel(data.items || []);
        setClips(items);
        clipsLoadedAtRef.current = Date.now();
        clipsSigRef.current = JSON.stringify(data.items || []);

        // 런처용 전체 목록 — 말하기 필터 없이 받는다(듣기 전용 포함).
        // 실패해도 런처만 비고 쇼츠는 그대로 돈다.
        try {
          const rAll = await fetch('/api/content/items?all=1');
          const dAll = await rAll.json();
          setCatalog(dAll.items || []);
          catalogSigRef.current = JSON.stringify(dAll.items || []);
        } catch (e) { /* 런처만 비는 것으로 끝난다 */ }

        // 합격/시도 이력 로드 — 도장판·챌린지 문항 선정·진행 표시의 기준
        // (RLS로 본인 행만 조회됨)
        const pSet = new Set<string>();
        try {
          // 레벨·도장판은 쇼츠 진행만 반영 — source='shorts'만 집계한다.
          // (챌린지 연습(source='challenge')은 레벨/도장판에 영향 없음)
          let { data: attempts, error: qErr } = await supabase
            .from('speak_attempts_log')
            .select('clip_id, passed, source')
            .eq('source', 'shorts');
          // source 컬럼 미적용 환경 폴백 — 전체 집계(기존 동작). 마이그레이션
          // 적용 후 자동으로 위 필터가 동작한다.
          if (qErr && /source/i.test(qErr.message || '')) {
            ({ data: attempts } = await supabase.from('speak_attempts_log').select('clip_id, passed'));
          }
          const aSet = new Set<string>();
          (attempts || []).forEach((a: any) => {
            aSet.add(a.clip_id);
            if (a.passed) pSet.add(a.clip_id);
          });
          setPassedClips(pSet);
          setAttemptedIds(aSet);
        } catch (e) {
          console.warn('[ShortsPage] attempts history load failed:', e);
        }

        // 저장(북마크) 목록 로드 — 테이블 미적용 환경에선 조용히 빈 집합 유지
        try {
          const { data: saved, error: sErr } = await supabase
            .from('saved_clips')
            .select('clip_id');
          if (!sErr && saved) setSavedClips(new Set(saved.map((r: any) => r.clip_id)));
        } catch (e) {
          console.warn('[ShortsPage] saved_clips load skipped:', e);
        }

        if (items.length > 0) {
          // 초기 활성 클립 = 이 유저 피드의 첫 클립.
          // 일반 유저는 현재 진행 레벨의 첫 클립(예: S2 진행 중이면 S2#1),
          // 관리자·QA는 전체 목록의 첫 클립.
          let firstId = items[0].clip_id;
          // 관리자라도 "유저 시점" 토글이 켜져 있으면 일반 유저와 같은
          // 시작 지점(현재 레벨의 첫 클립)으로 들어간다.
          const previewing = (() => {
            try { return localStorage.getItem(PREVIEW_AS_USER_KEY) === '1'; } catch (e) { return false; }
          })();
          if (!PRIVILEGED_FEED_EMAILS.includes(email) || previewing) {
            const lv = getCurrentLevel(items, pSet);
            const levelFirst = lv ? clipsOfLevel(items, lv)[0] : null;
            if (levelFirst) firstId = levelFirst.clip_id;
            // 모든 스텝을 끝낸 선수는 처음부터 전체 랜덤으로 연다. 공유 링크로
            // 왔으면 그 클립을 맨 앞에 둔다.
            // 미리보기는 다 끝낸 선수와 똑같이 보여야 하므로 전부 통과한 것으로 섞는다.
            const preview = MIX_PREVIEW_IDS.has(session.user.id)
              && new URLSearchParams(window.location.search).get('preview') === 'mix';
            mixPreviewRef.current = preview;
            setMixPreview(preview);
            if (preview || isCourseComplete(items, pSet)) {
              const shared = new URLSearchParams(window.location.search).get('clip');
              const order = mixFeedOrder(items, preview ? new Set(items.map((c: any) => c.clip_id)) : pSet).map((c: any) => c.clip_id as string);
              if (shared && order.includes(shared)) {
                order.splice(order.indexOf(shared), 1);
                order.unshift(shared);
              }
              setMixIds(order);
              firstId = order[0];
            }
          }

          // 공유 링크(?clip=...) 유입 — 그 클립이 존재하면 쇼츠 탭에서 해당
          // 클립부터 시작한다(친구가 보낸 표현을 바로 보게). 잠긴 레벨 등으로
          // 피드에 없으면 조용히 무시하고 평소처럼 시작.
          const sharedClipId = new URLSearchParams(window.location.search).get('clip');
          if (sharedClipId && items.some((c: any) => c.clip_id === sharedClipId)) {
            firstId = sharedClipId;
            activeTabRef.current = 'shorts';
            setActiveTab('shorts');
          }

          setActivePresetId(firstId);
          activePresetIdRef.current = firstId;
          
          // 초기 배속 및 점수 맵 설정
          const initPhases: Record<string, number> = {};
          const initRates: Record<string, number> = {};
          const initScores: Record<string, number> = {};

          items.forEach((item: any) => {
            initPhases[item.clip_id] = 1;
            initRates[item.clip_id] = 1.0;
            initScores[item.clip_id] = 0;
          });
          phasesRef.current = initPhases;
          setPhases(initPhases);
          setPlaybackRates(initRates);
          setScores(initScores);
        }
      } catch (err) {
        console.error('[ShortsPage] Fetch error:', err);
      } finally {
        setLoading(false);
      }
    }
    loadData();
  }, [supabase, router]);

  // 2. YouTube IFrame API 동적 로드
  useEffect(() => {
    if ((window as any).YT) {
      setIsApiReady(true);
      return;
    }

    const tag = document.createElement('script');
    tag.src = 'https://www.youtube.com/iframe_api';
    const firstScriptTag = document.getElementsByTagName('script')[0];
    if (firstScriptTag && firstScriptTag.parentNode) {
      firstScriptTag.parentNode.insertBefore(tag, firstScriptTag);
    }

    (window as any).onYouTubeIframeAPIReady = () => {
      setIsApiReady(true);
    };

    return () => {
      (window as any).onYouTubeIframeAPIReady = null;
      stopMonitoring();
      if (activeRecordIntervalRef.current) clearInterval(activeRecordIntervalRef.current);
      if (modelWatchRef.current) clearInterval(modelWatchRef.current);
    };
  }, []);

  // 3. 활성 클립으로 재타깃한다. 세 경로:
  //    ① 같은 영상  → front에서 seekTo (즉시)
  //    ② 다른 영상이지만 back에 불러둠(cue) → back을 앞으로 스왑
  //    ③ 다른 영상 + 미준비 → front에서 loadVideoById (포스터 마스킹, 폴백)
  //    전환 후 항상 prepareBack으로 "다음 클립"을 back에 불러둔다(재생 없음).
  const activateClip = (clipId: string) => {
    const front = getPlayer();
    const clip = findClip(clipId);
    if (!front || !clip) return;
    const vId = getYoutubeId(clip.youtube_url);
    if (!vId) return;
    // 플레이어가 아직 준비 전이면(홈에서 곧바로 시작을 누른 경우) 손대지 않는다.
    // 예전엔 loadedVideoIdRef 만 바꿔 놓고 loadVideoById 에서 실패해, 준비된 뒤
    // "같은 영상"으로 착각하고 엉뚱한 영상에서 재생했다. onReady 가 이어받는다.
    if (typeof front.loadVideoById !== 'function') {
      setPosterUrl(thumbUrl(vId));
      return;
    }
    const start = Number(clip.start_sec || 0);
    if (shuffleTestRef.current) switchProbeRef.current = { t0: performance.now(), sameVideo: loadedVideoIdRef.current === vId };
    try {
      if (loadedVideoIdRef.current === vId) {
        // ① 같은 영상
        console.log('[Shorts] 전환 경로 ① 같은영상 seek — ' + clipId);
        front.setPlaybackRate?.(1.0);
        front.seekTo(start, true);
        front.playVideo();
        setPosterUrl('');
      } else if (backVideoIdRef.current === vId && backReadyRef.current && getBackPlayer()) {
        // ② 미리 불러온(cue) back으로 스왑 — 플레이어·메타는 준비돼 있고 버퍼링은 여기서 시작
        console.log('[Shorts] 전환 경로 ② 스왑(cue) — ' + clipId + ' video=' + vId);
        frontIsARef.current = !frontIsARef.current;
        applyFrontVisual();
        // 옛 front(이제 back)를 즉시 음소거·정지 — 안 하면 가려진 채 계속
        // 재생돼 이중 음성이 난다. (prepareBack이 early-return해도 안전하도록 여기서)
        try { const oldFront = getBackPlayer(); oldFront?.mute?.(); oldFront?.pauseVideo?.(); } catch (e) {}
        const newFront = getPlayer();
        loadedVideoIdRef.current = vId;
        backVideoIdRef.current = '';
        backReadyRef.current = false;
        const cuedAt = backStartRef.current;
        backStartRef.current = -1;
        try {
          newFront.setPlaybackRate?.(1.0);
          // cue 할 때 이미 시작 지점을 줬다. 같은 지점이면 seekTo 를 건너뛴다 —
          // CUED 상태에서 seekTo+play 는 play 만보다 0.5초가량 느렸다(실측
          // ~1.2초 vs ~0.65초). 같은 영상의 다른 클립으로 넘어간 경우만 seek.
          if (cuedAt !== start) newFront.seekTo(start, true);
          newFront.playVideo();
        } catch (e) {}
        setPosterUrl(''); // cue 상태라 썸네일이 이미 떠 있다
      } else {
        // ③ 미준비 → front에서 직접 로드 (포스터로 갭 마스킹)
        console.log('[Shorts] 전환 경로 ③ 미준비 로드(버퍼링) — ' + clipId + ' video=' + vId + ' | backVid=' + backVideoIdRef.current + ' backReady=' + backReadyRef.current);
        front.setPlaybackRate?.(1.0);
        loadedVideoIdRef.current = vId;
        setPosterUrl(thumbUrl(vId));
        front.loadVideoById({ videoId: vId, startSeconds: start });
      }
      setIsPlaying(true);
    } catch (e) {
      console.error('[Shorts] activateClip 실패:', e);
    }
    // 새 활성 클립의 "다음"을 back에 미리 준비
    prepareBack(clipId);
  };

  // 2-플레이어 풀 생성 (1회). host(#yt-host-a/#yt-host-b)는 쇼츠 스테이지의
  // 고정 레이어로 항상 DOM에 존재한다. React가 host 자식을 관리하지 않으므로
  // YT의 DOM 조작과 재조정이 충돌하지 않는다.
  useEffect(() => {
    // loading 가드가 핵심: setClips 직후 await(합격 이력 로드) 때문에
    // "clips는 있는데 loading=true"인 중간 렌더가 존재하고, 그 렌더는 로딩
    // 조기 return이라 host가 DOM에 없다. loading을 deps에 넣어 메인 JSX
    // (host 포함)가 커밋된 뒤에 생성한다.
    if (loading || !isApiReady || feedClips.length === 0) return;
    if (playerARef.current) return;

    const YT = (window as any).YT;
    const firstClip = feedClips.find((c: any) => c.clip_id === activePresetIdRef.current) || feedClips[0];
    const vId = getYoutubeId(firstClip.youtube_url);
    const hostA = document.getElementById('yt-host-a');
    const hostB = document.getElementById('yt-host-b');
    console.log('[Shorts] 2-플레이어 생성 시도: ' + JSON.stringify({
      video: vId, clip: firstClip.clip_id, hostA: !!hostA, hostB: !!hostB, hasYT: !!(YT && YT.Player),
    }));
    if (!vId || !hostA || !hostB) {
      console.warn('[Shorts] 생성 중단 — vId=' + JSON.stringify(vId) + ' hostA=' + !!hostA + ' hostB=' + !!hostB);
      return;
    }

    const startSec = Number(firstClip.start_sec || 0);
    loadedVideoIdRef.current = vId;
    if (activeTabRef.current === 'shorts') setPosterUrl(thumbUrl(vId));

    const playerVars = {
      autoplay: 0,
      // controls:0 — 아래 컨트롤바(진행바·볼륨·설정·전체화면)를 끈다.
      //
      // 예전 주석은 "III.I.4 / RMF 가 controls:0 을 금지한다"고 했다. III.I.4 는
      // 실재하는 조항이지만(Developer Policies, Additional Prohibitions) 내용은
      // "플레이어에 나타나는 링크를 제거·가리기·비활성화하지 말 것"이고, controls 는
      // IFrame API 문서에 0/1 로 명시된 지원 파라미터다(RMF "YouTube Player
      // attributes": 문서에 있는 변경은 허용).
      //
      // 실측(2026-12-10): controls:0 이어도 유튜브는 영상 안에 채널·제목 링크,
      // 공유, YouTube 로고를 그대로 그린다 — 사라지는 건 컨트롤바뿐이다.
      // 그 링크들이 우리 터치 레이어에 막히지 않도록 .shortsContainer 에
      // clip-path 구멍을 뚫어 둔다(III.I.4 가 지키라는 게 바로 이것).
      //
      // 우리가 대신하는 것 / 일부러 두지 않는 것:
      //   · 재생/정지 → .centerSection 중앙 탭
      //   · 전체화면  → 두지 않는다. 영상은 이미 폭을 꽉 채우고, 더 넓히면
      //                 자막과 Speak 가 있는 띠를 가린다.
      //   · 진행바    → 두지 않는다. 클립 중앙값 3.9초(141개 실측)라 의미 없고,
      //                 전 클립이 pause_at 에서 멈추므로 멈춘 바가 더 혼란스럽다.
      controls: 0,
      iv_load_policy: 3,
      cc_load_policy: 0,
      rel: 0,
      playsinline: 1,
      origin: typeof window !== 'undefined' ? window.location.origin : '',
    };

    // slot이 지금 front인지 판정 (frontIsARef 기준)
    const isFrontSlot = (slot: 'A' | 'B') => (slot === 'A') === frontIsARef.current;

    const onState = (slot: 'A' | 'B', event: any) => {
      const state = event.data;
      // 화면에 보이지 않는 플레이어는 재생하지 않는다 — 시작되면 즉시 멈춘다.
      //   · back(투명, 다음 클립 대기)
      //   · 쇼츠 탭이 아닐 때(스테이지가 display:none)
      //   · 폰을 가로로 눕혔을 때(RotateGuard 가 화면을 숨김)
      // RMF "절반 이상 보이기 전엔 자동재생 시작 금지", Developer Policies III.I.9.
      // seekTo() 는 시작 전(-1)·CUED 상태에서 부르면 재생을 시작하므로(실측),
      // 어느 경로로든 새어 나올 수 있어 여기서 한 번 더 막는다.
      //   · 스픽 화면(흰 전면 오버레이)이 활성 클립을 덮고 있을 때 — 지금은 이
      //     화면에서 영상을 재생하는 경로가 없지만(다시 보기·넘어가기는 화면을
      //     먼저 닫는다), 새 경로가 생겨도 가려진 채 재생되지 않게 막아 둔다.
      const speakCovering = isFrontSlot(slot) && !!speakStageRef.current[activePresetIdRef.current];
      if (state === YT.PlayerState.PLAYING &&
          (!isFrontSlot(slot) || activeTabRef.current !== 'shorts' || isPhoneLandscape() || speakCovering)) {
        try { event.target.pauseVideo(); } catch (e) {}
        if (!isFrontSlot(slot)) console.warn('[Shorts] back 이 재생을 시작해 즉시 정지했다 — 경로 확인 필요');
        if (speakCovering) console.warn('[Shorts] 스픽 화면이 덮은 채 재생이 시작돼 즉시 정지했다 — 경로 확인 필요');
        return;
      }
      if (!isFrontSlot(slot)) {
        // BACK: 다음 클립이 올라오면(CUED) 스왑 가능 표시.
        if (state === YT.PlayerState.CUED && backVideoIdRef.current) {
          backReadyRef.current = true;
          console.log('[Shorts] 다음 클립 준비됨(CUED, 재생 없음) — back video=' + backVideoIdRef.current);
        }
        return;
      }
      // FRONT: 활성 클립의 재생 상태 = UI 소스
      const activeId = activePresetIdRef.current;
      if (state === YT.PlayerState.PLAYING) {
        errorSkipCountRef.current = 0;
        const probe = switchProbeRef.current;
        if (probe) {
          switchProbeRef.current = null;
          const ms = Math.round(performance.now() - probe.t0);
          console.log('[Shorts] 넘김 시간 ' + ms + 'ms — ' + (probe.sameVideo ? '같은 영상' : '다른 영상'));
          setSwitchStats(st => probe.sameVideo
            ? { ...st, lastMs: ms, lastSame: true, sameN: st.sameN + 1, sameSum: st.sameSum + ms }
            : { ...st, lastMs: ms, lastSame: false, diffN: st.diffN + 1, diffSum: st.diffSum + ms });
        }
        setPosterUrl('');
        maybeRestoreSound(activeId, event.target);
        setIsPlaying(true);
        if (activeId && !speakStageRef.current[activeId]) {
          startMonitoring(activeId);
        }
      } else if (state === YT.PlayerState.PAUSED || state === YT.PlayerState.ENDED) {
        setIsPlaying(false);
      }
    };

    const onErr = (slot: 'A' | 'B', event: any) => {
      const code = event?.data;
      // 임베드 실패를 남긴다 — 아래 로직이 재생 불가 클립을 자동으로 넘겨
      // 버리므로, 기록하지 않으면 차단이 완전히 보이지 않는다. front/back 양쪽
      // 모두 남긴다(back 오류는 프리버퍼 중에 잡히는 더 이른 신호다).
      // 추적 실패가 재생을 막아선 안 되므로 통째로 감싼다.
      try {
        const vid = (isFrontSlot(slot) ? loadedVideoIdRef.current : backVideoIdRef.current) || '?';
        trackEvent({ event: 'embed_error', tab: ('yt' + code + ':' + vid).slice(0, 20) });
      } catch (e) {}
      // back에서 난 오류는 프리버퍼 대상만 무효화하고 UI에 개입하지 않는다.
      if (!isFrontSlot(slot)) {
        console.warn(`[Shorts] back 플레이어 오류 code=${code} video=${backVideoIdRef.current} — 프리버퍼 취소`);
        backVideoIdRef.current = '';
        backReadyRef.current = false;
        return;
      }
      console.error(`[Shorts] YT player error code=${code} video=${loadedVideoIdRef.current}`);
      const unplayable = code === 100 || code === 101 || code === 150;
      const activeId = activePresetIdRef.current;
      if (
        unplayable && activeTabRef.current === 'shorts' && activeId &&
        !speakStageRef.current[activeId] && errorSkipCountRef.current < 3
      ) {
        errorSkipCountRef.current += 1;
        goNextClip(activeId);
      }
    };

    const makePlayer = (slot: 'A' | 'B', host: HTMLElement, videoId: string, isFrontInit: boolean) => {
      const mountDiv = document.createElement('div');
      mountDiv.style.width = '100%';
      mountDiv.style.height = '100%';
      host.appendChild(mountDiv);
      return new YT.Player(mountDiv, {
        videoId,
        width: '100%',
        height: '100%',
        playerVars,
        events: {
          onReady: (event: any) => {
            event.target.mute(); // 항상 muted로 시작 (정책·자동재생 안전)
            // seekTo() 는 아직 시작 전인 영상에 부르면 재생을 "시작"한다(실측).
            // 예전엔 여기서 무조건 seekTo 를 불러, 홈 탭에서 생성된 front(스테이지
            // display:none)와 back(opacity 0)이 보이지 않는 채 재생됐다.
            // back 은 아무것도 하지 않는다 — prepareBack 이 다음 클립을 cue 한다.
            if (!isFrontInit) return;
            if (activeTabRef.current !== 'shorts') {
              // 쇼츠 화면이 숨겨져 있다 — 시작 지점에 올려두기만 한다.
              // 쇼츠 탭에 들어오면 탭 효과가 playVideo 한다.
              try { event.target.cueVideoById({ videoId, startSeconds: startSec }); } catch (e) {}
              return;
            }
            setTimeout(() => {
              try {
                if (activePresetIdRef.current && activePresetIdRef.current !== firstClip.clip_id) {
                  activateClip(activePresetIdRef.current);
                  return;
                }
                event.target.seekTo(startSec, true);
                event.target.playVideo();
                setIsPlaying(true);
                // 첫 클립 재생 시작 → 다음 클립을 back에 불러둔다(재생 없음)
                prepareBack(firstClip.clip_id);
              } catch (e) {}
            }, 300);
          },
          onStateChange: (event: any) => onState(slot, event),
          onError: (event: any) => onErr(slot, event),
        },
      });
    };

    // A = front(첫 클립 재생), B = back(같은 첫 영상으로 안전 생성 후 prepareBack이 교체)
    frontIsARef.current = true;
    playerARef.current = makePlayer('A', hostA, vId, true);
    playerBRef.current = makePlayer('B', hostB, vId, false);
    applyFrontVisual();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, isApiReady, feedClips]);

  // 언마운트 시 감시 루프 및 두 플레이어 정리
  useEffect(() => {
    return () => {
      stopMonitoring();
      closeClipView(); // 앱 이탈 — 마지막 클립 시청 기록을 흘리지 않는다
      try { playerARef.current?.destroy?.(); } catch (e) {}
      try { playerBRef.current?.destroy?.(); } catch (e) {}
      playerARef.current = null;
      playerBRef.current = null;
      loadedVideoIdRef.current = '';
      backVideoIdRef.current = '';
      backReadyRef.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 4. 세로 스크롤 스냅 감지 (피드 = feedClips)
  // loading 가드 필수: clips가 채워진 뒤에도 loading=true인 중간 렌더가
  // 존재하고(로딩 조기 return → containerRef null), 그 시점에 이 effect가
  // 돌면 IO/스크롤 리스너가 영영 등록되지 않는다 — 플레이어 생성 effect와
  // 동일한 race. loading을 deps에 넣어 메인 JSX 커밋 후 등록한다.
  useEffect(() => {
    if (loading || !containerRef.current || renderedClips.length === 0) return;

    const observerOptions = {
      root: containerRef.current,
      rootMargin: '0px',
      // 0.5 = 새 카드가 절반만 들어와도 전환을 시작한다(0.6보다 스냅 도중
      // 더 일찍 발화 → 다음 영상으로 체감상 더 빨리 넘어간다). 스냅이 카드를
      // 100%로 당기므로 조기 오전환 위험은 없다.
      threshold: 0.5,
    };

    const observerCallback = (entries: IntersectionObserverEntry[]) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          const clipId = entry.target.getAttribute('data-clip-id');
          if (clipId && clipId !== activePresetIdRef.current) {
            handlePresetTransition(clipId);
          }
        }
      });
    };

    const observer = new IntersectionObserver(observerCallback, observerOptions);

    renderedClips.forEach((clip: any) => {
      const el = document.getElementById(`card-${clip.clip_id}`);
      if (el) observer.observe(el);
    });

    // 스크롤 기반 폴백 — IO 콜백이 오지 않는 환경(일부 임베디드/헤드리스
    // WebView 등)에서도 스냅 전환이 동작하도록 한다. IO가 정상인 기기에선
    // IO가 먼저 전환을 처리하고 여기선 같은 clipId라 no-op이 된다.
    const el = containerRef.current;
    let scrollDebounce: any = null;
    const onScrollEnd = () => {
      if (scrollDebounce) clearTimeout(scrollDebounce);
      scrollDebounce = setTimeout(() => {
        const c = containerRef.current;
        if (!c || c.clientHeight === 0) return;
        const idx = Math.max(0, Math.min(renderedClips.length - 1, Math.round(c.scrollTop / c.clientHeight)));
        const clip = renderedClips[idx];
        if (clip && clip.clip_id !== activePresetIdRef.current) {
          handlePresetTransition(clip.clip_id);
        }
      }, 90); // 150→90ms: 스크롤이 멈춘 뒤 전환을 더 빨리 시작
    };
    el?.addEventListener('scroll', onScrollEnd, { passive: true });

    return () => {
      observer.disconnect();
      if (scrollDebounce) clearTimeout(scrollDebounce);
      el?.removeEventListener('scroll', onScrollEnd);
    };
    // 카드가 30장 더 붙으면 새 카드도 관찰해야 해서 renderedClips 에 건다.
  }, [loading, renderedClips]);

  // ── 피드 끝에서 처음으로 순환 ────────────────────────────
  // 마지막 영상에서 한 번 더 넘기면 이 스텝의 첫 영상으로 돌아간다.
  // 스텝을 다 본 뒤 막다른 끝에서 멈추는 것보다, 계속 돌며 같은 표현을
  // 다시 만나는 편이 낫다(다음 스텝으로는 상단 버튼으로 넘어간다).
  useEffect(() => {
    const c = containerRef.current;
    // 카드가 1장뿐이면 이미 끝이자 처음이라 순환할 게 없다.
    if (loading || !c || feedClips.length < 2) return;

    // 아직 다 그리지 않았으면 '끝'이 아니다 — 그린 카드의 끝에서 처음으로
    // 되감으면 31번째부터는 영영 못 본다. 다음 묶음은 보는 카드가 끝에서
    // 5장 앞에 닿을 때 붙으므로, 여기서는 순환만 막는다.
    const allRendered = renderedClips.length === feedClips.length;
    const atBottom = () => allRendered && c.scrollHeight - (c.scrollTop + c.clientHeight) < 8;

    // 스냅 스크롤 도중 연속 발화하지 않도록 잠깐 잠근다.
    let lockedUntil = 0;
    const wrapToFirst = () => {
      const first = feedClips[0];
      if (!first || Date.now() < lockedUntil) return;
      if (first.clip_id === activePresetIdRef.current) return;
      lockedUntil = Date.now() + 600;
      // 전체 랜덤은 같은 순서를 되풀이하지 않고 다시 섞어 잇는다
      if (isMixFeedRef.current) { startMix(); return; }
      // 부드럽게 되감으면 중간 카드들을 스쳐 지나가며 전환이 연쇄한다 → 즉시 이동
      c.scrollTo({ top: 0, behavior: 'auto' });
      handlePresetTransition(first.clip_id);
    };

    // 손가락을 위로 쓸어올림 = "다음 영상". 그 제스처가 끝에서 나오면 순환.
    let startY = 0;
    const onTouchStart = (e: TouchEvent) => { startY = e.touches[0]?.clientY ?? 0; };
    const onTouchEnd = (e: TouchEvent) => {
      const endY = e.changedTouches[0]?.clientY ?? startY;
      if (startY - endY > 40 && atBottom()) wrapToFirst();
    };
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY > 0 && atBottom()) wrapToFirst();
    };

    c.addEventListener('touchstart', onTouchStart, { passive: true });
    c.addEventListener('touchend', onTouchEnd, { passive: true });
    c.addEventListener('wheel', onWheel, { passive: true });
    return () => {
      c.removeEventListener('touchstart', onTouchStart);
      c.removeEventListener('touchend', onTouchEnd);
      c.removeEventListener('wheel', onWheel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, feedClips, renderedClips]);

  // 탭 변경 시 정지 및 제어
  useEffect(() => {
    if (activeTab !== 'shorts') {
      stopMonitoring();
      closeClipView(); // 쇼츠를 떠나면 보고 있던 클립 시청을 마감
      resetSpeakArtifacts(activePresetIdRef.current);
      try { getPlayer()?.pauseVideo?.(); } catch (e) {}
      setIsPlaying(false);
    } else {
      // 쇼츠 진입 — 현재 활성 클립의 시청 측정을 시작(전환 없이 들어온 경우)
      if (activePresetIdRef.current && clipViewRef.current?.clipId !== activePresetIdRef.current) {
        openClipView(activePresetIdRef.current);
      }
      // 스픽 오버레이가 떠 있는 중이면 자동 재생하지 않는다 (사용자 입력 대기)
      if (speakStageRef.current[activePresetIdRef.current]) return;
      const player = getPlayer();
      if (player && player.playVideo) {
        try {
          // unMute를 먼저 걸지 않는다 — 정책이 unMute+play를 차단하면 재생이
          // 멈춘다. muted 상태 그대로 재생하고, 소리는 PLAYING 후 복원 로직/칩이 담당.
          player.playVideo();
          setIsPlaying(true);
        } catch (e) {}
      }
      // 쇼츠 탭 진입 시 다음 클립을 back에 미리 준비한다. 플레이어는 보통
      // home 탭에서 생성되므로 onReady의 준비 경로가 실행되지 않는다 —
      // 여기서 진입 시점에 확실히 한 번 건다.
      if (activePresetIdRef.current) prepareBack(activePresetIdRef.current);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, clips]);

  const handlePresetTransition = (nextClipId: string) => {
    stopMonitoring();
    // 이전 클립 시청 기록 마감 → 새 클립 시청 시작 (체험단 분석용)
    openClipView(nextClipId);
    // 이전 클립의 진행 중이던 스픽 훈련(녹음/타이머 등)을 정리
    resetSpeakArtifacts(activePresetIdRef.current);

    // 이전 활성 클립은 스픽 모드 해제 (다른 영상으로 넘어가면 자동 쇼츠 복귀)
    const prevActiveId = activePresetIdRef.current;
    if (prevActiveId && speakModeRef.current[prevActiveId]) {
      setClipSpeakMode(prevActiveId, false);
    }

    setActivePresetId(nextClipId);
    activePresetIdRef.current = nextClipId;
    // ref도 즉시 동기화 — 새 활성 클립은 1회차부터 다시 시작, 기본 쇼츠 모드
    phasesRef.current = { ...phasesRef.current, [nextClipId]: 1 };
    spokenDoneRef.current = { ...spokenDoneRef.current, [nextClipId]: false };
    setClipSpeakMode(nextClipId, false);
    setPhases(prev => ({ ...prev, [nextClipId]: 1 }));
    setPlaybackRates(prev => ({ ...prev, [nextClipId]: 1.0 }));
    setSpokenDone(prev => ({ ...prev, [nextClipId]: false }));
    setSeqResult(prev => ({ ...prev, [nextClipId]: null }));
    // 새 클립 방문 시 소리 복원 1회 제한을 리셋(재방문에도 복원 시도 가능)
    delete soundRestoreTriedRef.current[nextClipId];

    // 단일 플레이어를 새 클립으로 재타깃 (같은 영상=seek, 다른 영상=load)
    if (activeTabRef.current === 'shorts') {
      activateClip(nextClipId);
    }
  };

  // 재생 감시 시작 — 실제 루프 로직은 useShortsMonitor 훅이 소유한다.
  // 페이지는 "어떤 값을 읽고, 전이 시 무엇을 갱신할지"만 콜백으로 넘긴다.
  const startMonitoring = (clipId: string) => {
    const clip = findClip(clipId);
    if (!clip) return;

    const start = Number(clip.start_sec || 0);
    const end = Number(clip.end_sec || 0);
    // 듣기 전용이면 0 — useShortsMonitor 가 pauseAt > 0 에서 먼저 걸러낸다.
    const pauseAt = isSpeakable(clip) ? Number(clip.pause_at || start + 2.5) : 0;

    monitor.start({
      getPlayer: () => getPlayer(), // 항상 front 플레이어
      start,
      end,
      pauseAt,
      getPhase: () => phasesRef.current[clipId] || 1,
      // 이 클립이 스픽 모드면 3회차 감속 없이 1회차(1.0x)만 반복.
      // 클립별 상태이므로 🎙️ 버튼 토글에 실시간 반응한다.
      advancePhases: () => !speakModeRef.current[clipId],
      shouldAutoPause: () => {
        // 이 클립이 스픽 모드 & 이번 발화 미완료 & 스픽 오버레이 idle일 때만.
        // 단, 같은 스텝에서 이미 통과한 표현의 다른 장면이면 멈춰 세우지 않는다 —
        // 같은 말을 장면마다 다시 발음시키면 노출이 아니라 숙제가 된다. 🎙️ 버튼은
        // 그대로 남아 있어서 원하면 직접 눌러 말할 수 있다.
        // 레벨이 바뀌어 다시 만나는 복습 장면은 멈춘다(한 번 더 말해 본다).
        return (
          isSpeakable(clip) &&
          !!speakModeRef.current[clipId] &&
          !spokenDoneRef.current[clipId] &&
          !speakStageRef.current[clipId] &&
          // 전체 랜덤에서는 선수가 Speak 를 누른 장면이면 통과한 표현도 멈춘다
          (isMixFeedRef.current || !isExpressionPassedInItsLevel(passedExprRef.current, clip))
        );
      },
      onAutoPause: () => {
        // pause_at 도달: 영상은 이미 멈춤. 마이크를 바로 켜지 않고
        // "말하기 시작" 버튼을 띄운 채 사용자 입력을 기다린다.
        setIsPlaying(false);
        armSpeak(clipId);
      },
      onPhaseChange: (nextPhase, nextRate) => {
        // ref를 즉시 갱신 — useEffect 동기화를 기다리지 않고 다음 프레임부터
        // 새 phase가 반영되도록 하여 2회차→3회차 전이 누락을 막는다.
        phasesRef.current = { ...phasesRef.current, [clipId]: nextPhase };
        setPhases(prev => ({ ...prev, [clipId]: nextPhase }));
        setPlaybackRates(prev => ({ ...prev, [clipId]: nextRate }));
      },
    });
  };

  const stopMonitoring = () => {
    monitor.stop();
  };

  // 재생 확인 후 소리 복원 — 새로 만든 플레이어는 항상 muted로 먼저 재생을
  // 시작한다(자동재생 정책상 unMute+play 는 기기별로 차단되어 검은 화면이 됨).
  // PLAYING 진입 후에 unMute를 시도하고, 정책이 거부해 재생이 멈추면 즉시
  // muted로 되돌려 재생을 유지한다(이때는 기존 "🔇 탭하여 소리 켜기" 칩이 안내).
  const maybeRestoreSound = (clipId: string, player: any) => {
    if (!hasInteractedRef.current) return;
    if (userMutedRef.current) return; // 사용자가 직접 껐다
    if (soundRestoreTriedRef.current[clipId]) return;
    soundRestoreTriedRef.current[clipId] = true;
    try {
      if (typeof player.isMuted === 'function' && !player.isMuted()) return;
      player.unMute();
      setTimeout(() => {
        try {
          const st = player.getPlayerState?.();
          if (st !== 1 /* PLAYING */) { player.mute(); player.playVideo(); }
        } catch (e) {}
      }, 400);
    } catch (e) {}
  };

  // 소리 켜기 — 실제 제스처(칩/중앙 탭/🎙️ 버튼) 안에서만 호출한다.
  const enableSound = (clipId: string) => {
    setHasInteracted(true);
    hasInteractedRef.current = true;
    userMutedRef.current = false;
    setUserMuted(false);
    const player = getPlayer();
    if (player && player.unMute) {
      try {
        player.unMute();
        player.playVideo();
      } catch (e) {}
    }
    setIsSoundMuted(false); // 폴링이 다음 틱에 실제 상태로 재확인
  };

  // 🔊/🔇 버튼 — 레일에서 언제든 소리를 켜고 끈다.
  // 켤 때 재생은 건드리지 않는다(멈춰 둔 영상이 소리 켜는 순간 움직이면 놀란다).
  // 버튼 탭 자체가 사용자 제스처라 unMute 가 브라우저에 막히지 않는다.
  const toggleSound = () => {
    const p = getPlayer();
    if (isSoundMuted) {
      setHasInteracted(true);
      hasInteractedRef.current = true;
      userMutedRef.current = false;
      setUserMuted(false);
      try { p?.unMute?.(); } catch (e) {}
      setIsSoundMuted(false); // 폴링이 실제 상태로 재확인
    } else {
      userMutedRef.current = true;
      setUserMuted(true);
      try { p?.mute?.(); } catch (e) {}
      setIsSoundMuted(true);
    }
  };

  // 활성 클립의 실제 음소거 상태 폴링 — 칩 노출 판단의 단일 진실.
  // 전환 시 unMute가 무시되는 기기에서는 매 영상 muted로 시작하므로
  // 칩이 영상마다 다시 나타나고, unMute가 유지되는 기기에서는 안 뜬다.
  useEffect(() => {
    if (activeTab !== 'shorts') return;
    const id = setInterval(() => {
      const p = getPlayer();
      if (!p || typeof p.isMuted !== 'function') return;
      try {
        const muted = !!p.isMuted();
        // 값이 실제로 바뀔 때만 setState — 매 틱 무조건 set하면 값이 그대로여도
        // 700ms마다 리렌더가 발생한다. 함수형 업데이트로 직전 값과 비교한다.
        setIsSoundMuted(prev => (prev === muted ? prev : muted));
      } catch (e) {}
    }, 700);
    return () => clearInterval(id);
  }, [activeTab, activePresetId]);

  // controls:1에서는 재생/정지·볼륨·전체화면을 모두 네이티브 컨트롤이 처리한다.
  // 소리는 네이티브 볼륨 버튼 또는 "🔇 탭하여 소리 켜기" 칩(enableSound)으로 켠다.
  // (isPlaying 상태는 onStateChange가 네이티브 재생/정지에 맞춰 자동 동기화)

  // ── 스픽 훈련 상태 헬퍼 ──────────────────────────────────────
  const setStage = (clipId: string, stage: SpeakStage) => {
    speakStageRef.current = { ...speakStageRef.current, [clipId]: stage };
    setSpeakStage(prev => ({ ...prev, [clipId]: stage }));
  };
  const clearStage = (clipId: string) => {
    const nextRef = { ...speakStageRef.current };
    delete nextRef[clipId];
    speakStageRef.current = nextRef;
    setSpeakStage(prev => {
      const n = { ...prev };
      delete n[clipId];
      return n;
    });
  };

  // 진행 중이던 녹음/타이머/모범답안 재생/오디오를 모두 정리
  const resetSpeakArtifacts = (clipId?: string) => {
    stopVad();
    if (activeRecordIntervalRef.current) { clearInterval(activeRecordIntervalRef.current); activeRecordIntervalRef.current = null; }
    if (modelWatchRef.current) { clearInterval(modelWatchRef.current); modelWatchRef.current = null; }
    if (modelAudioRef.current) { try { modelAudioRef.current.pause(); } catch (e) {} modelAudioRef.current = null; }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try { mediaRecorderRef.current.onstop = null as any; mediaRecorderRef.current.stop(); } catch (e) {}
    }
    mediaRecorderRef.current = null;
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(t => t.stop());
      streamRef.current = null;
    }
    if (myAudioElRef.current) { try { myAudioElRef.current.pause(); } catch (e) {} myAudioElRef.current = null; }
    replaceMyAudioUrl(null);
    if (clipId) clearStage(clipId);
  };

  // 1) pause_at 자동 정지 → "말하기 시작" 버튼 대기 (armed)
  const armSpeak = (clipId: string) => {
    setSeqResult(prev => ({ ...prev, [clipId]: null }));
    setWordFeedback(prev => { const n = { ...prev }; delete n[clipId]; return n; });
    setNotHeard(prev => { const n = { ...prev }; delete n[clipId]; return n; });
    setFailNote(prev => { const n = { ...prev }; delete n[clipId]; return n; });
    replaceMyAudioUrl(null);
    setStage(clipId, 'armed');
  };

  // 리뷰 → "다시하기": 결과/녹음을 버리고 다시 말하기 대기 단계로
  const retrySpeak = (clipId: string) => {
    cancelAutoNext();
    if (myAudioElRef.current) { try { myAudioElRef.current.pause(); } catch (e) {} myAudioElRef.current = null; }
    if (modelAudioRef.current) { try { modelAudioRef.current.pause(); } catch (e) {} modelAudioRef.current = null; }
    if (modelWatchRef.current) { clearInterval(modelWatchRef.current); modelWatchRef.current = null; }
    // 모범답안 재생 등으로 영상이 움직였을 수 있으니 pause_at 지점으로 되돌린다
    const clip = findClip(clipId);
    const player = getPlayer();
    if (player && clip) {
      const start = Number(clip.start_sec || 0);
      const pauseAt = Number(clip.pause_at || start + 2.5);
      try { player.pauseVideo(); player.seekTo(pauseAt, true); } catch (e) {}
    }
    armSpeak(clipId);
  };

  // 2) "말하기 시작" 클릭 → 즉시 녹음 시작 (카운트다운 없음)
  const startSpeaking = async (clipId: string) => {
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
    } catch (err: any) {
      console.warn('Microphone access denied', err);
      // 권한 거부는 퍼널에 "🎙️는 눌렀는데 녹음은 안 됨"으로만 남아, 원인이
      // 권한인지 기기 문제인지 구분되지 않는다. 따로 남긴다.
      trackEvent({ event: 'mic_denied', tab: String(err?.name || 'unknown') });
      alert('마이크 접근이 거부되었습니다. 브라우저 마이크 권한을 허용해 주세요.');
      return;
    }

    try {
      audioChunksRef.current = [];
      // 브라우저가 지원하는 포맷으로 녹음한다(iOS는 mp4). 고를 수 없으면
      // 옵션 없이 만들어 브라우저 기본값에 맡긴다 — webm 강제보다 안전하다.
      const fmt = pickRecordingFormat();
      recordFormatRef.current = fmt;
      const recorder = fmt
        ? new MediaRecorder(stream, { mimeType: fmt.mimeType })
        : new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) audioChunksRef.current.push(e.data);
      };
      recorder.onstop = () => {
        stopVad();
        if (streamRef.current) {
          streamRef.current.getTracks().forEach(t => t.stop());
          streamRef.current = null;
        }
        // 녹음에 쓴 실제 포맷으로 묶는다. webm으로 고정하면 iOS에서
        // mp4 데이터에 webm 딱지가 붙어 STT가 해독하지 못한다.
        const blobType = recordFormatRef.current?.mimeType
          || recorder.mimeType
          || 'audio/webm';
        const blob = new Blob(audioChunksRef.current, { type: blobType });
        const url = URL.createObjectURL(blob);
        replaceMyAudioUrl(url);
        // 녹음까지 완주 — Speak를 눌러놓고 그만둔 경우와 구분(포기율)
        if (clipViewRef.current?.clipId === clipId) {
          clipViewRef.current.completed = true;
        }
        reviewTouchedRef.current = false; // 새 채점 화면 — 녹음 중 누른 정지 버튼은 세지 않는다
        setStage(clipId, 'review');
        scoreRecording(clipId, blob);
      };

      recorder.start();
      setRecElapsed(0);
      setStage(clipId, 'recording');

      // ── 무음 감지 ────────────────────────────────────────────
      // 같은 스트림의 음량을 50ms마다 재서 "말이 끝난 순간"에 끊는다.
      // 임계값을 고정하면 체육관처럼 시끄러운 곳에서 영원히 "말하는 중"이
      // 되므로, 첫 400ms로 그 자리의 소음 바닥을 재서 기준선을 잡는다.
      // 실패해도 아래 상한 타이머가 받아 주므로 통째로 try로 감싼다.
      try {
        const Ctx: typeof AudioContext =
          (window as any).AudioContext || (window as any).webkitAudioContext;
        const ctx = new Ctx();
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 1024;
        ctx.createMediaStreamSource(stream).connect(analyser);
        const buf = new Float32Array(analyser.fftSize);

        const startedAt = Date.now();
        let floorSum = 0, floorN = 0;   // 주변 소음 바닥
        let spoke = false;              // 발화가 한 번이라도 잡혔는가
        let firstLoudAt = 0;            // 처음 소리가 잡힌 시각 — 말한 구간 계산용
        let lastLoudAt = 0;
        const targetPhrase = String(findClip(clipId)?.target_phrase || '');

        const timer = setInterval(() => {
          analyser.getFloatTimeDomainData(buf);
          let sum = 0;
          for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
          const rms = Math.sqrt(sum / buf.length);
          const age = Date.now() - startedAt;

          if (age < 400) { floorSum += rms; floorN += 1; return; }  // 소음 바닥 측정
          const floor = floorN ? floorSum / floorN : 0.005;
          const threshold = Math.max(floor * 3, 0.015);

          if (rms > threshold) {
            if (!spoke) firstLoudAt = Date.now();
            spoke = true; lastLoudAt = Date.now(); return;
          }
          if (!spoke) return;                 // 아직 말을 시작도 안 했다
          if (age < REC_MIN_MS) return;       // 최소 녹음 시간은 보장
          // 표현 길이만큼 이미 말했으면 0.7초, 아직이면(멈칫) 1.2초 기다린다
          if (Date.now() - lastLoudAt >= silenceTailMs(targetPhrase, lastLoudAt - firstLoudAt)) {
            stopVad();
            if (recorder.state !== 'inactive') recorder.stop();
          }
        }, 50);
        vadRef.current = { ctx, timer };
      } catch (e) {
        console.warn('[speak] 무음 감지를 쓸 수 없어 상한 타이머로만 끊습니다.', e);
      }

      let elapsed = 0;
      activeRecordIntervalRef.current = setInterval(() => {
        elapsed += 1;
        setRecElapsed(elapsed);
        if (elapsed >= REC_MAX_SEC) {
          clearInterval(activeRecordIntervalRef.current);
          activeRecordIntervalRef.current = null;
          stopVad();
          if (recorder.state !== 'inactive') recorder.stop();
        }
      }, 1000);
    } catch (err: any) {
      console.error('Recorder boot error:', err);
      // 체험단이 "안 돼요"라고만 알려오면 원인을 못 찾는다. 녹음 자체를
      // 지원하지 않는 브라우저인지, 그 외 문제인지는 구분해서 알린다.
      const noRecorder = typeof MediaRecorder === 'undefined';
      // iOS 포맷 수정이 실제로 먹혔는지는 이 이벤트가 0건인지로 확인한다.
      trackEvent({
        event: 'record_error',
        tab: noRecorder ? 'no_mediarecorder' : String(err?.name || 'unknown'),
      });
      alert(noRecorder
        ? '이 브라우저는 녹음을 지원하지 않습니다. Safari 또는 Chrome 최신 버전에서 열어 주세요.'
        : '녹음을 시작할 수 없습니다. 다른 앱이 마이크를 쓰고 있지 않은지 확인해 주세요.');
      // 마이크 트랙을 잡아둔 채 끝나지 않도록 정리한다.
      try { stream.getTracks().forEach(t => t.stop()); } catch (e) {}
      streamRef.current = null;
    }
  };

  // 3) "말하기 완료" 클릭 → 녹음 종료 (onstop이 채점/리뷰 전환 처리)
  const stopSpeaking = () => {
    if (activeRecordIntervalRef.current) { clearInterval(activeRecordIntervalRef.current); activeRecordIntervalRef.current = null; }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
  };

  // 4) 백그라운드 채점 (리뷰 화면은 이미 떠 있음)
  const scoreRecording = async (clipId: string, blob: Blob) => {
    const clip = findClip(clipId);
    if (!clip) return;

    try {
      const formData = new FormData();
      // 확장자가 서버(OpenAI STT)의 포맷 판별 근거라 실제 포맷과 맞춰야 한다.
      const ext = recordFormatRef.current?.ext
        || (blob.type.includes('mp4') ? 'mp4' : blob.type.includes('ogg') ? 'ogg' : 'webm');
      formData.append('audio', blob, `speech.${ext}`);
      formData.append('clip_id', clip.clip_id);

      const controller = new AbortController();
      // 서버가 STT 두 모델을 병렬로 돌린다(각 8초 상한) — 콜드스타트까지 12초 여유
      const timeoutId = setTimeout(() => controller.abort(), 12000);
      const tFetch = performance.now();
      const res = await fetch('/api/train/speak-score', { method: 'POST', body: formData, signal: controller.signal });
      clearTimeout(timeoutId);

      if (!res.ok) throw new Error('Speech API failed');
      const data = await res.json();
      // 채점 왕복 시간(진단) — 서버 시간과 비교해 업로드·네트워크 몫을 가린다
      trackEvent({
        event: 'score_timing',
        tab: `${Math.round(performance.now() - tFetch)}|${data.server_ms ?? '-'}|${Math.round(blob.size / 1024)}${ext[0]}`,
      });
      const passed = data.passed;
      const scoreVal = data.score || 85;

      setSeqResult(prev => ({ ...prev, [clipId]: passed ? 'pass' : 'fail' }));
      // 서버가 heard=false를 주면 발화가 없었던 것이다(무음·잡음). 구형
      // 응답에 heard가 없을 수도 있으므로 !== false로 본다.
      const heard = data.heard !== false;
      setNotHeard(prev => ({ ...prev, [clipId]: !heard }));
      if (heard && !passed) {
        const said = String(data.transcript || '').trim();
        const shown = said.length > 40 ? said.slice(0, 40) + '…' : said;
        setFailNote(prev => ({ ...prev, [clipId]: shown ? `이렇게 들렸어요: “${shown}”` : '조금 달랐어요 — 다시 말해볼까요?' }));
      }
      // ① 단어별 색상 피드백 데이터 저장 (서버 wordDiff)
      // 안 들린 시도에는 단어 색을 쓰지 않는다 — 전부 회색이 되어 "다 틀렸다"로
      // 읽힌다. 안내 문구만 띄우고 표현은 중립색으로 둔다.
      if (Array.isArray(data.words) && heard) {
        setWordFeedback(prev => ({ ...prev, [clipId]: data.words }));
      }

      // 시도 이력은 성공 여부와 무관하게 기록 (도장판 🟡 상태)
      setAttemptedIds(prev => new Set(prev).add(clipId));

      if (passed) {
        setScores(prev => ({ ...prev, [clipId]: scoreVal }));
        setPassedClips(prev => new Set(prev).add(clipId));
        setTodayPassed(prev => new Set(prev).add(clipId));

        // 레벨 클리어 감지 — 이 통과로 해당 레벨의 모든 표현이 완성되면
        // 축하를 띄운다(레벨업은 쇼츠가 유일한 엔진이므로 성취 순간도 여기서).
        const lv = (clip.level || '').trim();
        if (lv) {
          const combined = new Set([...passedClips, clipId]);
          // 이미 끝낸 스텝이면 축하하지 않는다 — 전체 랜덤에서는 통과한 표현도
          // 다시 말할 수 있어, 이 검사가 없으면 맞힐 때마다 축하가 뜬다.
          if (isLevelCleared(clips, lv, combined) && !isLevelCleared(clips, lv, passedClips)) {
            setCelebrateLevel(lv);
          }
        }
        if (playerId) {
          try {
            // 서버는 계속 XP·카드를 적립한다(체험단에서 화면에만 안 보일 뿐).
            // 나중에 다시 노출할 때 그동안의 기록이 비어 있지 않도록.
            await fetch('/api/train/complete', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ clip_id: clip.clip_id, card_id: clip.player_name })
            });
          } catch (e) {
            console.error('[Complete API Sync Error]:', e);
          }
        }

        // ⑦ 핸즈프리: 합격 시 잠시 후 자동으로 다음 클립으로 이동.
        // 그 사이 채점 화면을 누르면(내 발음·모범 발음 등) 취소되고, 넘어가기를
        // 누를 때까지 기다린다(cancelAutoNext). 누를 틈을 주려고 1.5→3초.
        if (handsFreeRef.current && !reviewTouchedRef.current) {
          cancelAutoNext();
          autoNextTimerRef.current = setTimeout(() => {
            autoNextTimerRef.current = null;
            if (speakStageRef.current[clipId] === 'review') {
              finishSpeak(clipId);
              goNextClip(clipId);
            }
          }, 3000);
        }
      }
    } catch (err: any) {
      console.warn('STT score evaluation failed.', err);
      // 화면에는 실패로 보이지만 서버에는 시도가 남지 않는다. 이걸 안 남기면
      // 통과율이 "발음을 틀림"과 "채점이 안 됨"을 섞은 숫자가 된다.
      trackEvent({
        event: 'score_error',
        tab: err?.name === 'AbortError' ? 'timeout' : String(err?.name || 'unknown'),
      });
      setSeqResult(prev => ({ ...prev, [clipId]: 'fail' }));
      setFailNote(prev => ({ ...prev, [clipId]: '채점이 안 됐어요 — 다시 말해볼까요?' }));
    }
  };

  // 저장(북마크) 토글 — 낙관적 UI + 서버 upsert/delete. 테이블 미적용/오류
  // 시엔 로컬 상태만 되돌린다(앱이 깨지지 않게).
  const toggleSave = async (clipId: string) => {
    const wasSaved = savedClips.has(clipId);
    // 낙관적 반영
    setSavedClips(prev => {
      const n = new Set(prev);
      if (wasSaved) n.delete(clipId); else n.add(clipId);
      return n;
    });
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error('no user');
      if (wasSaved) {
        const { error } = await supabase.from('saved_clips')
          .delete().eq('player_id', user.id).eq('clip_id', clipId);
        if (error) throw error;
      } else {
        const { error } = await supabase.from('saved_clips')
          .upsert({ player_id: user.id, clip_id: clipId }, { onConflict: 'player_id,clip_id' });
        if (error) throw error;
      }
    } catch (e) {
      // 실패 → 낙관적 반영 되돌리기
      console.warn('[Shorts] toggleSave 실패, 롤백:', e);
      setSavedClips(prev => {
        const n = new Set(prev);
        if (wasSaved) n.add(clipId); else n.delete(clipId);
        return n;
      });
    }
  };

  // 클립 링크 공유 — Web Share(모바일 네이티브 시트) 우선, 미지원 시 클립보드.
  // 유튜브 영상 파일이 아니라 "이 표현을 볼 수 있는 앱 링크"만 공유한다(정책 준수).
  const shareClip = async (clip: any) => {
    const origin = typeof window !== 'undefined' ? window.location.origin : 'https://tal-english.vercel.app';
    const url = `${origin}/?clip=${encodeURIComponent(clip.clip_id)}`;
    const text = `⚽ TAL에서 이 축구 영어 표현 배워봐: "${clip.target_phrase || ''}"`;
    // 어떤 표현을 남에게 보여주고 싶어했는지는 "뭐가 더 필요한가"의 힌트도 된다.
    trackEvent({ event: 'share', tab: 'clip' });
    try {
      if (typeof navigator !== 'undefined' && (navigator as any).share) {
        await (navigator as any).share({ title: 'TAL — Take A Leap', text, url });
        return;
      }
      await navigator.clipboard.writeText(`${text} ${url}`);
      setRailToast('링크가 복사되었어요');
      setTimeout(() => setRailToast(''), 2000);
    } catch (e) { /* 사용자가 공유 취소 등 — 무시 */ }
  };

  // 저장 피드 진입 — 마이 탭 썸네일 탭 시. 진입 시점의 저장 목록을 스냅샷으로
  // 고정하고 쇼츠 탭으로 전환해, 탭한 클립부터 스와이프로 본다.
  const enterSavedFeed = (clip: any) => {
    const snapshot = clips.filter((c: any) => savedClips.has(c.clip_id));
    if (snapshot.length === 0) return;
    setSavedFeedSnapshot(snapshot);
    activePresetIdRef.current = clip.clip_id; // feedClips 변경 effect의 리셋 방지
    setActivePresetId(clip.clip_id);
    activeTabRef.current = 'shorts';
    setActiveTab('shorts');
    // 렌더가 저장 피드로 커밋된 뒤 해당 클립으로 재타깃 + 스크롤
    setTimeout(() => {
      activateClip(clip.clip_id);
      scrollToPreset(clip.clip_id);
    }, 120);
  };

  // 다른 스텝으로 이동 — 사용자가 직접 누를 때만 옮긴다. 누르지 않으면
  // 보던 레벨에 그대로 머물며 남은 중복 장면(같은 표현의 다른 영상)을 본다.
  const goToLevel = (lv: string | null) => {
    if (!lv) return;
    const first = clipsOfLevel(clips, lv)[0];
    setCelebrateLevel(null);
    setMixIds(null);
    setViewingLevel(lv);
    if (first) {
      activePresetIdRef.current = first.clip_id; // feedClips 교체 effect의 리셋 방지
      setActivePresetId(first.clip_id);
      setTimeout(() => {
        activateClip(first.clip_id);
        scrollToPreset(first.clip_id);
      }, 120);
    }
  };
  // 전체 랜덤 시작(또는 다시 섞기) — 들어올 때마다, 그리고 끝까지 볼 때마다 섞는다.
  const startMix = () => {
    // ref로 읽는다 — 플레이어 오류 콜백처럼 오래된 클로저에서도 불린다(goNextClip)
    const passed = mixPreviewRef.current
      ? new Set<string>(clipsRef.current.map((c: any) => c.clip_id))
      : passedClipsRef.current;
    const order = mixFeedOrder(clipsRef.current, passed, activePresetIdRef.current);
    const first = order[0];
    if (!first) return;
    cancelAutoNext();
    const apply = () => {
      setGroupFeed(null);
      setCategoryFilter('');
      setCelebrateLevel(null);
      setProgressOpen(false);
      setMixIds(order.map((c: any) => c.clip_id));
    };
    if (activeTabRef.current === 'shorts') {
      // 보던 중에 바꾼다. 새 순서를 먼저 그린 뒤 맨 위로 올려야, 섞인 카드가
      // 잠깐 활성으로 잡혀 엉뚱한 영상이 재생되는 일이 없다.
      flushSync(apply);
      containerRef.current?.scrollTo({ top: 0, behavior: 'auto' });
      handlePresetTransition(first.clip_id);
      return;
    }
    apply();
    activePresetIdRef.current = first.clip_id;   // feedClips 변경 effect의 리셋 방지
    setActivePresetId(first.clip_id);
    activeTabRef.current = 'shorts';
    setActiveTab('shorts');
    setTimeout(() => {
      containerRef.current?.scrollTo({ top: 0, behavior: 'auto' });
      activateClip(first.clip_id);
    }, 120);
  };

  // 일반 유저 시점 토글 — 피드가 통째로 바뀌므로 새 피드의 첫 클립으로
  // 다시 맞춰 준다. 안 그러면 지금 보던 클립이 새 피드에 없어 빈 화면이 된다.
  const togglePreviewAsUser = () => {
    const next = !previewAsUser;
    try { localStorage.setItem(PREVIEW_AS_USER_KEY, next ? '1' : '0'); } catch (e) {}
    setPreviewAsUser(next);
    setCelebrateLevel(null);
    setMixIds(null);

    // next=true  → 일반 유저 피드(현재 진행 레벨), next=false → 전체 피드
    const lv = viewingLevel || getCurrentLevel(clips, passedClips);
    const nextFeed = next
      ? (lv ? clipsOfLevel(clips, lv) : clips)
      : sortClipsByLevel(clips);
    const first = nextFeed[0];
    if (first) {
      activePresetIdRef.current = first.clip_id;
      setActivePresetId(first.clip_id);
      setTimeout(() => {
        activateClip(first.clip_id);
        scrollToPreset(first.clip_id);
      }, 120);
    }
  };

  const goToNextLevel = () => goToLevel(nextUnlockedLevel);
  const goToPrevLevel = () => goToLevel(prevUnlockedLevel);

  // 분류 피드 진입 — 홈 런처의 "시작하기".
  const enterGroupFeed = (key: string) => {
    const card = groupCards.find(x => x.group.key === key);
    if (!card) return;

    // 경기는 지금의 쇼츠 피드 그대로 둔다 — S1부터 순서대로가 왕기초 원칙이고,
    // 레벨 게이트를 끄면 1주차 측정의 기준이 사라진다.
    if (key === 'pitch') {
      // 모든 스텝을 끝냈으면 전체 랜덤으로 — 들어올 때마다 새로 섞는다.
      if (courseComplete && !isPrivilegedFeed) { startMix(); return; }
      setGroupFeed(null);
      // 지금 학습 중인 스텝에서 시작한다(12/15) — 앞 스텝을 보러 갔다 왔거나
      // 스텝을 깼는데 "다음 스텝"을 안 누른 채 나갔어도, 들어올 때는 진행 중인
      // 스텝으로 맞춘다. 그 스텝에서 아직 통과 못 한 첫 표현부터, 다 통과했으면
      // 스텝의 첫 클립부터. 운영 계정(전체 피드)도 같은 클립으로 맞춘다.
      const lv = getCurrentLevel(clips, passedClips);
      const stepClips = lv ? clipsOfLevel(clips, lv) : [];
      const start =
        stepClips.find((c: any) => !isExpressionPassedInItsLevel(passedExprRef.current, c))
        || stepClips[0];
      if (lv) setViewingLevel(lv);
      setCategoryFilter('');
      setCelebrateLevel(null);
      activeTabRef.current = 'shorts';
      setActiveTab('shorts');
      if (start) {
        activePresetIdRef.current = start.clip_id; // feedClips 교체 effect의 리셋 방지
        setActivePresetId(start.clip_id);
        setTimeout(() => {
          activateClip(start.clip_id);
          scrollToPreset(start.clip_id);
        }, 120);
      }
      return;
    }

    // 듣기 트랙은 들어올 때마다 순서를 섞는다 — 레벨이 없어서 시트 순서를
    // 그대로 쓰면 올 때마다 같은 클립으로 시작한다.
    //
    // 섞는 방식은 DEFAULT_SHUFFLE_MODE(기기별 ?shuffle= 덮어쓰기 우선).
    // 다른 영상으로 넘어갈 때마다 영상을 새로 불러오므로, 방식이 넘김
    // 속도를 좌우한다. clipShuffle 의 주석 참고.
    //
    // 섞는 건 여기 한 번뿐이다. 결과를 groupFeed 에 담아 두므로 스크롤
    // 중에는 순서가 고정된다 — 렌더마다 섞으면 같은 클립을 두 번 보거나
    // 건너뛴다.
    const mode = readShuffleOverride() || DEFAULT_SHUFFLE_MODE;
    const ordered = orderClips(
      card.clips,
      (c: any) => getYoutubeId(String(c?.youtube_url || '')) || String(c?.youtube_url || ''),
      mode,
    );
    console.log('[Shorts] 듣기 트랙 섞기 — ' + shuffleModeLabel(mode) + ' · ' + ordered.length + '개');
    setSwitchStats({ lastMs: 0, lastSame: true, sameN: 0, sameSum: 0, diffN: 0, diffSum: 0 });

    const first = ordered[0];
    if (!first) return;
    setGroupFeed({ group: card.group, clips: ordered });
    activePresetIdRef.current = first.clip_id;   // feedClips 변경 effect의 리셋 방지
    setActivePresetId(first.clip_id);
    activeTabRef.current = 'shorts';
    setActiveTab('shorts');
    setTimeout(() => {
      activateClip(first.clip_id);
      scrollToPreset(first.clip_id);
    }, 120);
  };

  // 분류 피드 나가기 — 고른 곳(홈)으로 복귀.
  const exitGroupFeed = () => {
    setGroupFeed(null);
    activeTabRef.current = 'home';
    setActiveTab('home');
  };

  // 저장 피드 나가기 — 마이 탭으로 복귀. 일반 피드로 되돌린다.
  const exitSavedFeed = () => {
    setSavedFeedSnapshot(null);
    activeTabRef.current = 'my';
    setActiveTab('my');
  };

  // ⑦ 다음 클립으로 스크롤 이동 (스냅 → IntersectionObserver가 전환 처리)
  const goNextClip = (fromClipId: string) => {
    const list = feedClipsRef.current; // 유저에게 보이는 피드 기준
    const idx = list.findIndex((c: any) => c.clip_id === fromClipId);
    if (idx < 0) return;

    const nextInLine = list[idx + 1];
    if (nextInLine) { scrollToPreset(nextInLine.clip_id); return; }

    // 마지막이면 처음으로 — 스와이프 순환과 같은 규칙을 핸즈프리에도 적용.
    // 단 scrollIntoView(smooth)로 되감으면 중간 카드를 전부 스쳐 지나가며
    // 전환이 연쇄하므로, 순환할 때만은 즉시 이동한다.
    if (list.length < 2) return;
    if (isMixFeedRef.current) { startMix(); return; }
    const first = list[0];
    if (!first || first.clip_id === activePresetIdRef.current) return;
    containerRef.current?.scrollTo({ top: 0, behavior: 'auto' });
    handlePresetTransition(first.clip_id);
  };

  // 중앙 탭 — 쇼츠 표준 UX: 음소거 중이면 첫 탭에 소리 켜기, 이후 탭은
  // 일시정지/재생 토글. 스와이프 수정으로 스크롤 컨테이너가 중앙부를 덮어
  // 네이티브 중앙 탭이 플레이어에 닿지 않게 됐으므로 동일 기능을 API로
  // 제공한다(탭은 클릭, 스와이프는 드래그라 서로 간섭 없음). 네이티브
  // 컨트롤바·로고는 하단 스트립에서 그대로 직접 클릭된다(정책 준수).
  const handleCenterTap = (clipId: string) => {
    if (clipId !== activePresetIdRef.current) return;
    // 자동재생으로 꺼진 소리만 중앙 탭으로 켠다. 사용자가 🔇로 직접 껐으면
    // 중앙 탭은 재생·정지만 한다(소리는 다시 🔊로).
    if (isSoundMuted && !userMutedRef.current) { enableSound(clipId); return; }
    const p = getPlayer();
    if (!p) return;
    try {
      if (p.getPlayerState && p.getPlayerState() === 1) {
        p.pauseVideo();
        setIsPlaying(false);
      } else {
        p.playVideo();
        setIsPlaying(true);
      }
    } catch (e) {}
  };

  // 리뷰: 내 발음 듣기
  const playMyRecording = () => {
    const url = myAudioUrlRef.current || myAudioUrl;
    if (!url) return;
    setPlayMsg('');
    const fail = (reason: string, notAllowed = false) => {
      // 크롬에선 재현이 안 됐다 — 현장에서 실패하면 원인(에러 이름)을 받는다.
      trackEvent({ event: 'playback_error', tab: reason.slice(0, 20) });
      setPlayMsg(notAllowed
        ? '소리가 막혀 있어요. 무음 모드를 끄고 다시 눌러 주세요.'
        : '녹음을 재생하지 못했어요. 다시하기로 한 번 더 녹음해 주세요.');
    };
    try {
      if (myAudioElRef.current) myAudioElRef.current.pause();
      const audio = new Audio(url);
      audio.setAttribute('playsinline', ''); // iOS: 전체화면 플레이어로 튀지 않게
      myAudioElRef.current = audio;
      audio.onerror = () => fail(`media_err_${audio.error?.code ?? 'x'}`);
      audio.play().catch((err: any) => fail(String(err?.name || 'unknown'), err?.name === 'NotAllowedError'));
    } catch (e: any) {
      fail(String(e?.name || 'exception'));
    }
  };

  // 리뷰: 모범 답안 듣기 — AI 음성(ElevenLabs 사전생성)만 재생한다.
  // 음성이 없거나 재생에 실패하면 영상 소리로 대신하지 않고 "모범 답안 준비 중"을
  // 띄운다(위 modelPending 주석 참고).
  // which를 넘기면 그 억양을 바로 재생한다(토글 상태를 바꾼 뒤 다시 눌러야
  // 하는 2단계 조작을 없애, 버튼 한 번 = 그 발음 재생으로 단순화).
  const playModelAnswer = (clipId: string, which?: 'us' | 'uk') => {
    const clip = findClip(clipId);
    if (!clip) return;

    if (modelAudioRef.current) {
      try { modelAudioRef.current.pause(); } catch (e) {}
      modelAudioRef.current = null;
    }

    const pick = which || accent;
    if (which) setAccent(which); // 다음 클립에서도 방금 고른 발음을 유지
    const ttsUrl = pick === 'us' ? clip.model_audio_us : clip.model_audio_uk;
    const markPending = () => setModelPending(prev => ({ ...prev, [clipId]: true }));
    if (!ttsUrl) { markPending(); return; }

    const player = getPlayer();
    if (player && player.pauseVideo) {
      try { player.pauseVideo(); } catch (e) {}
    }
    const audio = new Audio(ttsUrl);
    modelAudioRef.current = audio;
    // 재생 시작 실패(파일 없음·차단) — play() 가 거부된다.
    audio.play()
      .then(() => setModelPending(prev => (prev[clipId] ? { ...prev, [clipId]: false } : prev)))
      .catch(err => { console.error('[model-audio] AI 모범 답안 재생 실패:', err); markPending(); });
    // 재생 도중 끊김(네트워크)
    audio.onerror = () => { console.error('[model-audio] AI 모범 답안 로드 오류'); markPending(); };
  };

  // 🎙️ 버튼: 이 클립을 1회성 스픽 모드로 전환.
  // start_sec으로 되감아 1회차·1배속으로 처음부터 재생 → pause_at에서
  // 자동 정지 → 발화 플로우(armed→녹음→리뷰) 진입.
  const enterSpeakMode = (clipId: string) => {
    const clip = findClip(clipId);
    if (!clip) return;

    // Speak 진입 표시 — 녹음까지 갔는지(completed)와 대비해 포기율을 낸다
    if (clipViewRef.current?.clipId === clipId) {
      clipViewRef.current.triggered = true;
    }

    // 🎙️ 버튼 클릭도 실제 제스처 — 소리 상호작용으로 인정 (안내 칩 해제)
    setHasInteracted(true);
    hasInteractedRef.current = true;

    // 진행 중이던 스픽 잔여물 정리 + 재발화 가능하도록 완료 플래그 해제
    resetSpeakArtifacts(clipId);
    spokenDoneRef.current = { ...spokenDoneRef.current, [clipId]: false };
    setSpokenDone(prev => ({ ...prev, [clipId]: false }));
    setSeqResult(prev => ({ ...prev, [clipId]: null }));

    setClipSpeakMode(clipId, true);
    // 1회차·1배속으로 고정 후 처음부터
    phasesRef.current = { ...phasesRef.current, [clipId]: 1 };
    setPhases(prev => ({ ...prev, [clipId]: 1 }));
    setPlaybackRates(prev => ({ ...prev, [clipId]: 1.0 }));

    const player = getPlayer();
    if (player) {
      try {
        player.setPlaybackRate(1.0);
        if (!userMutedRef.current) player.unMute();
        player.seekTo(Number(clip.start_sec || 0), true);
        player.playVideo();
        setIsPlaying(true);
        startMonitoring(clipId);
      } catch (e) {}
    }
  };

  // 5) "넘어가기" — 스픽 종료 후 쇼츠 모드로 복귀 (3회차 감속 루프 재개)
  const finishSpeak = (clipId: string) => {
    cancelAutoNext();
    resetSpeakArtifacts(clipId);

    spokenDoneRef.current = { ...spokenDoneRef.current, [clipId]: true };
    setSpokenDone(prev => ({ ...prev, [clipId]: true }));
    setSeqResult(prev => ({ ...prev, [clipId]: null }));
    setWordFeedback(prev => { const n = { ...prev }; delete n[clipId]; return n; });
    // 1회성 스픽 종료 → 자동 쇼츠 모드 복귀
    setClipSpeakMode(clipId, false);

    const player = getPlayer();
    if (player && player.playVideo) {
      try {
        if (!userMutedRef.current) player.unMute();
        player.playVideo();
        setIsPlaying(true);
        startMonitoring(clipId);
      } catch (e) {}
    }
  };

  const scrollToPreset = (clipId: string) => {
    const el = document.getElementById(`card-${clipId}`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth' });
    }
  };

  const handleLogout = async () => {
    await supabase.auth.signOut();
    localStorage.removeItem('tal_user');
    window.location.href = '/login';
  };

  // ── 마이 탭: 내 레벨/스트릭/구독 정보 로드 (player_dashboard 뷰) ──
  const loadMyStats = async () => {
    if (!playerId) return;
    setMyLoading(true);
    try {
      const { data } = await supabase
        .from('player_dashboard')
        .select('*')
        .eq('player_id', playerId)
        .maybeSingle();
      setMyStats(data || null);

      // 스픽 성공 이력(표현 레벨 계산) — 쇼츠 진행만 반영(source='shorts')
      let { data: attempts, error: aErr } = await supabase
        .from('speak_attempts_log')
        .select('clip_id')
        .eq('passed', true)
        .eq('source', 'shorts');
      if (aErr && /source/i.test(aErr.message || '')) {
        ({ data: attempts } = await supabase.from('speak_attempts_log').select('clip_id').eq('passed', true));
      }
      setPassedClips(new Set((attempts || []).map((a: any) => a.clip_id)));
    } catch (e) {
      console.error('[MyTab] load error:', e);
    } finally {
      setMyLoading(false);
    }
  };

  useEffect(() => {
    if (activeTab === 'my' || activeTab === 'collection') loadMyStats();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, playerId]);

  // 공유: Web Share API → 실패 시 클립보드 복사
  const handleShare = async () => {
    const shareUrl = typeof window !== 'undefined' ? window.location.origin : 'https://tal-english.vercel.app';
    const text = 'TAL — 축구 상황에서 실제 쓰는 영어로 해외 진출까지 ⚽️';
    // 설문의 "추천하겠는가"는 부탁받은 집단에서 크게 부풀려진다. 실제로
    // 공유를 눌렀는지가 훨씬 강한 증거라 행동으로 남긴다.
    trackEvent({ event: 'share', tab: 'app' });
    try {
      if (navigator.share) {
        await navigator.share({ title: 'TAL — Take A Leap', text, url: shareUrl });
        return;
      }
      await navigator.clipboard.writeText(`${text} ${shareUrl}`);
      setShareMsg('링크가 복사되었습니다!');
      setTimeout(() => setShareMsg(''), 2000);
    } catch (e) {
      // 사용자가 공유 취소한 경우 등 — 무시
    }
  };

  if (loading) {
    return (
      <div className={styles.container} style={{ justifyContent: 'center', alignItems: 'center' }}>
        <div className="text-xl font-bold animate-pulse text-white">영상 훈련 데이터를 읽고 있습니다...</div>
      </div>
    );
  }

  return (
    <div className={styles.container}>

      {/* 모바일 스마트폰 목업 프레임 */}
      <div className={styles.phoneFrame}>
        <div className={styles.phoneNotch} />
        
        {/* 전역 탭을 상호작용으로 소모하지 않는다 — 탭 이동/스크롤만으로는
            hasInteracted가 켜지지 않아 "🔇 탭하여 소리 켜기" 안내가 노출되고,
            안내 버튼 또는 중앙 탭(실제 제스처)에서만 소리를 켠다. */}
        <div className={styles.phoneScreen}>

          {/* 레벨 클리어 축하 — 쇼츠 speak로 한 레벨을 완성한 순간 (레벨업의
              유일한 성취 순간). 화면 전체를 덮는 오버레이, '계속'으로 닫는다. */}
          {celebrateLevel && (() => {
            // 축하 문구·체크 그리드도 클리어 판정과 같은 단위(표현)를 쓴다 —
            // 중복 클립까지 세면 "표현 17개 전부 통과"처럼 부풀려진다.
            const members = expressionsOfLevel(clips, celebrateLevel);
            // 표현 수보다 장면이 많으면, 남은 장면은 전부 "1바퀴 이후"에 있다.
            // 클리어하자마자 다음 스텝으로 넘어가면 그 장면들을 영영 못 본다 —
            // 몇 개 남았는지 숫자로 보여줘야 "더 보기"가 선택지가 된다.
            const extraScenes = clipsOfLevel(clips, celebrateLevel).length - members.length;
            return (
              <div className={styles.levelCelebrateOverlay}>
                <div className={styles.celebrateConfetti}>
                  {Array.from({ length: 18 }).map((_, i) => (
                    <span
                      key={i}
                      className={styles.confettiPiece}
                      style={{
                        left: `${(i * 5.3 + 4) % 96}%`,
                        background: CELEBRATE_COLORS[i % CELEBRATE_COLORS.length],
                        animationDelay: `${(i % 6) * 0.18}s`,
                      }}
                    />
                  ))}
                </div>
                <div className={styles.celebrateWrap}>
                  <div className={styles.celebrateBadge}>🏆</div>
                  <h2 className={styles.celebrateTitle}>{levelLabel(celebrateLevel, clips)} 정복! ⚡</h2>
                  <p className={styles.celebrateSub}>
                    표현 {members.length}개 전부 통과!
                    {nextUnlockedLevel ? ` ${levelLabel(nextUnlockedLevel, clips)}이 열렸어요` : ''}
                    {!nextUnlockedLevel && courseComplete ? ' 모든 스텝을 끝냈어요' : ''}
                  </p>
                  {extraScenes > 0 && (
                    <p className={styles.celebrateScenes}>
                      이 스텝에 장면 {extraScenes}개가 더 있어요 — 같은 표현을 다른 상황에서 듣습니다
                    </p>
                  )}
                  <div className={styles.celebrateGrid}>
                    {members.map((m, i) => (
                      <span key={m.key} className={styles.celebrateCell} style={{ animationDelay: `${0.5 + i * 0.18}s` }}>✅</span>
                    ))}
                  </div>
                  {/* 여기서 갈림길을 준다 — 남은 장면을 더 볼지, 다음 스텝으로
                      갈지. 닫기만 하면 방금 정복한 레벨을 계속 본다. */}
                  <div className={styles.celebrateActions}>
                    {nextUnlockedLevel ? (
                      <>
                        <button
                          type="button"
                          className={styles.drillBtnGhost}
                          onClick={() => setCelebrateLevel(null)}
                        >
                          {extraScenes > 0 ? `남은 장면 ${extraScenes}개 보기` : '이 스텝 더 보기'}
                        </button>
                        <button
                          type="button"
                          className={styles.drillBtnPrimary}
                          onClick={goToNextLevel}
                        >
                          {levelLabel(nextUnlockedLevel, clips)} 시작 →
                        </button>
                      </>
                    ) : courseComplete && !mixIds && !isPrivilegedFeed ? (
                      <>
                        <button
                          type="button"
                          className={styles.drillBtnGhost}
                          onClick={() => setCelebrateLevel(null)}
                        >
                          이 스텝 더 보기
                        </button>
                        <button
                          type="button"
                          className={styles.drillBtnPrimary}
                          style={{ wordBreak: 'keep-all' }}
                          onClick={startMix}
                        >
                          전체 랜덤으로 계속하기 →
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className={styles.drillBtnPrimary}
                        onClick={() => setCelebrateLevel(null)}
                      >
                        계속 →
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })()}

          <div style={{ display: activeTab === 'shorts' ? 'flex' : 'none', flexDirection: 'column', flex: 1, overflow: 'hidden' }}>
            {/* 저장 피드 모드 헤더 — 나가기(마이 탭 복귀) + 저장한 영상 표시 */}
            {groupFeed ? (
              /* 분류 피드 머리줄 — 레벨 칩 대신 분류와 소리 조건을 보여준다.
                 레벨 UI(다음 스텝·진행률)는 레벨이 없는 분류에선 뜻이 없다. */
              <div className={styles.presetBar}>
                <div className={styles.presetHeaderRow}>
                  <button type="button" className={styles.savedFeedBack} onClick={exitGroupFeed}>‹ 홈</button>
                  <div style={{ flex: 1 }} />
                  <div className={styles.levelProgressChip}>
                    {groupFeed.group.sound} {groupFeed.group.label} · {groupFeed.clips.length}개
                  </div>
                </div>
              </div>
            ) : savedFeedSnapshot ? (
              <div className={styles.presetBar}>
                <div className={styles.presetHeaderRow}>
                  <button type="button" className={styles.savedFeedBack} onClick={exitSavedFeed}>‹ 저장함</button>
                  <div style={{ flex: 1 }} />
                  <div className={styles.levelProgressChip}>🔖 저장한 영상 · {savedFeedSnapshot.length}개</div>
                </div>
              </div>
            ) : (
            /* 상단 카테고리 필터바 복원 */
            <div className={styles.presetBar}>
              <div className={styles.presetHeaderRow}>
                {/* 이전 스텝으로 되돌아가기 — 지나온 표현을 다시 볼 길 */}
                {!isPrivilegedFeed && !isMixFeed && prevUnlockedLevel && (
                  <button
                    type="button"
                    className={styles.levelBackChip}
                    onClick={goToPrevLevel}
                    aria-label={`${levelLabel(prevUnlockedLevel, clips)}으로 돌아가기`}
                  >
                    ‹ {levelLabel(prevUnlockedLevel, clips)}
                  </button>
                )}

                {/* 레벨 진행 표시 — "지금 어디쯤인지"가 보이면 조금만 더 심리 작동 */}
                {(() => {
                  if (isPrivilegedFeed) {
                    return (
                      <div className={styles.levelProgressChip}>
                        전체 열람 · {clips.length}개
                      </div>
                    );
                  }
                  if (isMixFeed) {
                    return (
                      <div className={styles.levelProgressChip} style={{ cursor: 'default' }}>
                        🔀 전체 랜덤 · {feedClips.length}개
                      </div>
                    );
                  }
                  const curLv = activeLevel;
                  if (!curLv) return <div style={{ flex: 1 }} />;
                  // 이 레벨을 다 끝냈으면 진행률 대신 "다음 스텝" 버튼을 낸다.
                  // 진행률은 이미 100%라 알려줄 게 없고, 이 자리가 유일한
                  // 앞으로 가는 길이다(누르지 않으면 계속 이 레벨을 본다).
                  if (nextUnlockedLevel) {
                    return (
                      <button
                        type="button"
                        className={styles.levelJumpChip}
                        onClick={goToNextLevel}
                      >
                        {levelLabel(nextUnlockedLevel, clips)} 시작 →
                      </button>
                    );
                  }
                  // 마지막 스텝까지 끝냈으면 이 자리가 전체 랜덤으로 가는 길이다
                  if (courseComplete) {
                    return (
                      <button type="button" className={styles.levelJumpChip} onClick={startMix}>
                        전체 랜덤 시작 →
                      </button>
                    );
                  }
                  // 점으로 보여준다 — 숫자는 읽어야 알고 점은 읽지 않아도
                  // 들어온다. 체험단 1일차에 "뭘 안 했는지 모르겠다"가
                  // 나왔는데, 그때도 "3/5 완료"는 이미 떠 있었다.
                  const groups = expressionsOfLevel(clips, curLv);
                  return (
                    <button
                      type="button"
                      className={styles.levelProgressChip}
                      onClick={() => setProgressOpen(v => !v)}
                      aria-expanded={progressOpen}
                      aria-label={`${levelLabel(curLv, clips)} 진행 상황 ${groups.filter(g => isExpressionPassed(g, passedClips)).length}/${groups.length}`}
                    >
                      {levelLabel(curLv, clips)}
                      <span className={styles.progDots} aria-hidden="true">
                        {groups.map(g => (
                          <i
                            key={g.key}
                            className={`${styles.progDot} ${isExpressionPassed(g, passedClips) ? styles.progDotOn : ''}`}
                          />
                        ))}
                      </span>
                      <span className={styles.progCaret} aria-hidden="true">{progressOpen ? '⌃' : '⌄'}</span>
                    </button>
                  );
                })()}
                <div style={{ flex: 1 }} />
                {/* 관리자·QA 전용 — 체험단이 실제로 보는 화면으로 전환 */}
                {isPrivilegedAccount && (
                  <button
                    type="button"
                    className={`${styles.previewToggleBtn} ${previewAsUser ? styles.previewToggleBtnOn : ''}`}
                    onClick={togglePreviewAsUser}
                    title={previewAsUser ? '관리자 시점(전체 열람)으로 돌아가기' : '체험단이 보는 화면으로 전환'}
                  >
                    {previewAsUser ? '🧪 유저 시점 ON' : '🧪 유저 시점'}
                  </button>
                )}
                {/* 카테고리 필터는 1차 체험단 동안 감춘다.
                    다섯 항목 모두 onClick이 목록만 닫을 뿐 실제로 거르지
                    않는 껍데기였고, 헤더에서 가장 먼저 눌러볼 자리라
                    문의가 몰린다. 필터를 진짜로 연결하고 카테고리를 4종
                    이상 채우는 건 2차 진입 조건이므로, 그때 이 블록을
                    되살리면 된다(isListOpen state는 그대로 둔다). */}
              </div>

              {/* 진행 칩을 누르면 펼쳐지는 이번 스텝의 표현 목록.
                  "몇 개 남았나"는 점이 답하고, "어느 것이 남았나"는 여기가 답한다. */}
              {progressOpen && !isPrivilegedFeed && !isMixFeed && activeLevel && (
                <div className={styles.progPanel}>
                  {expressionsOfLevel(clips, activeLevel).map(g => {
                    const ok = isExpressionPassed(g, passedClips);
                    return (
                      <div key={g.key} className={`${styles.progItem} ${ok ? styles.progItemDone : ''}`}>
                        <span className={styles.progMark} aria-hidden="true">{ok ? '✓' : '○'}</span>
                        <span className={styles.progEn}>{g.clip.target_phrase}</span>
                        <span className={styles.progKr}>{(g.clip as any).translation || ''}</span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
            )}

            {/* 상황 필터 바(전체 N · 장면별 칩)는 2026-12-10 에 걷어냈다.
                흰 패널 위에 흰 글자(.catChip color:#fff / background:rgba(255,255,255,.10))라
                선택된 칩 하나만 보였고, 세로로 40px 을 먹어 영상 띠를 좁혔다.
                되살릴 때는 색부터 고쳐야 한다. categoryFilter 는 항상 '' 로 남는다. */}

            {/* 통합 쇼츠 상단 스트립: 세션 진행(⑧) · 연속 학습 게이지(⑥) · 핸즈프리(⑦).
                저장 피드 모드에선 세션·목표 게이지가 저장 목록 기준이라 혼란스러우니 숨긴다. */}
            {/* 분류 피드에선 "오늘의 스픽"·목표 게이지를 숨긴다 — 듣기 전용
                클립에는 통과라는 개념이 없어서 0/8이 그대로 멈춰 있다. */}
            {activeTab === 'shorts' && !savedFeedSnapshot && !groupFeed && feedClips.length > 0 && (() => {
              const sessionClips = feedClips.slice(0, 8);
              const doneCount = sessionClips.filter(c => spokenDone[c.clip_id]).length;
              const remaining = Math.max(0, DAILY_GOAL_SEC - dailyStudied);
              const goalPct = Math.min(100, (dailyStudied / DAILY_GOAL_SEC) * 100);
              return (
                <div className={styles.speakStrip}>
                  {/* ⑧ 세션 진행 세그먼트 */}
                  <div className={styles.sessionRow}>
                    <span className={styles.sessionLabel}>오늘의 스픽 {doneCount}/{sessionClips.length}</span>
                    <div className={styles.segmentBar}>
                      {sessionClips.map((c) => (
                        <span
                          key={c.clip_id}
                          className={`${styles.segment} ${spokenDone[c.clip_id] ? styles.segmentDone : ''} ${activePresetId === c.clip_id ? styles.segmentActive : ''}`}
                        />
                      ))}
                    </div>
                    {/* ⑦ 핸즈프리 토글 */}
                    <button
                      type="button"
                      className={`${styles.handsFreeBtn} ${handsFree ? styles.handsFreeOn : ''}`}
                      onClick={toggleHandsFree}
                    >
                      핸즈프리 {handsFree ? 'ON' : 'OFF'}
                    </button>
                  </div>

                  {/* ⑥ 연속 학습 불꽃 게이지 */}
                  <div className={styles.fireRow}>
                    <span className={styles.fireLabel}>
                      {goalCelebrated || remaining === 0
                        ? '🔥 오늘의 훈련 완료!'
                        : `🔥 오늘의 훈련 완료까지 ${remaining}초`}
                    </span>
                    <div className={styles.fireBar}>
                      <div className={styles.fireProgress} style={{ width: `${goalPct}%` }} />
                    </div>
                  </div>
                </div>
              );
            })()}

            {/* 쇼츠 스테이지: 뒤(z0)=단일 영구 플레이어, 앞(z1)=투명 스냅 피드.
                컨테이너는 pointer-events:none — 터치는 iframe이 받고(네이티브
                컨트롤 클릭 가능), 스와이프는 스크롤 체이닝으로 피드를 굴린다. */}
            {/* 분류 피드(인터뷰·라커룸)는 위에 레벨·진도·게이지가 없어 스테이지가
                길다. 2026-12-10 플레이어를 영상 상자 크기로 줄이면서 경기 피드도
                띠가 180px 넘게 남아, 두 피드가 같은 배치 규칙을 쓴다. */}
            <div className={styles.stageWrap}>
              <div className={styles.playerLayer}>
                {/* 2-플레이어 풀: A/B가 겹쳐 있고 front만 보인다(applyFrontVisual이
                    opacity·z·pointer-events를 직접 토글). back은 가려진 채 다음
                    클립을 불러만 둔다(cue, 재생 없음). */}
                <div id="yt-host-a" className={styles.singleHost}></div>
                <div id="yt-host-b" className={styles.singleHost}></div>
                {/* 로딩 갭 포스터 — 다른 영상 버퍼링 동안 검은 화면 대신 그 클립
                    썸네일을 덮는다. PLAYING 시 posterUrl='' 로 제거된다.
                    pointer-events:none — 네이티브 컨트롤/스크롤을 가로채지 않는다. */}
                {posterUrl && (
                  <div
                    className={styles.loadPoster}
                    style={{ backgroundImage: `url("${posterUrl}")` }}
                  >
                    <div className={styles.loadPosterSpin} />
                  </div>
                )}
              </div>

              {/* 섞기 시험 모드에서만 — 방식과 넘김 시간 실측. 영상 상자 밖(위 띠)에 둔다. */}
              {shuffleTest && (
                <div className={styles.shuffleProbe} aria-hidden="true">
                  {(groupFeed ? shuffleModeLabel(shuffleTest) : '경기(섞기 안 함)')}
                  {switchStats.lastMs > 0 && ` · 방금 ${(switchStats.lastMs / 1000).toFixed(2)}초(${switchStats.lastSame ? '같은' : '다른'} 영상)`}
                  {switchStats.diffN > 0 && ` · 다른 영상 ${switchStats.diffN}회 평균 ${(switchStats.diffSum / switchStats.diffN / 1000).toFixed(2)}초`}
                  {switchStats.sameN > 0 && ` · 같은 영상 ${switchStats.sameN}회 평균 ${(switchStats.sameSum / switchStats.sameN / 1000).toFixed(2)}초`}
                </div>
              )}

              {/* 수직 스냅 스크롤링 쇼츠 피드 (투명 오버레이 카드) */}
              <div
                ref={containerRef}
                className={styles.shortsContainer}
              >
              {feedClips.length > 0 ? (
                renderedClips.map((clip: any) => {
                  const currentPhase = phases[clip.clip_id] || 1;
                  const rate = playbackRates[clip.clip_id] || 1.0;
                  const isCurrentActive = activePresetId === clip.clip_id;

                  // 재생바 구간 (진행률 계산/갱신은 ClipProgressBar가 자체 담당)
                  const startSec = Number(clip.start_sec || 0);
                  const endSec = Number(clip.end_sec || 0);

                  return (
                    <div 
                      key={clip.clip_id} 
                      id={`card-${clip.clip_id}`}
                      data-clip-id={clip.clip_id}
                      className={styles.shortsCard}
                    >
                      <div className={styles.videoArea}>
                        {/* 영상은 카드 뒤 고정 playerLayer의 단일 플레이어가 담당 —
                            카드는 투명하며 오버레이 UI만 얹는다 */}

                        {/* 메인 투명 오버레이 패널 */}
                        <div className={`${styles.overlay} ${!isPlaying ? styles.overlayPaused : ''}`}>
                          
                          {/* 중앙 탭 레이어 — 오버레이 전면을 덮으므로 가장 먼저 그려
                              뒤의 배지·칩·Speak가 클릭을 먼저 가져가게 한다. */}
                          <div
                            className={styles.centerSection}
                            onClick={() => handleCenterTap(clip.clip_id)}
                          />

                          {/* 상단 메타 바 — 영상 상단 바로 위(검은 배경)에 고정 */}
                          <div className={styles.topSection}>
                            {/* 스픽 모드는 1회차(1.0x)만 진행 → 감속 회차 배지 대신 실전 라벨 */}
                            <span className={styles.phaseBadge}>
                              {speakMode[clip.clip_id] ? '🎙️ 실전 스피킹' : `🔥 ${currentPhase}회차 (${rate.toFixed(2)}x)`}
                            </span>

                            <div
                              onClick={() => setSubtitleOn(!subtitleOn)}
                              className={`${styles.advToggle} ${subtitleOn ? styles.advActive : ''}`}
                            >
                              <span className={styles.advLabel}>
                                자막 {subtitleOn ? 'ON' : 'OFF'}
                              </span>
                            </div>
                          </div>

                          {/* muted 안내 — 영상 중앙(일시정지 버튼) 아래에 고정.
                              활성 클립이 실제로 음소거인 동안 매 영상 노출. */}
                          {isCurrentActive && isSoundMuted && !userMuted && !speakMode[clip.clip_id] && !speakStage[clip.clip_id] && (
                            <div className={styles.chipAnchor}>
                              <button
                                type="button"
                                className={styles.soundHint}
                                onClick={(e) => { e.stopPropagation(); enableSound(clip.clip_id); }}
                              >
                                🔇 탭하여 소리 켜기
                              </button>
                            </div>
                          )}

                          {/* 영상 아래 띠 — 자막과 Speak 를 흐름으로 쌓는다.
                              Speak 가 자막 높이를 알아서 피하므로, 예전처럼
                              "자막 최대 높이"를 px 로 박아 둘 필요가 없다. */}
                          <div className={styles.belowVideo}>
                          {/* 자막 — 영상 바로 아래 검은 배경에 고정 */}
                          <div className={styles.captionGroup}>
                            <div className={styles.captionCard}>
                              {subtitleOn && (
                                <>
                                  {/* 영어(위) → 한글 번역(아래).
                                      코치가 길게 말하는 장면은 script_en 에 들린 문장
                                      전체가 있다 — 자막은 그걸 띄우고, 그중 말할
                                      부분만 강조한다. 비어 있으면 지금까지처럼
                                      표현 자체가 자막이 된다. */}
                                  <p className={styles.captionEn}>
                                    {splitCaption(captionText(clip), clip.target_phrase).map((part, i) => (
                                      part.hit
                                        ? <mark key={i} className={styles.captionHit}>{part.text}</mark>
                                        : <span key={i}>{part.text}</span>
                                    ))}
                                  </p>
                                  {clip.translation && clip.translation.trim() !== '' && (
                                    <p className={styles.captionKr}>"{clip.translation}"</p>
                                  )}
                                </>
                              )}
                              {/* 커스텀 재생바 제거 — YouTube 네이티브 진행바와 중복되어
                                  "재생바 2개"로 보이던 문제 해소(네이티브 바는 정책상 유지). */}
                            </div>
                          </div>

                          {/* 하단 줄 — 왼쪽 Speak/듣기 전용, 오른쪽 출처 링크 */}
                          <div className={styles.belowFoot}>
                          <div className={styles.bottomSection}>

                            {isSpeakable(clip) && speakMode[clip.clip_id] && !speakStage[clip.clip_id] && (isMixFeed || !isExpressionPassedInItsLevel(passedExprByLevel, clip)) && (
                              <div className={styles.actionArea}>
                                <div className={styles.speakHintText}>
                                  🎙️ 지정 시점에서 자동으로 멈추면 말하기가 시작됩니다
                                </div>
                              </div>
                            )}

                            {/* 스픽 FAB — 누르면 이 영상만 1회성 스픽 모드.
                                이 스텝에서 이미 통과한 표현의 다른 장면에는 띄우지 않는다.
                                그 장면은 멈추지 않도록 설계돼 있어(같은 말을 장면마다 다시
                                시키면 노출이 아니라 숙제가 된다), 버튼만 남겨 두면 눌러도
                                아무 일이 없어 "Speak이 안 된다"로 읽힌다(체험단 1일차 실측).
                                대신 왜 말할 게 없는지 칩으로 알려 준다. */}
                            {isCurrentActive && !speakStage[clip.clip_id] && !speakMode[clip.clip_id] && (
                              !isSpeakable(clip) ? (
                                <div className={styles.speakDoneChip}>🎧 듣기 전용</div>
                              ) : !isMixFeed && isExpressionPassedInItsLevel(passedExprByLevel, clip) ? (
                                <div className={styles.speakDoneChip}>✓ 통과한 표현 · 듣기만</div>
                              ) : (
                                <>
                                  {/* 처음 한 번만 — 버튼 바로 위 띠. 5초 뒤 저절로 사라진다. */}
                                  {showSpeakHint && (
                                    <div className={styles.speakCoach}>
                                      <span aria-hidden="true">👇</span>
                                      <span><b>🎙️ Speak</b>를 누르면 따라 말할 수 있어요</span>
                                    </div>
                                  )}
                                  <button
                                    type="button"
                                    className={`${styles.speakFab} ${showSpeakHint ? styles.speakFabPulse : ''}`}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      dismissSpeakHint();
                                      enterSpeakMode(clip.clip_id);
                                    }}
                                  >
                                    🎙️ Speak
                                  </button>
                                </>
                              )
                            )}
                          </div>
                          {/* 출처 표시 겸 유튜브로 나가는 링크. 유튜브 로고는
                              재생 중에 숨으므로, 출처가 늘 보이도록 한 줄 더 둔다
                              (Developer Policies III.F.2.a — YouTube 가 출처임을
                              분명히 할 것). */}
                          <a
                            className={styles.ytLink}
                            href={`https://www.youtube.com/watch?v=${getYoutubeId(clip.youtube_url)}&t=${Math.max(0, Math.floor(Number(clip.start_sec || 0)))}s`}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(e) => e.stopPropagation()}
                          >
                            ▶ YouTube에서 보기
                          </a>
                          </div>
                          </div>

                          {/* 위 띠 오른쪽 액션 레일 — 소리 + 저장(북마크) + 공유.
                              영상 위가 아니라 플레이어 바깥 띠에 둔다. */}
                          {isCurrentActive && (
                            <div className={styles.actionRail}>
                              <button
                                type="button"
                                className={styles.railBtn}
                                onClick={(e) => { e.stopPropagation(); toggleSound(); }}
                                aria-label={isSoundMuted ? '소리 켜기' : '소리 끄기'}
                                aria-pressed={isSoundMuted}
                              >
                                <svg className={styles.railIcon} viewBox="0 0 24 24" width="26" height="26"
                                  fill="none" stroke="#ffffff" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
                                  <path d="M11 5 6 9H2v6h4l5 4V5z" fill="#ffffff" />
                                  {isSoundMuted ? (
                                    <>
                                      <path d="m23 9-6 6" />
                                      <path d="m17 9 6 6" />
                                    </>
                                  ) : (
                                    <>
                                      <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                                      <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
                                    </>
                                  )}
                                </svg>
                              </button>
                              <button
                                type="button"
                                className={`${styles.railBtn} ${savedClips.has(clip.clip_id) ? styles.railBtnActive : ''}`}
                                onClick={(e) => { e.stopPropagation(); toggleSave(clip.clip_id); }}
                                aria-label={savedClips.has(clip.clip_id) ? '저장 해제' : '저장'}
                              >
                                <svg className={styles.railIcon} viewBox="0 0 24 24" width="26" height="26"
                                  fill={savedClips.has(clip.clip_id) ? '#ffffff' : 'none'} stroke="#ffffff" strokeWidth="2"
                                  strokeLinejoin="round" strokeLinecap="round">
                                  <path d="M6 3h12a1 1 0 0 1 1 1v17l-7-4-7 4V4a1 1 0 0 1 1-1z" />
                                </svg>
                              </button>
                              <button
                                type="button"
                                className={styles.railBtn}
                                onClick={(e) => { e.stopPropagation(); shareClip(clip); }}
                                aria-label="공유"
                              >
                                <svg className={styles.railIcon} viewBox="0 0 24 24" width="26" height="26"
                                  fill="none" stroke="#ffffff" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
                                  <path d="M22 2 11 13" />
                                  <path d="M22 2 15 22 11 13 2 9z" />
                                </svg>
                              </button>
                              {railToast && <span className={styles.railToast}>{railToast}</span>}
                            </div>
                          )}

                        </div>
                      </div>
                    </div>
                  );
                })
              ) : (
                <div style={{ padding: '80px 20px', textAlign: 'center', color: '#94a3b8' }}>
                  <p>해당 카테고리의 훈련 카드가 비어 있습니다.</p>
                </div>
              )}
              </div>

              {/* 스픽 훈련 오버레이 (armed → recording → review) —
                  스크롤 컨테이너(위 40px·아래 92px 인셋) 바깥, 스테이지 최상위에
                  둔다. 카드 안에 두면 위아래 유튜브 검은 영역이 그대로 드러나
                  흰 채점 배경이 화면을 다 덮지 못한다. */}
              {(() => {
                const sc = feedClips.find((c: any) => c.clip_id === activePresetId);
                if (!sc || !speakStage[sc.clip_id]) return null;
                return (
                  <div
                    className={`${styles.speakStageOverlay} ${styles.overlayBlurActive}`}
                    // 채점 화면 어디든 누르면 핸즈프리 자동 넘김을 멈춘다 — 버튼 밖을
                    // 눌러도 "잠깐 볼게"라는 뜻이다. 캡처 단계라 버튼 동작은 그대로.
                    onPointerDownCapture={onReviewPointerDown}
                  >
                    <div className={styles.lockContent}>

                      {/* ARMED: pause_at 자동 정지 → 원형 Speak 버튼 대기 */}
                      {speakStage[sc.clip_id] === 'armed' && (
                        <>
                          <h3 className={styles.lockTitle}>지금 말할 차례!</h3>
                          {/* ④ 말할 문장 힌트 — 흐리게 표시 */}
                          <p className={styles.targetFaded}>{sc.target_phrase}</p>
                          <button
                            type="button"
                            className={styles.speakCircleBtn}
                            onClick={() => startSpeaking(sc.clip_id)}
                          >
                            <span className={styles.speakCircleIcon}>🎙️</span>
                            <span className={styles.speakCircleLabel}>Speak</span>
                          </button>
                          <button
                            type="button"
                            className={styles.skipSeqBtn}
                            style={{ marginTop: 18 }}
                            onClick={() => finishSpeak(sc.clip_id)}
                          >
                            넘어가기 →
                          </button>
                        </>
                      )}

                      {/* RECORDING: 빨간 원이 곧 정지 버튼 — 아래 별도 완료 버튼을
                          두면 "눌러야 할 곳"이 둘로 나뉘어 헷갈린다. 녹음을 시작한
                          자리에서 그대로 멈추게 한다. */}
                      {speakStage[sc.clip_id] === 'recording' && (
                        <>
                          <p className={styles.targetFaded}>{sc.target_phrase}</p>
                          <div className={styles.recordingBox}>
                            <button
                              type="button"
                              className={styles.micCircleActive}
                              onClick={stopSpeaking}
                              aria-label="말하기 완료"
                            >
                              <span className={styles.micStopIcon} />
                            </button>
                            {/* 올라가는 숫자는 "언제 끝나지?"지만 내려가는 숫자는
                                "이때까지 말하면 되는구나"로 읽힌다. */}
                            <p className={styles.recordingText}>
                              듣고 있어요 · {Math.max(0, REC_MAX_SEC - recElapsed)}초
                            </p>
                            <p className={styles.recordingHint}>말이 끝나면 자동으로 넘어가요</p>
                          </div>
                        </>
                      )}

                      {/* REVIEW: ① 단어별 색상 피드백 + 결과 + 듣기 + ② 다시하기 + 넘어가기 */}
                      {speakStage[sc.clip_id] === 'review' && (
                        <>
                          {/* ① 결과 배지 — 통과면 초록 원형 체크 */}
                          {seqResult[sc.clip_id] == null ? (
                            <div className={styles.rvSpinnerBadge}>
                              <div className={styles.analyzingSpinner} />
                            </div>
                          ) : (
                            <div className={`${styles.rvBadge} ${seqResult[sc.clip_id] === 'pass' ? styles.rvBadgePass : styles.rvBadgeMiss}`}>
                              {seqResult[sc.clip_id] === 'pass' ? '✓' : notHeard[sc.clip_id] ? '🎤' : '↻'}
                            </div>
                          )}

                          {/* 소리가 안 잡혔을 때 — 발음 평가가 아니라 녹음 문제임을
                              먼저 알린다. 이게 없으면 표현이 전부 회색으로 떠서
                              선수가 자기 발음이 틀린 줄 알고 반복한다. */}
                          {notHeard[sc.clip_id] && (
                            <p className={styles.rvNotHeard}>
                              소리가 안 들렸어요 — 마이크에 가까이, 조금 더 크게 말해볼까요?
                            </p>
                          )}
                          {seqResult[sc.clip_id] === 'fail' && !notHeard[sc.clip_id] && failNote[sc.clip_id] && (
                            <p className={styles.rvHeardAs}>{failNote[sc.clip_id]}</p>
                          )}

                          {/* ② 영어 표현 — 화면의 중심. 정확히 말한 단어는 초록색
                              (밑줄 포함), 놓친 단어는 옅은 회색. */}
                          <p className={styles.rvPhrase}>
                            {(wordFeedback[sc.clip_id] ??
                              sc.target_phrase.split(' ').map((w: string) => ({ w, ok: false }))
                            ).map((tok: { w: string; ok: boolean }, i: number) => (
                              <span
                                key={i}
                                className={`${styles.rvWord} ${tok.ok ? styles.rvWordOk : styles.rvWordMiss}`}
                              >
                                {tok.w}
                              </span>
                            ))}
                          </p>
                          {sc.translation && (
                            <p className={styles.rvTranslation}>{sc.translation}</p>
                          )}

                          {/* ③ AI 모범 발음 듣기 — 왼쪽에 미국/영국을 세로로 쌓고,
                              그 오른쪽에 내 발음을 둔다. 각 억양은 AI 오디오가 있는
                              클립에서만 노출하며 누르면 AI 발음만 재생한다(영상 원음
                              폴백 없음). 음성이 하나도 없거나 재생에 실패하면
                              "모범 답안 준비 중"을 보인다. */}
                          <div className={styles.rvListenRow}>
                            <div className={styles.rvAccentCol}>
                              {sc.model_audio_us && (
                                <button type="button" className={styles.rvListenBtn} onClick={() => playModelAnswer(sc.clip_id, 'us')}>
                                  <span className={styles.rvListenIcon}>🔊</span>🇺🇸 미국 발음
                                </button>
                              )}
                              {sc.model_audio_uk && (
                                <button type="button" className={styles.rvListenBtn} onClick={() => playModelAnswer(sc.clip_id, 'uk')}>
                                  <span className={styles.rvListenIcon}>🔊</span>🇬🇧 영국 발음
                                </button>
                              )}
                              {((!sc.model_audio_us && !sc.model_audio_uk) || modelPending[sc.clip_id]) && (
                                <span className={styles.rvModelPending}>모범 답안 준비 중</span>
                              )}
                            </div>
                            <button
                              type="button"
                              className={styles.rvListenBtn}
                              disabled={!myAudioUrl}
                              onClick={playMyRecording}
                            >
                              <span className={styles.rvListenIcon}>▶</span>내 발음
                            </button>
                          </div>
                          {playMsg && <p className={styles.rvTranslation}>{playMsg}</p>}

                          {/* ④ 다시하기 — 알약 하나. 넘어가기는 맨 아래 옅은 글씨. */}
                          <button type="button" className={styles.rvRetryPill} onClick={() => retrySpeak(sc.clip_id)}>
                            <span className={styles.rvRetryIcon}>↻</span>{notHeard[sc.clip_id] ? '다시 말하기' : '다시하기'}
                          </button>
                          <button type="button" className={styles.rvNextText} onClick={() => finishSpeak(sc.clip_id)}>
                            다음으로 넘어가기
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })()}
            </div>
          </div>

          {/* 🎤 챌린지 탭 — 오늘의 랜덤 드릴 (레벨 표현 5문항, MVP 중고등) */}
          {activeTab === 'challenge' && (
            <div className={styles.challengeTab}>
              <ChallengeDrill
                key={practiceClip ? `single-${practiceClip.clip_id}` : 'session'}
                clips={clips}
                passedIds={passedClips}
                singleClip={practiceClip}
                onExit={() => {
                  if (practiceClip) {
                    setPracticeClip(null);
                    setActiveTab('collection');
                  } else {
                    setActiveTab('home');
                  }
                }}
                onResult={() => {
                  // 챌린지는 연습(보너스)이라 레벨·도장판에 관여하지 않는다(C2).
                  // passedClips·attemptedIds·todayPassed 등 진행 상태를 건드리지
                  // 않는다 — 도장판을 초록으로 만드는 유일한 길은 쇼츠 speak.
                  // (연습 기록은 서버가 source='challenge'로 남겨 지표로만 활용)
                }}
              />
            </div>
          )}

          {/* 홈 탭 — 브랜드 소개 + 분류 런처 + 사용법(텍스트 링크).
              예전 주석은 "바로가기는 하단 탭과 중복"이라 입구를 뺐다고 적고
              있었는데, 2026-12-03에 반례가 나왔다: 그날 앱을 연 유일한 선수가
              홈에서 tab_dwell 만 남기고 쇼츠에 들어가지 않은 채 이탈했다.
              하단 탭 "쇼츠"는 들어가 보기 전까지 소리를 내야 하는지 알 수 없다. */}
          {activeTab === 'home' && (
            <div className={styles.homeTab}>
              {/* 브랜드부터 문구까지 한 덩어리로 묶어 화면 가운데에 세운다.
                  아래 사용법 버튼은 이 묶음 밖에 두어 흐름의 끝에 남는다. */}
              <div className={styles.homeCenter}>
                <div className={styles.homeBrand}>
                  <img
                    className={styles.homeBrandLogo}
                    src="/brand/tal-icon-blue.png"
                    alt=""
                    width={44}
                    height={44}
                  />
                  <span className={styles.homeBrandName}>TAL</span>
                </div>

                <p className={styles.homeIntroBody}>
                  <b>Take A Leap</b>은 영어로 도약하다는 의미입니다. TAL은 축구
                  선수들이 실제 축구 상황에서 쓰는 영어를 배워 해외 무대에서도
                  멀리 도약할 수 있도록, 선수들의 해외 진출 성공을 돕는 영어
                  교육 프로그램입니다.
                </p>

                {/* 화면에서 두 번째로 큰 글씨. 소개를 읽고 나서 시선이 여기서
                    멈추고 사용법으로 이어지도록 — 이 문장이 곧 행동 유도다. */}
                <p className={styles.homeIntroKicker}>
                  자, 그럼 이제 영어를 <span className={styles.homeKickerPun}>tal-tal</span> 털어볼까요?
                </p>

                {/* 분류 런처 — 카드 3장 + 소리 조건 + 시작하기.
                    콘텐츠가 있는 분류만 렌더한다. 하나뿐이면 목록을 숨기고
                    버튼만 남긴다 — 고를 게 없는 목록은 결정을 요구하는
                    모양만 남는다. */}
                {groupCards.length > 0 && (
                  <div className={styles.homeLauncher}>
                    {groupCards.length > 1 && (
                      <div className={styles.homeGroupList}>
                        {groupCards.map(({ group, clips: gClips }) => {
                          const on = pickedGroup === group.key;
                          const vId = getYoutubeId(gClips[0]?.youtube_url || '');
                          return (
                            <button
                              key={group.key}
                              type="button"
                              className={`${styles.homeGroupCard} ${on ? styles.homeGroupCardOn : ''}`}
                              aria-pressed={on}
                              onClick={() => setPickedGroup(group.key)}
                            >
                              <span className={styles.homeGroupThumb}>
                                {vId && (
                                  <img src={thumbUrl(vId)} alt="" loading="lazy" />
                                )}
                              </span>
                              <span className={styles.homeGroupText}>
                                {/* 개수는 쓰지 않는다.
                                    경기 카드는 catalog 를 세어 95개라고 적었지만,
                                    눌러서 들어가는 곳은 레벨 게이트가 걸린 쇼츠
                                    피드다 — 레벨 1-10 선수에게는 20개뿐이다.
                                    바르게 세려면 홈 첫 화면에서 통과 기록을
                                    기다려야 하고, 그래도 숫자가 선택을 바꾸지는
                                    않는다. 고를 때 필요한 건 '소리를 내야 하나'
                                    뿐이고 그건 🎤/🎧 아이콘이 말한다.
                                    피드 안 헤더의 개수는 실제 피드 길이라 남긴다. */}
                                <span className={styles.homeGroupName}>
                                  {group.label}
                                </span>
                                <span className={styles.homeGroupDesc}>{group.desc}</span>
                              </span>
                              {/* 소리 조건 — B안의 핵심. 아이콘만 보고 고를 수 있어야 한다 */}
                              <span
                                className={styles.homeGroupSound}
                                aria-label={group.sound === '🎤' ? '소리를 내서 말해요' : '이어폰으로 듣기만 해요'}
                              >
                                {group.sound}
                              </span>
                            </button>
                          );
                        })}

                        {/* AI 선수 릴스 (테스트, 12/17 2차 방문용) — 라커룸 바로 밑.
                            고르는 카드가 아니라 누르면 바로 /reels 로 간다(화면은
                            src/app/(app)/reels). 결과를 보고 지우거나 정식 분류로 옮긴다. */}
                        <button
                          type="button"
                          className={styles.homeGroupCard}
                          onClick={() => router.push('/reels')}
                        >
                          <span className={styles.homeGroupThumb}>
                            <img src="/ai-reels/3_turn.jpg" alt="" loading="lazy" />
                          </span>
                          <span className={styles.homeGroupText}>
                            <span className={styles.homeGroupName}>
                              릴스 영상 <span className={styles.homeReelsTag}>테스트</span>
                            </span>
                            <span className={styles.homeGroupDesc}>보고 바로 따라 말해요</span>
                          </span>
                          <span className={styles.homeGroupSound} aria-label="소리를 내서 말해요">🎤</span>
                        </button>
                      </div>
                    )}

                    <button
                      type="button"
                      className={styles.homeStartBtn}
                      onClick={() => enterGroupFeed(groupCards.length > 1 ? pickedGroup : groupCards[0].group.key)}
                    >
                      시작하기
                    </button>

                    {/* 합숙방에서 폰을 켠 선수가 가장 먼저 확인하고 싶은 것 */}
                    <p className={styles.homeQuietNote}>이어폰만 있으면 조용히 할 수 있어요</p>
                  </div>
                )}

                <button
                  type="button"
                  className={styles.homeGuideToggle}
                  aria-expanded={guideOpen}
                  onClick={() => setGuideOpen(v => !v)}
                >
                  <svg
                    className={styles.homeGuideIcon}
                    viewBox="0 0 100 100"
                    aria-hidden="true"
                  >
                    <circle cx="50" cy="50" r="44" fill="none" stroke="currentColor" strokeWidth="6" />
                    <path
                      d="M39 27 L75 50 L39 73 Z"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="6"
                      strokeLinejoin="round"
                    />
                  </svg>
                  <span className={styles.homeGuideToggleText}>사용법</span>
                </button>

                {/* 펼쳤을 때만 마운트 — 접힌 상태에서 영상을 미리 받지 않게 한다.
                    버튼 바로 아래에 두어 "여기를 눌러 이게 열렸다"가 보이게 한다. */}
                {guideOpen && (
                  <div className={styles.homeGuidePanel}>
                    <GuideDocent embedded />
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Collection 탭 — 레벨 도장판 (MVP 중고등: 카드 채우면 레벨업) */}
          {activeTab === 'collection' && (
            <div className={styles.collectionTab}>
              <CollectionBoard
                clips={clips}
                passedIds={passedClips}
                attemptedIds={attemptedIds}
                todayPassedIds={todayPassed}
                /* onPractice 미전달 = 표현 행이 탭 불가.
                   챌린지가 유일한 연습 화면이라, 노출을 내린 동안 연결하면
                   빈 화면으로 빠진다. 챌린지 복귀 시 다시 넘기면 된다. */
              />
            </div>
          )}

          {/* 마이 탭 — 내 레벨/학습/공유 */}
          {activeTab === 'my' && (() => {
            const s = myStats || {};
            const streakDays = s.streak_days ?? 0;

            // ── 표현 스텝 — 기록 탭과 같은 기준(lib/levels)을 쓴다.
            // 예전에는 여기서만 "클립 5개씩 잘라 세기"를 따로 계산해, 레벨당
            // 표현 수가 5가 아닌 레벨이 생기면 마이탭과 Collection이 서로 다른
            // 레벨을 표시했다.
            const curLevelName = getCurrentLevel(clips, passedClips);
            const { done: doneInLevel, total: levelTotal } = curLevelName
              ? levelProgress(clips, curLevelName, passedClips)
              : { done: 0, total: 0 };
            const levelPct = levelTotal > 0 ? Math.round((doneInLevel / levelTotal) * 100) : 100;
            const remainInLevel = Math.max(0, levelTotal - doneInLevel);
            const week: boolean[] = Array.isArray(s.streak_week) ? s.streak_week : [false, false, false, false, false, false, false];
            const dayLabels = ['월', '화', '수', '목', '금', '토', '일'];
            const displayName = s.display_name || '풋볼러';
            const email = s.email || '';
            const sub = s.subscription_status || 'free';

            return (
              <div className={styles.myTab}>
                {/* 프로필 헤더 */}
                <div className={styles.myHeader}>
                  <div className={styles.myAvatar}>
                    {s.avatar_url ? <img src={s.avatar_url} alt="" className={styles.myAvatarImg} /> : '⚽️'}
                  </div>
                  <div className={styles.myName}>{displayName}</div>
                  {email && <div className={styles.myEmail}>{email}</div>}
                  {/* 선수가 만나는 화면에 유료 잠금이 없으므로 "무료 플랜"은
                      묻지도 않은 결제를 떠올리게 할 뿐이다. 유료 상태일 때만
                      배지를 띄운다. */}
                  {sub !== 'free' && <span className={styles.mySubBadge}>{sub.toUpperCase()}</span>}
                </div>

                {myLoading && <div className={styles.myHint}>내 정보를 불러오는 중...</div>}

                {/* ① 내 진행 — 레벨·연속 학습·완료 표현을 한 카드로 합쳤다.
                    셋 다 "내가 얼마나 했나"라는 같은 질문의 답이라, 카드를
                    따로 두면 무엇을 먼저 볼지 알 수 없었다. */}
                <div className={styles.myCard}>
                  <div className={styles.myCardRow}>
                    <span className={styles.myLevelBadge}>
                      {curLevelName ? levelLabel(curLevelName, clips) : '스텝 준비 중'}
                    </span>
                    <span className={styles.myXpText}>
                      {levelTotal > 0 ? `${doneInLevel} / ${levelTotal} 완료` : ''}
                    </span>
                  </div>
                  <div className={styles.myXpBar}>
                    <div className={styles.myXpFill} style={{ width: `${levelPct}%` }} />
                  </div>
                  <div className={styles.myHint}>
                    {levelTotal === 0 || courseComplete
                      ? '모든 스텝을 끝냈어요! 이제 전체 장면이 랜덤으로 나와요'
                      : remainInLevel > 0
                        ? `다음 스텝까지 ${remainInLevel}개 표현 남았어요`
                        : '이 스텝 완료! 다음 스텝으로 이동합니다'}
                  </div>

                  <div className={styles.myDivider} />

                  {/* 🔥는 남긴다 — 연속이 끊기면 아깝다는 감각을 글자가 대신 못 한다 */}
                  <div className={styles.myCardRow}>
                    <span className={styles.mySubTitle}>🔥 연속 학습</span>
                    <span className={styles.myXpText}>{streakDays}일</span>
                  </div>
                  <div className={styles.myWeekRow}>
                    {dayLabels.map((d, i) => (
                      <div key={i} className={styles.myDayCol}>
                        <span className={`${styles.myDayDot} ${week[i] ? styles.myDayDotOn : ''}`}>
                          {week[i] ? '✓' : ''}
                        </span>
                        <span className={styles.myDayLabel}>{d}</span>
                      </div>
                    ))}
                  </div>

                  <div className={styles.myDivider} />

                  <div className={styles.myCardRow}>
                    <span className={styles.mySubTitle}>완료한 표현</span>
                    <span className={styles.myXpText}>{passedClips.size}개</span>
                  </div>
                </div>

                {/* ② 저장한 영상 — 쇼츠 우측 레일에서 저장한 clip 썸네일 목록.
                    탭하면 저장 피드로 들어가 스와이프하며 본다. */}
                <div className={styles.myCard}>
                  <div className={styles.myCardTitle}>저장한 영상 {savedClips.size > 0 ? `(${savedClips.size})` : ''}</div>
                  {savedClips.size === 0 ? (
                    <p className={styles.myHint}>쇼츠에서 <b>저장</b>을 누르면 여기 모여요.</p>
                  ) : (
                    <div className={styles.savedGrid}>
                      {clips.filter((c: any) => savedClips.has(c.clip_id)).map((c: any) => {
                        const vId = getYoutubeId(c.youtube_url);
                        return (
                          <button
                            key={c.clip_id}
                            type="button"
                            className={styles.savedThumbBtn}
                            onClick={() => enterSavedFeed(c)}
                          >
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img className={styles.savedThumbImg} src={thumbUrl(vId)} alt="" loading="lazy" />
                            <span className={styles.savedThumbPlay}>▶</span>
                            <span className={styles.savedThumbPhrase}>{c.target_phrase}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* ③ 친구에게 공유 — 초대는 설정이 아니라 권하고 싶은 행동이라
                    목록 줄이 아니라 카드로 둔다(버튼이 눈에 보여야 눌린다). */}
                <div className={styles.myCard}>
                  <div className={styles.myCardTitle}>🎁 친구에게 공유</div>
                  <p className={styles.myHint}>친구를 초대하고 함께 축구 영어를 훈련하세요.</p>
                  <button type="button" className={styles.speakButton} onClick={handleShare}>
                    📤 앱 공유하기
                  </button>
                  {shareMsg && <div className={styles.myShareMsg}>{shareMsg}</div>}
                </div>

                {/* ④ 설정 — 알림·로그아웃은 학습 기록이 아니라 앱 설정이다. */}
                <div className={styles.mySection}>
                  <div className={styles.mySectionTitle}>설정</div>

                  {/* 학습 알림 (웹푸시 · iOS 미설치 시 홈화면 추가 안내) */}
                  <PushSettings playerId={playerId} />

                  {/* 문의하기 — 앱 안에서 바로 쓴다. 폰 종류·버전·직전 영상은
                      자동으로 붙고, 운영진은 폰 알림과 /admin/inquiries 로 본다. */}
                  <button
                    type="button"
                    className={`${styles.myRow} ${styles.myRowQuiet}`}
                    onClick={() => setContactOpen(v => !v)}
                    aria-expanded={contactOpen}
                  >
                    <span className={styles.myRowLabel}>문의하기</span>
                    <span className={styles.myRowChevron} aria-hidden="true">{contactOpen ? '⌄' : '›'}</span>
                  </button>

                  {contactOpen && (
                    <InquiryForm device={deviceLine} getAppVersion={() => appVersionRef.current} />
                  )}

                  <button
                    type="button"
                    className={`${styles.myRow} ${styles.myRowQuiet}`}
                    onClick={handleLogout}
                  >
                    <span className={styles.myRowLabel}>로그아웃</span>
                    <span className={styles.myRowChevron} aria-hidden="true">›</span>
                  </button>
                </div>
              </div>
            );
          })()}

          {/* 하단 고정 탭 바 — 홈·쇼츠·기록·마이 4개, 텍스트만 */}
          <div className={styles.bottomTabBar}>
            {([
              ['home', '홈'],
              ['shorts', '쇼츠'],
              ['collection', '기록'],
              ['my', '마이'],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                className={`${styles.tabItem} ${activeTab === key ? styles.tabItemActive : ''}`}
                onClick={() => setActiveTab(key)}
              >
                <span className={styles.tabLabel}>{label}</span>
              </button>
            ))}
          </div>

        </div>
      </div>
    </div>
  );
}
