/**
 * TAL — Google Sheets client
 * Path: src/lib/sheets.ts
 *
 * Google Sheet "Clips" 탭에서 읽는 컬럼 (이름 기반 매핑 — 시트 내 순서 무관):
 *   active | clip_id | title_ko | youtube_url | player_name
 *   position_tag | type | subtype
 *   start_sec | end_sec | speak_mode | pause_at | target_phrase
 *   nuance_desc | audio_explanation_url | translation
 *   model_audio_us | model_audio_uk   ← AI 모범답안 TTS (ElevenLabs, 억양 2종)
 *   level | level_order               ← 표현 레벨 (S1~) 및 레벨 내 순서 (1~5)
 *   situation_image | situation_desc  ← 챌린지 상황 그림 URL + 1~2줄 설명 (Phase 2)
 *   notes
 *
 * ※ 모든 컬럼은 row.get(name)으로 읽으므로 시트 내 컬럼 순서는 무관하다.
 *
 * 변경 이력:
 *   - context_tag 제거 → type(대분류)으로 대체
 *   - title_en / tags / similar_expressions 컬럼 제거 (2026-07, 미사용 정리)
 *   - start_sec, end_sec 추가 (useYouTubePlayer의 startAt/endAt에 대응)
 *   - cloze 관련 필드 제거 (Shorts Speak Mode로 대체)
 *   - Scope: spreadsheets (읽기+쓰기, Phase 6 어드민 자동화용)
 */

import { GoogleSpreadsheet } from 'google-spreadsheet';
import { JWT } from 'google-auth-library';
import { after } from 'next/server';

// ── Auth ──────────────────────────────────────────────────────
const SHEET_ID      = process.env.GOOGLE_SHEET_ID!;
const SERVICE_EMAIL = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL!;
const rawKey        = process.env.GOOGLE_PRIVATE_KEY || '';
const PRIVATE_KEY   = rawKey.replace(/\\n/g, '\n').replace(/^"|"$/g, '');

// 읽기+쓰기 스코프: Phase 6 어드민 자동화(audio_url, pause_at 기입)에 필요
const auth = new JWT({
    email:  SERVICE_EMAIL,
    key:    PRIVATE_KEY,
    scopes: ['https://www.googleapis.com/auth/spreadsheets'],
});

const doc = new GoogleSpreadsheet(SHEET_ID, auth);

// ── Types ─────────────────────────────────────────────────────
export type PositionTag = 'FW' | 'MF' | 'DF' | 'GK' | 'ALL';

/** 대분류: 필터 탭 기준 */
export type ClipType =
    | 'interview'   // 인터뷰 (기자회견, 경기 후)
    | 'training'    // 훈련 (전술, 입단 첫날)
    | 'match'       // 경기 중
    | 'off_pitch';  // 경기 외 (계약, 라커룸)

/** 소분류: 세부 상황 */
export type ClipSubtype =
    | 'post_match'        // 경기 후 인터뷰
    | 'press_conference'  // 기자 회견
    | 'tactical'          // 감독과 전술
    | 'first_day'         // 입단 첫날
    | 'signing'           // 계약 체결
    | 'locker_room';      // 라커룸

