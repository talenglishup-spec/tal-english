import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/utils/supabaseServer';
import { getClipItems } from '@/lib/sheets';
import { OpenAI } from 'openai';
import { levenshtein, judgeSpeech, STT_PROMPT, WHISPER_PROMPT, type SttTriple } from '@/lib/speakJudge';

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

export async function POST(req: NextRequest) {
  try {
    const data = await req.formData();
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
      : 'shorts';

    if (!audio || !clip_id) {
      return NextResponse.json({ error: 'Missing required fields' }, { status: 400 });
    }

    // 지연 단축: STT(가장 긴 작업)를 먼저 시작해 두고, 시트 조회와 세션
    // 확인(각각 네트워크 왕복)을 그 시간에 병렬로 흡수한다. 이전에는 넷이
    // 직렬이라 시트 캐시 미스 시 채점 응답이 수 초까지 늘어졌다.
    const sttPromise = (async () => {
      const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
      const buffer = Buffer.from(await audio.arrayBuffer());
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
      const mkFile = () => OpenAI.toFile(buffer, `speech.${ext}`, { type: baseType || 'audio/webm' });
      // 세 모델을 병렬로 돌려 목표와 가장 잘 맞는 쪽을 쓴다(judgeSpeech).
      //  - gpt-4o-transcribe: 영어 발음 인식이 가장 정확(12/15 녹음 비교
      //    37→43/54). 단 무음에서 축구 단어를 지어내 무음 판정엔 안 쓴다.
      //  - gpt-4o-mini-transcribe: 한국식 발음은 language:'en'이어도 한글로
      //    받아적는다(실측: "Man on" → "맨언") — 이게 krEq로 통과되는 경로다.
      //  - whisper-1 + language:'en': 한글로 절대 안 쓰고, 무음엔 빈 값을 준다.
      // 프롬프트에 정답 문구를 넣지 않는다 — 넣으면 무음에서 정답을 지어내
      // 통과해버린다(실측: 무음 파일 → "Man on!").
      // 클라이언트가 12초에 끊으므로 각 호출은 재시도 없이 8초로 제한한다.
      // 가장 느린 건 whisper-1(중앙값 1.4초)이라 하나를 더해도 응답은 그대로다.
      const opts = { timeout: 8000, maxRetries: 0 };
      const run = async (model: string, prompt: string) =>
        (await openai.audio.transcriptions.create(
          { file: await mkFile(), model, language: 'en', prompt }, opts)).text || '';
      const settled = await Promise.allSettled([
        run('gpt-4o-transcribe', STT_PROMPT),
        run('gpt-4o-mini-transcribe', STT_PROMPT),
        run('whisper-1', WHISPER_PROMPT),
      ]);
      const val = (r: PromiseSettledResult<string>) => (r.status === 'fulfilled' ? r.value : null);
      const stt: SttTriple = { full: val(settled[0]), mini: val(settled[1]), whisper: val(settled[2]) };
      // 무음 판정을 맡는 mini·whisper가 둘 다 실패하면 채점할 수 없다
      if (stt.mini === null && stt.whisper === null) {
        throw (settled.find(r => r.status === 'rejected') as PromiseRejectedResult).reason;
      }
      return stt;
    })();
    const clipsPromise = getClipItems();
    const authPromise = (async () => {
      const supabase = await createClient();
      const { data: { user } } = await supabase.auth.getUser();
      return { supabase, user };
    })();

    // 정답 문구는 클라이언트가 보낸 값을 신뢰하지 않고 clip_id로 서버에서
    // 직접 조회한다. 클라이언트가 target_phrase를 임의로 조작해 채점을
    // 우회하는 것을 막기 위함.
    const clips = await clipsPromise;
    const clip = clips.find(c => c.clip_id === clip_id);
    if (!clip || !clip.target_phrase) {
      return NextResponse.json({ error: 'Unknown clip_id' }, { status: 400 });
    }
    const target_phrase = clip.target_phrase;

    let stt: SttTriple;
    try {
      stt = await sttPromise;
    } catch (sttErr: any) {
      // STT 호출 실패를 자동 합격으로 처리하면 오디오를 일부러 깨뜨려
      // 채점을 우회할 수 있으므로, 실패는 실패로 응답한다(채점 실패를
      // 그대로 fail 처리하지 않고 클라이언트가 재시도하도록 에러를 반환).
      console.error('[speak-score] STT failed:', sttErr);
      return NextResponse.json({ error: 'stt_failed' }, { status: 502 });
    }

    // 판정: 점수 숫자가 아니라 "표현을 맞게 말했는가" — 내용어의 PASS_RATIO
    // 이상이 순서대로 인식되면 합격(쇼츠·챌린지·재도전 공통 단일 기준).
    const best = judgeSpeech(target_phrase, stt);
    if (!best) return NextResponse.json({ error: 'stt_failed' }, { status: 502 }); // sttPromise가 이미 막지만 타입상
    const { words, passed } = best;
    const sttLine = [stt.full, stt.mini, stt.whisper].map(c => (c === null ? '(실패)' : c || '(빈값)')).join(' | ');
    // 기록엔 채택된 받아쓰기를 남긴다. 무음으로 판정돼 비었으면 빈 값 그대로 —
    // 원문으로 되돌리면 프롬프트 되뇌기("The audio is a short…")가 분석용
    // stt_text에 섞인다(실측).
    const transcript = best.transcript;
    console.log(`[STT] ${sttLine} → ${passed ? 'PASS' : 'FAIL'} | Target: "${target_phrase}"`);

    const score = getSimilarityScore(transcript, target_phrase); // 로그/분석용으로만 유지

    // RLS Rerouting using @supabase/ssr Server Client (STT와 병렬로 이미 조회됨)
    const { supabase, user } = await authPromise;

    if (user) {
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

      // ── 진단(한시적) — 받아쓰기 두 후보를 따로 남긴다 ──────────────
      // stt_text에는 "채택된 하나"만 들어가서, 한글 받아쓰기("턴" ←Turn!)가
      // 나왔을 때 원인을 가릴 수 없다. 두 가지가 섞여 있기 때문이다.
      //   ① whisper-1도 한글을 쓴다            → 판정 쪽을 손봐야 한다
      //   ② whisper-1 호출이 실패해 한 개만 온다 → 호출 쪽을 손봐야 한다
      // 12/15부터 후보가 셋이다 — "3: full | mini | whisper" 순서, 실패는 (실패).
      // 앞의 "3:"으로 예전 두 후보 기록("2: mini | whisper")과 구분한다.
      // 원인이 가려지면 이 블록은 지운다.
      try {
        await supabase.from('activity_log').insert({
          player_id: user.id,
          event: 'stt_pair',
          tab: `3: ${sttLine}`.slice(0, 300),
          source: clip_id,
        });
      } catch (e) { /* 진단용이라 실패해도 채점에 영향 없음 */ }
    } else {
      console.warn('[speak-score API] Anonymous session, DB write skipped.');
    }

    // heard=false면 "발음이 틀렸다"가 아니라 "소리가 안 잡혔다"다 — 화면이
    // 둘을 구분해 안내해야 한다. 노이즈 판정(isNoiseTranscript)이나 빈
    // 받아쓰기는 모두 발화가 없었던 경우이므로 transcript가 비어 있다.
    // 실측: 잡소리가 싱할라어 문장으로 적혀 전부 빨간 글씨가 떴고, 선수가
    // 같은 표현을 6번 다시 말했다(user-clip-124).
    return NextResponse.json({ passed, score, transcript, words, heard: transcript.trim().length > 0 }, { status: 200 });

  } catch (err: any) {
    console.error('[speak-score API Error]:', err);
    return NextResponse.json({ error: 'internal_error' }, { status: 500 });
  }
}
