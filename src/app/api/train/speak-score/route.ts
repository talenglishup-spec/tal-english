import { NextRequest, NextResponse, after } from 'next/server';
import { createClient } from '@/utils/supabaseServer';
import { getClipItems } from '@/lib/sheets';
import { aiReelTarget } from '@/lib/aiReels';
import { OpenAI } from 'openai';
import {
  levenshtein, judgeSpeechEarly, STT_PROMPT, WHISPER_PROMPT, type Judgement, type SttPartial,
} from '@/lib/speakJudge';

function getSimilarityScore(s1: string, s2: string): number {
  const clean = (s: string) => s.toLowerCase().replace(/[^a-z0-9\s]/g, '').trim();
  const c1 = clean(s1);
  const c2 = clean(s2);
  if (!c1 && !c2) return 100;
  if (!c1 || !c2) return 0;
  const dist = levenshtein(c1, c2);
  const maxLen = Math.max(c1.length, c2.length);
  return Math.round(((maxLen - dist) / maxLen) * 100);
}

// 판정 로직(normWord·fuzzyEq·wordDiff·기능어·합격 비율)은 lib/speakJudge.ts로 옮겼다 — 테스트하려고.

// 조기 응답 뒤 after()가 늦은 STT(최대 8초)와 기록 저장을 마칠 시간
export const maxDuration = 30;

// 실행 지역은 vercel.json regions(서울 icn1)가 정한다. 라우트별 preferredRegion은
// Vercel이 무시했다(12/15 실측: 지정해도 iad1에서 실행).