export type ClipItem = {
    clip_id:     string;
    title_ko:    string;
    youtube_url: string;    // https://youtu.be/xxxxx 또는 https://youtube.com/watch?v=xxxxx
    player_name: string;

    // 분류
    position_tag: PositionTag;
    type:         ClipType;     // 대분류 (탭 필터)
    subtype:      ClipSubtype;  // 소분류 (세부 필터)
    /**
     * 상황 분류 — 쇼츠 상단 필터가 쓰는 유일한 축.
     * 수비 / 공격 / 전환·리셋 / 워밍업 / 심판 / 격려 중 하나(빈 값 = 미분류).
     * 값 검증은 `npm run content`가 한다.
     */
    category:     string;
    /**
     * 자막에 띄울 영어 문장 — 코치가 길게 말하는 장면용.
     * 비어 있으면 target_phrase 가 그대로 자막이 된다(대부분의 클립).
     * 말하기 과제·채점·도장판은 언제나 target_phrase 를 쓴다.
     */
    script_en:    string;

    // 재생 구간
    start_sec: number;  // 클립 시작 시점 (영상 전체 중 관련 구간 시작)
    end_sec:   number;  // 클립 종료 시점 (2/3단계 루프 종료점)

    // Speak mode
    speak_mode:    boolean;  // true = pauseAt에서 자동 정지 후 말하기 도전
    pause_at:      number;   // 정지 시점 (start_sec ~ end_sec 사이)
    target_phrase: string;   // 선수가 말하는 영어 문장

    // 뉘앙스 설명 팝업
    nuance_desc:           string;  // 한국어 뉘앙스 설명
    audio_explanation_url: string;  // ElevenLabs TTS 오디오 URL
    translation:           string;  // 한국어 번역 (Sheets 'translation' 컬럼)

    // AI 모범답안 TTS (target_phrase 기반, ElevenLabs 사전생성 → Supabase Storage)
    model_audio_us: string;  // 미국식 억양 mp3 공개 URL (없으면 영상 원음 폴백)
    model_audio_uk: string;  // 영국식 억양 mp3 공개 URL (없으면 영상 원음 폴백)

    // 표현 레벨 (MVP 중고등: S1부터 순서대로 학습·도장판·챌린지 구동)
    level: string;        // "S1", "S2", ... (빈 값 = 미배정)
    level_order: number;  // 레벨 내 순서 1~5 (0 = 미배정)

    // 챌린지 상황 콘텐츠 (Phase 2 — 값이 있으면 드릴 문항에 자동 노출)
    situation_image: string;  // 상황 그림 공개 URL (빈 값 = 미표시)
    situation_desc: string;   // 상황 설명 1~2줄 (빈 값 = 미표시)

    // 메타
    notes: string;
};

// ── Time parsing ──────────────────────────────────────────────
/**
 * 구글 시트에서 시간 셀로 서식된 값("3:20", "1:03:20")과 순수 초 단위 숫자
 * 문자열("200")을 모두 초 단위 숫자로 변환한다.
 * parseFloat("3:20")은 콜론 이전의 "3"만 읽어버려 분:초 구간이 통째로
 * 잘못 인식되는 문제가 있어 별도 파서로 처리한다.
 */
function parseSeconds(raw: string | undefined): number {
    if (!raw) return 0;
    const str = String(raw).trim();
    if (!str) return 0;
    if (!str.includes(':')) return parseFloat(str) || 0;

    const parts = str.split(':').map(p => Number(p.trim()));
    if (parts.some(p => Number.isNaN(p))) return 0;
    return parts.reduce((acc, p) => acc * 60 + p, 0);
}

// ── In-memory cache ───────────────────────────────────────────
let _cache: ClipItem[] | null = null;
let _cacheTime = 0;
let _inflight: Promise<ClipItem[]> | null = null;
const CACHE_TTL = 60 * 1000;      // 이 안이면 캐시를 그대로 쓴다
// 이 안이면 옛 값을 바로 돌려주고 시트는 뒤에서 다시 읽는다(stale-while-revalidate).
// 60초가 지날 때마다 시트 읽기(0.7~1초)가 채점 응답을 붙잡고 있었다 — 정답 표현을
// 알아야 판정할 수 있어서다(12/16 폰 실측: 시트 0.98초가 서버 시간을 정함).
// 이보다 오래된 캐시(한동안 요청이 없던 인스턴스)는 기다려서 새로 읽는다.
const STALE_MAX = 10 * 60 * 1000;

export function clearSheetCache() {
    _cache = null;
    _cacheTime = 0;
}

