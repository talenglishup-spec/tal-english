/**
 * 말하기 채점 — 받아쓴 문장(STT)이 목표 표현과 맞는가.
 *
 * /api/train/speak-score(쇼츠·챌린지·재도전 공통)가 쓴다. 라우트 안에 있던
 * 로직을 테스트하려고 분리했다.
 *
 * 체험단 직전 실측으로 바뀐 것:
 *  ① 한국식 발음은 gpt-4o-mini-transcribe가 language:'en'이어도 한글로
 *     받아적는다("Man on" → "맨언", "Over me" → "오바미"). 한글은 영문 비교에서
 *     전부 지워져 0점이 됐다. → 라우트가 whisper-1(한글을 절대 안 씀)을 함께
 *     돌리고, 여기서 더 잘 맞는 쪽을 고른다(pickBestTranscript).
 *  ② 4글자 이하 단어는 완전 일치만 허용했더니 "men"(←man), "taim"(←time)처럼
 *     한국 학습자가 가장 흔히 내는 모음 차이가 전부 탈락했다. → 모음만 다른
 *     경우는 허용하되, 자음이 다르면(hold↔cold) 여전히 탈락.
 *  ③ STT 프롬프트에 정답 문구를 넣으면 무음 파일에서 정답을 그대로 지어내
 *     통과해버린다(검증: 무음 → "Man on!"). → 프롬프트는 정답 없는 일반 문장만
 *     쓰고, 무음에서 모델이 흔히 지어내는 문장은 발화 없음으로 본다.
 *  ④ (12/15) gpt-4o-transcribe를 세 번째 후보로 더했다. 무음 판정은 단어를
 *     지어내지 않는 mini에게만 맡긴다(judgeSpeech).
 */

export const PASS_RATIO = 0.6;

/** 발음이 뭉개져도 의미 전달에 지장 없는 기능어 — 합격 판정에서 뺀다(화면엔 표시) */
export const STOPWORDS = new Set([
  'a', 'an', 'the', 'to', 'of', 'in', 'on', 'at', 'for', 'and', 'or',
  'it', 'is', 'am', 'are', 'be', 'do', 'does', 'did', 'that', 'this',
]);

/** 주 모델용 STT 프롬프트 — 정답 문구를 절대 넣지 않는다(위 ③) */
export const STT_PROMPT =
  'The audio is a short spoken English phrase from football training, said by a Korean learner. ' +
  'Write it in English words only, never in Korean script.';

export const WHISPER_PROMPT = 'Short English football training phrase.';

export const normWord = (w: string) => w.toLowerCase().replace(/[^a-z0-9]/g, '');