export async function POST(req: NextRequest) {
  const t0 = Date.now(); // 구간 시간 측정(진단) — 아래 timing 참고
  try {
    const data = await req.formData();
    const tForm = Date.now() - t0;
    const audio = data.get('audio') as Blob;
    const clip_id = data.get('clip_id') as string;
    // 진행 소스: 'shorts'(레벨 반영, 기본) | 'challenge' | 'collection_retry'
    // (뒤 둘은 연습 — 레벨 미반영). 레벨(passedClips)은 source='shorts'만
    // 집계하므로 연습 통과는 레벨을 올리지 않고 참여도 데이터로만 남는다.
    // collection_retry를 따로 두는 이유: "이미 합격한 표현의 자발적 복습"은
    // 챌린지 드릴과 학습 동기가 달라 분석에서 섞이면 안 된다.
    const modeRaw = (data.get('mode') as string) || 'shorts';
    const source =
      modeRaw === 'challenge' ? 'challenge'
      : modeRaw === 'collection_retry' ? 'collection_retry'
      : modeRaw === 'reels' ? 'reels' // AI 선수 릴스(테스트) — 레벨 미반영
      : 'shorts';

    if (!audio || !clip_id) {
      return NextResponse.json({ error: 'Missing required fields' }, { status: 400 });
    }

    // 지연 단축: STT(가장 긴 작업)를 먼저 시작해 두고, 시트 조회와 세션
    // 확인(각각 네트워크 왕복)을 그 시간에 병렬로 흡수한다. 이전에는 넷이
    // 직렬이라 시트 캐시 미스 시 채점 응답이 수 초까지 늘어졌다.
    const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
    const bufferPromise = audio.arrayBuffer().then(b => Buffer.from(b));
    // 업로드된 파일의 실제 포맷을 그대로 넘긴다. 예전에는 webm으로 고정해
    // 두어, iOS가 보낸 mp4 데이터에 webm 딱지가 붙어 STT가 해독하지
    // 못했다(아이폰에서 말하기가 전혀 통과되지 않던 원인).
    const uploadedName = typeof (audio as any).name === 'string' ? (audio as any).name : '';
    const uploadedType = audio.type || '';
    const EXT_BY_TYPE: Record<string, string> = {
      'audio/webm': 'webm', 'audio/ogg': 'ogg',
      'audio/mp4': 'mp4', 'audio/m4a': 'm4a', 'audio/aac': 'aac',
      'audio/mpeg': 'mp3', 'audio/wav': 'wav',
    };
    const baseType = uploadedType.split(';')[0].trim();
    const ext =
      (uploadedName.match(/\.([A-Za-z0-9]{2,4})$/)?.[1] || '').toLowerCase()
      || EXT_BY_TYPE[baseType]
      || 'webm';
    // 세 모델을 병렬로 돌려 목표와 가장 잘 맞는 쪽을 쓴다(judgeSpeech).
    //  - gpt-4o-transcribe: 영어 발음 인식이 가장 정확(12/15 녹음 비교
    //    37→43/54). 단 무음에서 축구 단어를 지어내 무음 판정엔 안 쓴다.
    //  - gpt-4o-mini-transcribe: 한국식 발음은 language:'en'이어도 한글로
    //    받아적는다(실측: "Man on" → "맨언") — 이게 krEq로 통과되는 경로다.
    //  - whisper-1 + language:'en': 한글로 절대 안 쓴다. mini가 엉뚱하게 적은
    //    걸 맞혀 통과시킨 경우가 체험단에서 7건("어머니" ← Over me).
    // 프롬프트에 정답 문구를 넣지 않는다 — 넣으면 무음에서 정답을 지어내
    // 통과해버린다(실측: 무음 파일 → "Man on!").
    // 클라이언트가 12초에 끊으므로 각 호출은 재시도 없이 8초로 제한한다.
    const opts = { timeout: 8000, maxRetries: 0 };
    const run = async (model: string, prompt: string) => {
      const file = await OpenAI.toFile(await bufferPromise, `speech.${ext}`, { type: baseType || 'audio/webm' });
      return (await openai.audio.transcriptions.create({ file, model, language: 'en', prompt }, opts)).text || '';
    };
    // 도착하는 대로 채워 넣는다 — undefined는 아직, null은 실패.
    // 판정은 조기 판정(judgeSpeechEarly)으로, 결과가 확정되는 순간 응답한다.
    // 가장 느린 whisper-1(중앙값 1.4초)을 매번 기다리지 않는다.
    const stt: SttPartial = { full: undefined, mini: undefined, whisper: undefined };
    // 각 후보가 도착한 시각(요청 시작 기준 ms) — 어느 구간이 느린지 보려고
    const arrivedMs: Record<keyof SttPartial, number | null> = { full: null, mini: null, whisper: null };
    let sttError: unknown = null;
    let onArrive: (() => void) | null = null;
    const track = (key: keyof SttPartial, p: Promise<string>) =>
      p.then(
        t => { stt[key] = t; arrivedMs[key] = Date.now() - t0; onArrive?.(); },
        e => { stt[key] = null; arrivedMs[key] = Date.now() - t0; sttError ??= e; onArrive?.(); },
      );
    const allStt = Promise.all([
      track('full', run('gpt-4o-transcribe', STT_PROMPT)),
      track('mini', run('gpt-4o-mini-transcribe', STT_PROMPT)),
      track('whisper', run('whisper-1', WHISPER_PROMPT)),
    ]);
    const clipsPromise = getClipItems();
    const authPromise = (async () => {
      const supabase = await createClient();
      const { data: { user } } = await supabase.auth.getUser();
      return { supabase, user };
    })();
    // 응답 전에 끝나지 않아도 after()에서 기다리므로 처리되지 않은 거부로 남지 않게
    authPromise.catch(() => {});

    // 정답 문구는 클라이언트가 보낸 값을 신뢰하지 않고 clip_id로 서버에서
    // 직접 조회한다. 클라이언트가 target_phrase를 임의로 조작해 채점을
    // 우회하는 것을 막기 위함.
    // AI 선수 릴스(테스트)는 시트에 없다 — 서버 목록(lib/aiReels)에서 찾는다.
    const reelTarget = aiReelTarget(clip_id);
    if (reelTarget) clipsPromise.catch(() => {}); // 기다리지 않으므로 거부를 흘려보낸다
    const clips = reelTarget ? [] : await clipsPromise;
    const tClips = Date.now() - t0;
    const clip = reelTarget ? null : clips.find(c => c.clip_id === clip_id);
    if (!reelTarget && (!clip || !clip.target_phrase)) {
      return NextResponse.json({ error: 'Unknown clip_id' }, { status: 400 });
    }
    const target_phrase = reelTarget ?? clip!.target_phrase;

    // 판정: 점수 숫자가 아니라 "표현을 맞게 말했는가" — 내용어의 PASS_RATIO
    // 이상이 순서대로 인식되면 합격(쇼츠·챌린지·재도전 공통 단일 기준).
    // 모든 호출이 8초 안에 끝나거나 실패하므로 이 대기는 반드시 끝난다.
    // whisper 대기 상한 — full·mini가 다 왔는데 판정이 안 났으면(둘 다 오답)
    // whisper는 WHISPER_GRACE_MS만 더 기다린다. 서울 서버에선 whisper가 중앙값
    // ~2초라 오답이 3~4초까지 늘었다(12/15 폰 실측). whisper만 맞혀 주는 경우는
    // 드물다(12/15 녹음 72건 중 1건). 단 빠른 둘이 한글로 적었으면 상한을 두지
    // 않는다 — 그 경우가 바로 whisper가 맞혀 주는 경우다(judgeSpeechEarly).
    const WHISPER_GRACE_MS = 800;
    let graceTimer: ReturnType<typeof setTimeout> | null = null;
    let giveUpWhisper = false;
    const best = await new Promise<Judgement | null>(resolve => {
      const check = () => {
        const d = judgeSpeechEarly(target_phrase, stt, { giveUpWhisper });
        if (d.done) {
          onArrive = null;
          if (graceTimer) clearTimeout(graceTimer);
          resolve(d.result);
          return;
        }
        if (!graceTimer && stt.full !== undefined && typeof stt.mini === 'string' && stt.whisper === undefined) {
          graceTimer = setTimeout(() => { giveUpWhisper = true; check(); }, WHISPER_GRACE_MS);
        }
      };
      onArrive = check;
      check();
    });
    if (!best) {
      // STT 호출 실패를 자동 합격으로 처리하면 오디오를 일부러 깨뜨려
      // 채점을 우회할 수 있으므로, 실패는 실패로 응답한다(채점 실패를
      // 그대로 fail 처리하지 않고 클라이언트가 재시도하도록 에러를 반환).
      // 무음 판정을 맡는 mini·whisper가 둘 다 실패한 경우다.
      console.error('[speak-score] STT failed:', sttError);
      return NextResponse.json({ error: 'stt_failed' }, { status: 502 });
    }
    const { words, passed } = best;
    // 기록엔 채택된 받아쓰기를 남긴다. 무음으로 판정돼 비었으면 빈 값 그대로 —
    // 원문으로 되돌리면 프롬프트 되뇌기("The audio is a short…")가 분석용
    // stt_text에 섞인다(실측).
    const transcript = best.transcript;
    const score = getSimilarityScore(transcript, target_phrase); // 로그/분석용으로만 유지
    const decidedAt = { full: stt.full !== undefined, mini: stt.mini !== undefined, whisper: stt.whisper !== undefined };
    const tDecide = Date.now() - t0;

    // 기록은 응답을 보낸 뒤에 한다 — 서버(미국)와 DB(아시아) 사이 왕복이라
    // 저장 두 건이 응답을 수백 ms 붙잡고 있었다. after()는 응답 후에도
    // 함수가 이 작업을 마칠 때까지 살아 있게 한다.
    after(async () => {
      // 진단 기록에는 세 후보를 모두 남기려고, 조기 응답했더라도 나머지를 기다린다
      await allStt;
      const sttLine = (['full', 'mini', 'whisper'] as const)
        .map(k => {
          const c = stt[k];
          const v = c === null || c === undefined ? '(실패)' : c || '(빈값)';
          return decidedAt[k] ? v : `${v}*`; // * = 응답 뒤에 도착(판정에 안 쓰임)
        })
        .join(' | ');
      // 구간 시간(ms, 요청 시작 기준): d=응답 시점, p=업로드 파싱, c=시트 조회,
      // f·m·w=각 인식기 도착. 폰 쪽 전체 왕복은 score_timing 이벤트로 따로 온다.
      const ms = (v: number | null) => (v === null ? '-' : String(v));
      const timing = `[d${tDecide} p${tForm} c${tClips} f${ms(arrivedMs.full)} m${ms(arrivedMs.mini)} w${ms(arrivedMs.whisper)}]`;
      console.log(`[STT] ${timing} ${sttLine} → ${passed ? 'PASS' : 'FAIL'} | Target: "${target_phrase}"`);

      let auth: Awaited<typeof authPromise>;
      try { auth = await authPromise; } catch (e) { console.error('[speak-score] auth failed:', e); return; }
      const { supabase, user } = auth;
      if (!user) {
        console.warn('[speak-score API] Anonymous session, DB write skipped.');
        return;
      }
      const baseRow = {
        player_id: user.id,
        clip_id,
        stt_text: transcript,
        levenshtein_score: score,
        passed,
      };
      let { error: dbError } = await supabase
        .from('speak_attempts_log')
        .insert({ ...baseRow, source }); // 'shorts'=레벨 반영 / 'challenge'=연습

      // 마이그레이션(source 컬럼) 미적용 환경 폴백 — 컬럼 없이 기록해 기록
      // 유실을 막는다. 컬럼이 생기면 자동으로 위 경로가 성공한다.
      if (dbError && /source/i.test(dbError.message || '')) {
        ({ error: dbError } = await supabase.from('speak_attempts_log').insert(baseRow));
      }
      if (dbError) {
        console.error('[speak-score DB Log Error]:', dbError.message);
      }

      // ── 진단(한시적) — 받아쓰기 세 후보를 따로 남긴다 ──────────────
      // stt_text에는 "채택된 하나"만 들어가서 어느 모델이 무엇을 들었는지
      // 가릴 수 없다. "3: full | mini | whisper" 순서, 실패는 (실패),
      // 응답 뒤에 도착해 판정에 안 쓰인 후보는 끝에 * — 조기 응답이 결과를
      // 바꾸지 않는지 실데이터로 확인하는 용도다.
      // 예전 두 후보 기록("2: mini | whisper")과는 앞 숫자로 구분한다.
      // 원인이 가려지면 이 블록은 지운다.
      try {
        await supabase.from('activity_log').insert({
          player_id: user.id,
          event: 'stt_pair',
          tab: `3: ${timing} ${sttLine}`.slice(0, 300),
          source: clip_id,
        });
      } catch (e) { /* 진단용이라 실패해도 채점에 영향 없음 */ }
    });

    // heard=false면 "발음이 틀렸다"가 아니라 "소리가 안 잡혔다"다 — 화면이
    // 둘을 구분해 안내해야 한다. 노이즈 판정(isNoiseTranscript)이나 빈
    // 받아쓰기는 모두 발화가 없었던 경우이므로 transcript가 비어 있다.
    // 실측: 잡소리가 싱할라어 문장으로 적혀 전부 빨간 글씨가 떴고, 선수가
    // 같은 표현을 6번 다시 말했다(user-clip-124).
    // server_ms: 서버가 응답을 만들기까지 걸린 시간 — 폰이 잰 전체 왕복에서
    // 빼면 업로드·네트워크 몫이 나온다(score_timing).
    return NextResponse.json(
      { passed, score, transcript, words, heard: transcript.trim().length > 0, server_ms: tDecide },
      { status: 200, headers: { 'Server-Timing': `form;dur=${tForm}, clips;dur=${tClips}, decide;dur=${tDecide}` } },
    );

  } catch (err: any) {
    console.error('[speak-score API Error]:', err);
    return NextResponse.json({ error: 'internal_error' }, { status: 500 });
  }
}