// ── getClipItems ──────────────────────────────────────────────
export async function getClipItems(): Promise<ClipItem[]> {
    const age = Date.now() - _cacheTime;
    if (_cache && age < CACHE_TTL) return _cache;
    if (_cache && age < STALE_MAX) {
        const p = refreshClipItems();
        // 응답을 보낸 뒤에도 갱신을 마치게 한다. 요청 밖(빌드 등)에서 불리면
        // after()가 던지므로 그냥 흘려보낸다 — 다음 요청이 이어서 쓴다.
        try { after(p); } catch { /* 요청 범위 밖 */ }
        return _cache;
    }
    return refreshClipItems();
}

/** 시트를 읽어 캐시를 채운다. 동시에 여러 번 불려도 한 번만 읽는다. */
function refreshClipItems(): Promise<ClipItem[]> {
    if (!_inflight) {
        _inflight = loadClipItemsFromSheet().finally(() => { _inflight = null; });
    }
    return _inflight;
}

async function loadClipItemsFromSheet(): Promise<ClipItem[]> {
    try {
        await doc.loadInfo();
        const sheet = doc.sheetsByTitle['Clips'];
        if (!sheet) {
            console.warn('[TAL] "Clips" sheet not found');
            return _cache || [];
        }

        const rows = await sheet.getRows();

        const items: ClipItem[] = rows
            .map(row => {
                const activeVal = row.get('active');
                const isActive  = activeVal === 'TRUE' || activeVal === true || activeVal === 'true';
                if (!isActive) return null;

                const speakVal  = row.get('speak_mode');
                const speakMode = speakVal === 'TRUE' || speakVal === true || speakVal === 'true';

                return {
                    clip_id:     row.get('clip_id')     || '',
                    title_ko:    row.get('title_ko')    || '',
                    youtube_url: row.get('youtube_url') || '',
                    player_name: row.get('player_name') || '',

                    position_tag: (row.get('position_tag') || 'ALL')        as PositionTag,
                    type:         (row.get('type')         || 'interview')   as ClipType,
                    subtype:      (row.get('subtype')      || 'post_match')  as ClipSubtype,

                    start_sec: parseSeconds(row.get('start_sec')),
                    end_sec:   parseSeconds(row.get('end_sec')),

                    speak_mode:    speakMode,
                    pause_at:      parseSeconds(row.get('pause_at')),
                    target_phrase: row.get('target_phrase') || '',

                    nuance_desc:           row.get('nuance_desc')           || '',
                    audio_explanation_url: row.get('audio_explanation_url') || '',
                    translation:           row.get('translation')           || '',

                    model_audio_us: row.get('model_audio_us') || '',
                    model_audio_uk: row.get('model_audio_uk') || '',

                    level:       (row.get('level') || '').trim(),
                    level_order: parseInt(row.get('level_order') || '0', 10) || 0,

                    situation_image: row.get('situation_image') || '',
                    situation_desc:  row.get('situation_desc')  || '',
                    category:        String(row.get('category') || '').trim(),
                    script_en:       String(row.get('script_en') || '').trim(),

                    notes: row.get('notes') || '',
                } satisfies ClipItem;
            })
            .filter((item): item is ClipItem => item !== null);

        _cache     = items;
        _cacheTime = Date.now();
        return items;

    } catch (error) {
        console.error('[TAL] Error fetching Google Sheets items:', error);
        return _cache || [];
    }
}

// ── Filter helpers ────────────────────────────────────────────
export function filterByPosition(items: ClipItem[], position: PositionTag): ClipItem[] {
    if (position === 'ALL') return items;
    return items.filter(i => i.position_tag === position || i.position_tag === 'ALL');
}

export function filterByType(items: ClipItem[], type: ClipType): ClipItem[] {
    return items.filter(i => i.type === type);
}

export function filterBySubtype(items: ClipItem[], subtype: ClipSubtype): ClipItem[] {
    return items.filter(i => i.subtype === subtype);
}

export function filterBySpeakMode(items: ClipItem[], speakOnly: boolean): ClipItem[] {
    if (!speakOnly) return items;
    return items.filter(i => i.speak_mode && i.pause_at > 0 && i.target_phrase);
}

// ── YouTube URL → Video ID ────────────────────────────────────
/**
 * 지원 형식:
 *   https://youtu.be/VIDEO_ID
 *   https://www.youtube.com/watch?v=VIDEO_ID
 *   https://www.youtube.com/shorts/VIDEO_ID
 */