export function levenshtein(a: string, b: string): number {
  const t: number[][] = [];
  for (let i = 0; i <= a.length; i++) t[i] = [i];
  for (let j = 0; j <= b.length; j++) t[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      t[i][j] = Math.min(t[i - 1][j] + 1, t[i][j - 1] + 1, t[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return t[a.length][b.length];
}

/** 첫 글자는 두고 나머지 모음을 뺀 자음 뼈대 — "time"→"tm", "taim"→"tm" */
const skeleton = (w: string) => w[0] + w.slice(1).replace(/[aeiouy]/g, '');

/** 철자 유사 허용 — 짧은 단어는 모음 차이만, 긴 단어는 길이에 비례한 편집거리 */
export function fuzzyEq(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  const len = Math.max(a.length, b.length);
  if (len <= 4) {
    // 자음이 다르면 뜻이 다른 단어다(hold↔cold, drop↔trop) — 한 단어짜리
    // 표현은 이 검사가 유일한 관문이라 자음은 엄격하게 본다.
    return a[0] === b[0] && Math.abs(a.length - b.length) <= 1 && skeleton(a) === skeleton(b);
  }
  return levenshtein(a, b) <= (len >= 7 ? 2 : 1);
}

/**
 * 띄어쓰기를 지운 통짜끼리 비교 — fuzzyEq보다 엄격하게 본다.
 *
 * fuzzyEq를 그대로 쓰면 긴 표현에서 편집거리 2까지 허용해 다른 말이 통과한다
 * (실측: "Play short" ↔ "Slay shot" 은 p/s가 다른데 2글자 차이라 통과해버린다).
 * 통짜 비교는 단어 경계를 이미 버린 상태라, 첫 글자 일치 + 한 글자 차이까지만
 * 받아준다.
 */
function joinedEq(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  return a[0] === b[0] && levenshtein(a, b) <= 1;
}

// ── 한글로 적힌 받아쓰기 ────────────────────────────────────────
//
// 주 모델은 language:'en' 과 프롬프트를 무시하고 한국식 발음을 한글로 적는다
// (실측: Double!→"더블", Drop!→"드롭", Play short→"플레이 슈어트").
// 지금까지는 whisper가 그날 영문으로 적어줬는지에 운이 달려 있었다 —
// "더블"은 whisper가 "THE BIRD" 라고 적어서 탈락했다.
//
// 그래서 양쪽을 같은 "자음 부류"로 바꿔 비교한다. 한국어가 영어를 받아적을 때
// 생기는 변형은 거의 전부 체계적이다:
//   · 받침이 될 수 없는 자음 뒤에 'ㅡ'를 끼운다 (drop→드롭, double→더블)
//   · v/f 가 없어 ㅂ/ㅍ 로 간다 (over→오버)
//   · l 과 r 이 한 소리다 (ㄹ)
//   · 모음 앞이 아닌 r 은 사라진다 (short→슈어트, turn→턴)
// 모음을 버리고 자음만 부류로 모으면 이 변형이 전부 흡수된다.
//
// 느슨해지지 않도록 두 가지를 걸었다: ① 편집거리 없이 완전 일치만,
// ② 양쪽 다 자음 부류가 2개 이상일 때만. 1개면(Over!→"ㅍ") 아무 소리나
// 맞아버린다 — 그 경우는 판정을 포기하고 영문 후보에 맡긴다.

const HANGUL = /[가-힣]/;

/**
 * 초성 19개 순서대로. 평음/격음을 구분한다 — 외래어 표기가 이건 꽤 일관적이다
 * (drop→드롭, trap→트랩). 합쳐버리면 "트랩"이 Drop! 에 통과한다(실측 설계 오류).
 * ㅇ은 소리가 없다.
 */
const KR_ONSET = ['g','g','n','d','d','r','m','b','b','s','s','','j','j','c','k','t','p','h'];
/**
 * 종성 28개 순서대로. 받침에서는 격음이 사라져 구분이 없으므로 합친 부류로 쓴다
 * (대문자: B=ㅂ/ㅍ, G=ㄱ/ㅋ, D=ㄷ/ㅌ 계열). ㅇ받침은 ng→n.
 */
const KR_CODA = ['','G','G','GD','n','nD','n','D','r','rG','rm','rB','rD','rD','rB','r','m','B','BD','D','D','n','D','D','G','D','B','D'];

/** 같은 부류가 잇달아 나오면 하나로 — "매너는"의 ㄴㄴㄴ 같은 것 */
const collapse = (s: string) => s.replace(/(.)\1+/g, '$1');

/** 한글 음절을 자음 부류 문자열로. 모음은 버린다(끼워 넣은 'ㅡ'가 함께 사라진다) */
function krClasses(word: string): string {
  let out = '';
  for (const ch of word) {
    const code = ch.charCodeAt(0) - 0xac00;
    if (code < 0 || code > 11171) continue;
    out += KR_ONSET[Math.floor(code / 588)];
    out += KR_CODA[code % 28];
  }
  return collapse(out);
}

const ENG_DIGRAPH: Record<string, string> = { sh: 's', ch: 'c', th: 't', ph: 'p', ck: 'k', qu: 'k', ng: 'n' };
const ENG_ONSET: Record<string, string> = {
  b: 'b', v: 'b',             // 한국어에 v 가 없다 — over→오버
  p: 'p', f: 'p',
  d: 'd', t: 't',
  g: 'g', k: 'k', c: 'k', q: 'k',
  j: 'j', z: 'j',
  l: 'r', r: 'r',             // ㄹ 한 소리다
  m: 'm', n: 'n', s: 's', h: 'h',
};
/** 끝 자음이 받침으로 갈 때의 부류 — 없으면 받침형을 만들지 않는다 */
const ENG_CODA: Record<string, string> = {
  b: 'B', p: 'B', g: 'G', k: 'G', d: 'D', t: 'D', m: 'm', n: 'n', r: 'r',
};

/**
 * 영어 단어를 같은 자음 부류 문자열들로. 변이형이 여럿인 이유:
 *  · 모음이 뒤따르지 않는 r/l 은 한국어 표기에서 사라진다 (short→슈어트, turn→턴)
 *  · 끝 자음은 받침이 되거나(drop→드롭, ㅂ받침) 'ㅡ'를 달고 초성이 된다(short→슈어트)
 */
function engClasses(raw: string): string[] {
  // 끝의 묵음 e — "double"의 l 을 끝 자음으로 보게 한다
  const word = raw.length > 2 && raw.endsWith('e') ? raw.slice(0, -1) : raw;
  let full = '', dropped = '';
  let lastOnset = '';  // 끝 자음의 초성형
  for (let i = 0; i < word.length; i++) {
    let cls = ENG_DIGRAPH[word.slice(i, i + 2)];
    if (cls) i++;
    else cls = ENG_ONSET[word[i]] ?? ''; // 모음·w·y는 버린다
    if (!cls) continue;
    const next = word[i + 1];
    lastOnset = next === undefined ? cls : '';
    full += cls;
    if (cls === 'r' && !(next && /[aeiou]/.test(next))) continue;
    dropped += cls;
  }
  // 단어 중간의 h는 이어 말하면 사라진다 — "take him" → 테이킴, "give him" → 기빔.
  // 첫소리 h(hold→홀드)는 남긴다.
  const bases = [full, dropped];
  for (const b of [full, dropped]) {
    const noH = b.slice(0, 1) + b.slice(1).replace(/h/g, '');
    if (noH !== b) bases.push(noH);
  }
  const out = new Set<string>();
  for (const base of bases) {
    if (!base) continue;
    out.add(collapse(base));
    // 끝 자음을 받침형으로 바꾼 변이형
    const coda = ENG_CODA[lastOnset];
    if (coda && base.endsWith(lastOnset)) out.add(collapse(base.slice(0, -lastOnset.length) + coda));
  }
  return [...out];
}

/** 자음 부류가 이보다 적으면 한글만으로는 판정하지 않는다 */
const KR_MIN_CLASSES = 2;

/** 한글로 적힌 받아쓰기가 목표 단어와 같은 말인가 — 완전 일치만 */
function krEq(targetWord: string, krWord: string): boolean {
  const k = krClasses(krWord);
  if (k.length < KR_MIN_CLASSES) return false;
  const variants = engClasses(targetWord);
  if (!variants.length || variants[0].length < KR_MIN_CLASSES) return false;
  return variants.includes(k);
}

/** 받아쓴 단어 — 한글은 지우지 않고 남긴다(normWord는 영문 전용) */
const normSpoken = (w: string) => w.toLowerCase().replace(/[^a-z0-9가-힣]/g, '');

export type WordMark = { w: string; ok: boolean };

/**
 * target 각 단어가 spoken에 (순서를 지키며) 들어 있는지 LCS로 정렬한다.
 * 반환: target 단어 순서대로 [{ w: 원본단어, ok }] — 화면의 초록/회색 표시용.
 */
export function wordDiff(target: string, spoken: string): WordMark[] {
  const targetWords = target.split(/\s+/).filter(Boolean);
  const t = targetWords.map(normWord);
  const s = spoken.split(/\s+/).map(normSpoken).filter(Boolean);
  // 받아쓴 단어가 한글이면 자음 부류로, 영문이면 철자로 비교한다
  const same = (tw: string, sw: string) => (HANGUL.test(sw) ? krEq(tw, sw) : fuzzyEq(tw, sw));
  const n = t.length;
  const m = s.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = same(t[i], s[j]) ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const ok = new Array(n).fill(false);
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (same(t[i], s[j])) { ok[i] = true; i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
    else j++;
  }

  // 붙여 말하면 STT도 한 단어로 적는다 — 실측: "Man on!" → "Menon."
  // 단어별로는 어느 쪽과도 안 맞지만("man" vs "menon" 편집거리 2), 띄어쓰기를
  // 지우고 보면 "manon" vs "menon" 한 글자 차이다. 실제로 맞게 말한 것이므로
  // 전부 맞은 것으로 본다. 체험단 1일차에 user-clip-71(Man on!)이 이것 하나로
  // 6연속 탈락했다.
  //
  // 둘을 다 본다. 선수가 표현을 반복하면 받아쓰기도 반복되므로("Menon. Menon.")
  // 전체를 이어 붙이면 길이가 안 맞는다 — 그래서 단어 하나하나와도 맞춰 본다.
  if (n > 1 && !ok.every(Boolean)) {
    const tJoined = t.join('');
    const joinedSame = (tj: string, sw: string) => (HANGUL.test(sw) ? krEq(tj, sw) : joinedEq(tj, sw));
    if (tJoined && (s.some(w => joinedSame(tJoined, w)) || joinedSame(tJoined, s.join('')))) {
      return targetWords.map(w => ({ w, ok: true }));
    }
  }

  return targetWords.map((w, idx) => ({ w, ok: ok[idx] }));
}

/** 무음·잡음에서 STT가 흔히 지어내는 문장 — whisper에서 흔히 나오는 환각 */
const SILENCE_HALLUCINATIONS = new Set([
  'you', 'thank you', 'thanks for watching', 'thank you for watching', 'bye',
]);

/**
 * whisper 학습 데이터에 섞인 자막 제작자·광고 문구. 무음이면 이걸 그대로 뱉는다.
 * 실측(12/07 김도현) — 두 후보가 `프롬프트 되뇌기 | Learn English for free
 * www.engvid.com` 이었다. 앞 후보는 걸러졌지만 뒤 후보가 살아남아, 선수는
 * 소리를 못 낸 것이 아니라 **틀린 발음**으로 기록됐다.
 *
 * 낱말 목록으로 쫓지 않고 "주소가 들어 있나"로 본다 — 축구 지시에 웹 주소가
 * 들어갈 일은 없고, 이 환각군(engvid·amara.org·자막 제작자 표기)은 전부
 * 주소나 고정 문구를 달고 나온다. 새 문구가 나와도 같이 걸린다.
 */
const PROMO_HALLUCINATION =
  /(https?:\/\/|www\.|\.com|\.org|\.net|engvid|amara|subtitle[sd]?\s+by|subscribe)/i;

/**
 * STT 프롬프트를 그대로 되뇌었는가.
 *
 * 전에는 프롬프트에서 뽑은 세 조각('korean learner' 등)을 하드코딩해 뒀다.
 * 프롬프트를 고치면 조용히 안 걸리게 되므로, 실제 프롬프트 상수에서 비교할
 * 낱말을 뽑는다. 프롬프트가 바뀌면 이쪽도 따라 바뀐다.
 */
const PROMPT_WORDS: string[][] = [STT_PROMPT, WHISPER_PROMPT].map(p =>
  p.toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(w => w.length > 3));

function echoesPrompt(flat: string): boolean {
  const said = new Set(flat.split(' '));
  return PROMPT_WORDS.some(words => {
    if (words.length === 0) return false;
    const hit = words.filter(w => said.has(w)).length;
    // 프롬프트 낱말의 절반 이상이 그대로 나오면 되뇌기로 본다. 축구 지시는
    // 길어도 열 단어 안쪽이라 우연히 이만큼 겹치지 않는다.
    return hit >= Math.max(4, Math.ceil(words.length / 2));
  });
}

/**
 * 한글도 라틴도 아닌 문자(싱할라·말라얄람·일본어 등)가 섞여 있는가.
 * tsconfig target이 ES2017이라 \p{L} 유니코드 속성을 못 써서 코드포인트로 본다.
 */
function hasForeignScript(text: string): boolean {
  for (const ch of text) {
    const c = ch.codePointAt(0) as number;
    if (c < 0x0370) continue;                 // 라틴·숫자·구두점
    if (c >= 0x1100 && c <= 0x11ff) continue; // 한글 자모
    if (c >= 0x2000 && c <= 0x206f) continue; // 일반 구두점
    if (c >= 0x3000 && c <= 0x303f) continue; // CJK 구두점(。、 등)
    if (c >= 0x3130 && c <= 0x318f) continue; // 한글 호환 자모
    if (c >= 0xac00 && c <= 0xd7a3) continue; // 한글 완성형
    if (c >= 0xd7b0 && c <= 0xd7ff) continue; // 한글 자모 확장
    if (c >= 0xfe00 && c <= 0xfe0f) continue; // 변이 선택자
    return true;
  }
  return false;
}

/** 발화가 없었다고 봐야 하는 받아쓰기인가 */
export function isNoiseTranscript(text: string): boolean {
  const flat = text.toLowerCase().replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim();
  if (flat) {
    if (SILENCE_HALLUCINATIONS.has(flat)) return true;
    // 자막·광고 환각은 원문에서 본다 — flat 은 숫자와 '.'을 지워
    // 'www.engvid.com' 이 'www engvid com' 으로 풀리기 때문이다.
    if (PROMO_HALLUCINATION.test(text)) return true;
    // 무음에서 주 모델이 프롬프트 문장을 그대로 되뇌는 경우(실측)
    return echoesPrompt(flat);
  }
  // 여기 오면 영문이 한 글자도 없는 받아쓰기다.
  //  - 한글만 있는 경우: 한국식 발음을 주 모델이 한글로 적은 것이라 노이즈가
  //    아니다. krEq 경로로 실제 통과한 사례가 있다(user-clip-24 "라인업").
  //  - 그 밖의 문자(싱할라·말라얄람·일본어 등): 발화가 없는데 STT가 지어낸
  //    것이다. 실측 — user-clip-124에서 잡소리가 싱할라·말라얄람 문장으로
  //    나왔고, 이걸 "틀린 발음"으로 잡아 선수가 6번을 헛되게 다시 말했다.
  return hasForeignScript(text);
}

/**
 * 줄여 외쳐도 맞는 말 — 경기에서는 "Line up!"을 "Up!"만 외치기도 한다.
 * 단어 절반(0.5)이라 비율로는 탈락한다. 12/18 체험단에서 앱이 "Up"이라고 정확히
 * 듣고도 탈락시켜 한 선수가 여섯 번을 다시 말했다(user-clip-24).
 * 받아쓰기 전체가 그 말일 때만, 철자까지 같아야 인정한다 — "off"·"oh"는 안 된다.
 */
const SHORT_FORMS: Record<string, string> = { 'line up': 'up' };

function saidShortForm(target: string, spoken: string): boolean {
  const short = SHORT_FORMS[target.split(/\s+/).map(normWord).filter(Boolean).join(' ')];
  const said = spoken.split(/\s+/).map(normSpoken).filter(Boolean);
  return !!short && said.length > 0 && said.every(w => w === short);
}

export type Judgement = { transcript: string; words: WordMark[]; ratio: number; passed: boolean };

export function judgeTranscript(target: string, transcript: string): Judgement {
  const clean = isNoiseTranscript(transcript) ? '' : transcript;
  const words = wordDiff(target, clean);
  const content = words.filter(w => !STOPWORDS.has(normWord(w.w)));
  const gate = content.length > 0 ? content : words; // 전부 기능어면 전체로 판정
  const wordRatio = gate.length > 0 ? gate.filter(w => w.ok).length / gate.length : 0;
  // 온전히 말한 후보가 있으면 그쪽이 뽑히도록, 줄임말은 합격선까지만 올린다
  const ratio = saidShortForm(target, clean) ? Math.max(wordRatio, PASS_RATIO) : wordRatio;
  return { transcript: clean, words, ratio, passed: clean.trim().length > 0 && ratio >= PASS_RATIO };
}

/**
 * 같은 녹음을 여러 STT가 받아쓴 후보 중 목표와 가장 잘 맞는 판정을 고른다.
 * 동점이면 앞(주 모델) 후보를 유지하되, 한글 후보보다는 영문 후보를 고른다 —
 * 판정 결과는 같아도 화면에 "오버미"보다 "over me"를 보여주는 쪽이 낫다.
 */
export function pickBestTranscript(target: string, candidates: string[]): Judgement {
  if (candidates.length === 0) return judgeTranscript(target, '');
  return candidates
    .map(c => judgeTranscript(target, c))
    .reduce((best, cur) => {
      if (cur.ratio > best.ratio) return cur;
      // 노이즈로 판정돼 비워진 후보보다, 글자가 남은 후보를 기록에 남긴다
      // (판정 결과는 어차피 같고, stt_text가 비면 원인 분석이 불가능하다).
      if (cur.ratio === best.ratio && !best.transcript.trim() && cur.transcript.trim()) return cur;
      if (cur.ratio === best.ratio && HANGUL.test(best.transcript) && !HANGUL.test(cur.transcript)) return cur;
      return best;
    });
}

/**
 * 세 STT의 받아쓰기(실패한 호출은 null).
 *  - full:    gpt-4o-transcribe — 영어 발음 인식이 가장 정확하다. 단, 무음에서
 *             축구 단어를 지어낸다(실측: "shoot", "dribble", "Keep the ball").
 *  - mini:    gpt-4o-mini-transcribe — 한국식 발음을 한글로 적어 krEq로 통과시킨다
 *             (체험단 통과 46건 중 6건이 이 경로). 무음에선 프롬프트를 되뇌거나 빈 값.
 *  - whisper: whisper-1 — 무음에선 빈 값을 준다.
 */
export type SttTriple = { full: string | null; mini: string | null; whisper: string | null };

/**
 * 판정 — 세 후보 중 가장 잘 맞는 것을 고르되, 무음 여부는 mini 하나로 정한다.
 * mini가 빈 값·노이즈면 full·whisper가 무슨 말을 적었든 발화 없음이다.
 *
 * 왜 mini인가 — 무음에서 세 모델이 내놓는 것(실측):
 *  - full:    "shoot", "dribble", "goalkeeper", "forward" — 그럴듯한 축구 단어.
 *             그대로 두면 정답이 "Shoot!"인 클립이 말 없이 통과된다.
 *  - whisper: 녹음실에선 빈 값이었지만 폰에선 "Here we go", 긴 영어 문단,
 *             "Learn English for free www.engvid.com"을 지어냈다(12/15 폰 테스트).
 *  - mini:    빈 값이거나 프롬프트 되뇌기·외국 문자 — 전부 isNoiseTranscript가 잡는다.
 *  그리고 실제로 말했을 때 mini가 빈 값·노이즈였던 적은 없다(체험단 65건 중
 *  2건이 노이즈였는데 둘 다 무음 시도였다, 녹음 66건 중 0건).
 *
 * mini 호출이 실패했을 때만 whisper로 무음을 가린다. 둘 다 실패하면 무음
 * 여부를 알 수 없으므로 null — 라우트는 채점 실패로 응답해 다시 말하게 한다.
 */
export function judgeSpeech(target: string, stt: SttTriple): Judgement | null {
  const guard = stt.mini ?? stt.whisper;
  if (guard === null) return null;
  if (!guard.trim() || isNoiseTranscript(guard)) return judgeTranscript(target, '');
  // 동점이면 앞 후보를 남기므로 가장 정확한 full을 앞에 둔다
  return pickBest3(target, stt);
}

function pickBest3(target: string, stt: SttTriple): Judgement {
  const cands = [stt.full, stt.mini, stt.whisper].filter((t): t is string => t !== null);
  return pickBestTranscript(target, cands);
}

/** 도착 중인 받아쓰기 — undefined는 아직 안 옴, null은 호출 실패 */
export type SttPartial = { [K in keyof SttTriple]: string | null | undefined };

export type EarlyDecision = { done: false } | { done: true; result: Judgement | null };

/**
 * 조기 판정 — 받아쓰기가 하나 올 때마다 불러, 더 기다려도 결과가 바뀌지
 * 않으면 바로 끝낸다. 가장 느린 whisper-1(중앙값 1.4초)을 매번 기다리지
 * 않으려고 만들었다(12/15 녹음 72건 시뮬레이션: 인식 대기 1.4초 → 0.57초).
 *
 * 결과는 judgeSpeech를 끝까지 기다린 것과 항상 같다(합격·발화 여부 기준):
 *  - 무음 여부는 mini(실패 시 whisper) 하나로 정해지므로, 그것만 오면 확정.
 *  - 발화가 있으면 판정은 후보들 중 최고 비율이다. 이미 온 후보가 합격이면
 *    늦게 오는 후보가 그 합격을 취소할 수 없다 — 바로 합격으로 끝낸다.
 *  - 아직 아무도 합격이 아니면, 늦게 오는 후보가 합격시킬 수 있으므로 전부 기다린다.
 * 화면에 보일 받아쓰기는 그 시점까지 온 후보 중에서 고른다.
 */
export function judgeSpeechEarly(
  target: string,
  stt: SttPartial,
  opts: { giveUpWhisper?: boolean } = {},
): EarlyDecision {
  // whisper 대기 상한(12/15): 서울 서버에선 whisper가 중앙값 ~2초, 길면 3초 넘게
  // 걸려 오답이 3~4초까지 늘었다. 라우트가 빠른 두 후보가 온 뒤 일정 시간이
  // 지나면 giveUpWhisper로 다시 부른다 — 그때 아직 안 온 whisper는 실패로 본다.
  // 단, mini가 실패해 whisper가 무음 판정 기준이면 포기하지 않는다.
  // 빠른 둘 중 하나라도 한글로 적었으면(발음이 한국식에 가깝다) 포기하지 않는다 —
  // 그때 영어로 받아 주는 건 whisper뿐이다. 실측(12/16): full "테이킴", mini
  // "테이킹"인데 whisper가 2.2초에 "Take him."을 줬고, 상한에 0.24초 차로 잘렸다.
  const anyHangul = HANGUL.test(stt.full || '') || HANGUL.test(stt.mini || '');
  if (opts.giveUpWhisper && !anyHangul && stt.whisper === undefined && typeof stt.mini === 'string' && stt.full !== undefined) {
    stt = { ...stt, whisper: null };
  }
  const settled = stt.full !== undefined && stt.mini !== undefined && stt.whisper !== undefined;
  if (settled) return { done: true, result: judgeSpeech(target, stt as SttTriple) };

  // 무음 판정 기준이 아직 안 왔으면 합격도 확정할 수 없다(full의 지어낸 말일 수 있다)
  const guard = stt.mini === null ? stt.whisper : stt.mini;
  if (guard === undefined) return { done: false };
  if (guard === null) return { done: true, result: null }; // mini·whisper 둘 다 실패
  if (!guard.trim() || isNoiseTranscript(guard)) return { done: true, result: judgeTranscript(target, '') };

  const arrived: SttTriple = {
    full: stt.full ?? null, mini: stt.mini ?? null, whisper: stt.whisper ?? null,
  };
  const best = pickBest3(target, arrived);
  return best.passed ? { done: true, result: best } : { done: false };
}