export function extractYouTubeId(url: string): string | null {
    if (!url) return null;
    const patterns = [
        /youtu\.be\/([^?&]+)/,
        /[?&]v=([^?&]+)/,
        /\/shorts\/([^?&]+)/,
    ];
    for (const re of patterns) {
        const m = url.match(re);
        if (m) return m[1];
    }
    return null;
}

// ── addClipItem (Google Sheets Insert Row) ────────────────────
// model_audio_us/uk·level·situation_*은 선택 — 클립 추가 후 별도 단계에서 기록된다.
export type NewClipInput = Omit<
    ClipItem,
    'speak_mode' | 'model_audio_us' | 'model_audio_uk' | 'level' | 'level_order'
    | 'situation_image' | 'situation_desc' | 'category' | 'script_en'
> & {
    /** 상황 분류 — 자동 생성 클립은 비워 두고 나중에 시트에서 채운다 */
    category?: string;
    /** 긴 자막 — 자동 생성 클립은 비워 둔다 */
    script_en?: string;
    speak_mode: boolean;
    model_audio_us?: string;
    model_audio_uk?: string;
    level?: string;
    level_order?: number;
    situation_image?: string;
    situation_desc?: string;
};

export async function addClipItem(item: NewClipInput): Promise<boolean> {
    try {
        await doc.loadInfo();
        const sheet = doc.sheetsByTitle['Clips'];
        if (!sheet) {
            console.error('[TAL] "Clips" sheet not found for insertion');
            return false;
        }

        await sheet.addRow({
            active: 'TRUE',
            clip_id: item.clip_id,
            title_ko: item.title_ko,
            youtube_url: item.youtube_url,
            player_name: item.player_name,
            position_tag: item.position_tag,
            type: item.type,
            subtype: item.subtype,
            start_sec: String(item.start_sec),
            end_sec: String(item.end_sec),
            speak_mode: item.speak_mode ? 'TRUE' : 'FALSE',
            pause_at: String(item.pause_at),
            target_phrase: item.target_phrase,
            nuance_desc: item.nuance_desc,
            audio_explanation_url: item.audio_explanation_url,
            translation: item.translation,
            model_audio_us: item.model_audio_us || '',
            model_audio_uk: item.model_audio_uk || '',
            notes: item.notes
        });

        // 인메모리 캐시 무효화
        _cache = null;
        return true;
    } catch (error) {
        console.error('[TAL] Error appending row to Google Sheets:', error);
        return false;
    }
}

// ── updateClipModelAudio (AI 모범답안 TTS URL 기록) ────────────
/**
 * generate-model-audio 라우트(Phase 2)가 ElevenLabs로 생성한 mp3의 공개 URL을
 * 해당 클립 행의 model_audio_us / model_audio_uk 컬럼에 기록한다.
 * 전달된 키만 갱신하며(부분 업데이트), 성공 시 인메모리 캐시를 무효화한다.
 */
export async function updateClipModelAudio(
    clipId: string,
    urls: { model_audio_us?: string; model_audio_uk?: string }
): Promise<boolean> {
    try {
        await doc.loadInfo();
        const sheet = doc.sheetsByTitle['Clips'];
        if (!sheet) {
            console.error('[TAL] "Clips" sheet not found for model-audio update');
            return false;
        }

        const rows = await sheet.getRows();
        const row = rows.find(r => (r.get('clip_id') || '') === clipId);
        if (!row) {
            console.error(`[TAL] clip_id not found for model-audio update: ${clipId}`);
            return false;
        }

        if (urls.model_audio_us !== undefined) row.set('model_audio_us', urls.model_audio_us);
        if (urls.model_audio_uk !== undefined) row.set('model_audio_uk', urls.model_audio_uk);
        await row.save();

        _cache = null;
        return true;
    } catch (error) {
        console.error('[TAL] Error updating model audio URLs:', error);
        return false;
    }
}

