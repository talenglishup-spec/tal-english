/**
 * lib/speakJudge 회귀 테스트 — `npm test`
 *
 * 케이스는 체험단 직전 실측에서 나온 실제 받아쓰기를 그대로 쓴다
 * (OpenAI TTS로 한국식 발음을 합성해 두 STT 모델에 넣은 결과).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  fuzzyEq, judgeTranscript, pickBestTranscript, isNoiseTranscript, STT_PROMPT,
  WHISPER_PROMPT, judgeSpeech, judgeSpeechEarly, type SttTriple, type SttPartial,
} from '../src/lib/speakJudge.ts';

// ── 짧은 단어: 모음 차이는 허용, 자음 차이는 탈락 ──────────────
test('모음만 다른 짧은 단어는 같은 단어로 본다', () => {
  assert.ok(fuzzyEq('man', 'men'));
  assert.ok(fuzzyEq('time', 'taim'));
  assert.ok(fuzzyEq('me', 'mi'));
});

test('자음이 다른 짧은 단어는 탈락 — 뜻이 다른 단어다', () => {
  assert.equal(fuzzyEq('hold', 'cold'), false);
  assert.equal(fuzzyEq('drop', 'trop'), false);
  assert.equal(fuzzyEq('over', 'oba'), false);
  assert.equal(fuzzyEq('on', 'in'), false);
});

test('긴 단어는 기존대로 길이 비례 편집거리', () => {
  assert.ok(fuzzyEq('organized', 'organised'));
  // 7글자 이상은 2회 편집까지 허용(기존 규칙 그대로) — 전혀 다른 단어만 탈락
  assert.equal(fuzzyEq('defender', 'attacker'), false);
});

// ── 실측 받아쓰기 판정 ─────────────────────────────────────────
test('실측: "Men on" 은 Man on! 통과 (예전엔 탈락)', () => {
  assert.equal(judgeTranscript('Man on!', 'Men on').passed, true);
});

test('실측: 한글 받아쓰기 "맨언" 도 통과 — 맞게 말한 것이다', () => {
  // 한글 판정이 없던 때는 이게 탈락이 정상이라고 적어두었다. 체험단 실측에서
  // 주 모델이 한글로 적고 whisper까지 빗나가면 맞게 말해도 탈락한다는 게
  // 드러났다("더블" + "THE BIRD"). 자음 부류 비교를 넣어 기대값을 뒤집었다.
  assert.equal(judgeTranscript('Man on!', '맨언').passed, true);
});

test('틀린 표현은 탈락', () => {
  assert.equal(judgeTranscript('Man on!', 'Time.').passed, false);
  assert.equal(judgeTranscript('Hold!', 'Cold.').passed, false);
  assert.equal(judgeTranscript('Drop!', 'Hello, how are you?').passed, false);
});

test('긴 표현은 문장부호·대소문자 무관 통과', () => {
  assert.equal(judgeTranscript('Close the distance!', 'close the distance').passed, true);
});

// ── 무음·환각: 절대 통과하면 안 된다 ────────────────────────────
test('무음 환각 문장은 발화 없음으로 본다', () => {
  assert.ok(isNoiseTranscript('you'));
  assert.ok(isNoiseTranscript('Thank you.'));
  assert.ok(isNoiseTranscript(STT_PROMPT)); // 주 모델이 무음에서 프롬프트를 되뇜(실측)
  assert.equal(isNoiseTranscript('Man on!'), false);
  // 발화가 없을 때 STT가 엉뚱한 문자로 문장을 지어낸다 — 실측(user-clip-124)
  assert.ok(isNoiseTranscript('කපරයු අමුනුන්නා ඉරික්කික්‍ක්'));
  assert.ok(isNoiseTranscript('トムライトって。'));
  assert.ok(isNoiseTranscript('我们的'));
  // 한국식 발음을 주 모델이 한글로 적은 것은 노이즈가 아니다 — krEq로 통과시킨다
  assert.equal(isNoiseTranscript('라인업'), false);
  assert.equal(isNoiseTranscript('맨언!'), false);
  assert.equal(isNoiseTranscript('턴。'), false);   // 전각 구두점이 섞여도 한글은 한글
  // 영문 오인식은 "못 맞춤"이지 노이즈가 아니다
  assert.equal(isNoiseTranscript('dumm Leute.'), false);
  assert.equal(isNoiseTranscript('tone sheet'), false);
  assert.equal(isNoiseTranscript(''), false);       // 빈 값은 judgeTranscript가 따로 거른다
});

test('실측: 무음 파일의 두 받아쓰기 모두 탈락', () => {
  const r = pickBestTranscript('Man on!', [STT_PROMPT, 'Learn English for free www.engvid.com']);
  assert.equal(r.passed, false);
  // 떨어지는 것만으로는 부족하다. 소리를 못 낸 것과 틀리게 말한 것을 갈라야
  // 하는데, engvid 환각이 안 걸려서 받아쓰기가 그대로 남았다 — 선수에게는
  // "틀렸다"로, 기록에는 stt_text 로 남았다(실측 12/07).
  assert.equal(r.transcript, '');
});

test('자막·광고 환각은 발화 없음으로 본다', () => {
  assert.ok(isNoiseTranscript('Learn English for free www.engvid.com'));
  assert.ok(isNoiseTranscript('Subtitles by the Amara.org community'));
  assert.ok(isNoiseTranscript('Subtitled by https://example.org'));
  assert.ok(isNoiseTranscript('Please subscribe to my channel'));
  // 축구 지시에는 주소가 없다 — 정상 발화를 환각으로 잡으면 안 된다
  assert.equal(isNoiseTranscript('Man on!'), false);
  assert.equal(isNoiseTranscript('Get all the way and cut through.'), false);
  assert.equal(isNoiseTranscript('We need to defend better.'), false);
});

test('프롬프트 되뇌기는 프롬프트 상수에서 찾아낸다', () => {
  // 하드코딩한 조각이 아니라 상수에서 낱말을 뽑으므로, 프롬프트를 고쳐도
  // 계속 걸려야 한다. 두 모델의 프롬프트 모두.
  assert.ok(isNoiseTranscript(STT_PROMPT));
  assert.ok(isNoiseTranscript(WHISPER_PROMPT));
  assert.ok(isNoiseTranscript('Short English football training phrase'));
  assert.ok(isNoiseTranscript('the audio is a short spoken english phrase from football training'));
  // 프롬프트와 낱말 몇 개 겹치는 정상 발화는 통과해야 한다
  assert.equal(isNoiseTranscript('Short!'), false);
  assert.equal(isNoiseTranscript('English, please!'), false);
});

test('정답 단어가 들어간 환각도 무음이면 탈락 — "Behind you!" 에 "you"', () => {
  assert.equal(judgeTranscript('Behind you!', 'you').passed, false);
});

// ── 두 모델 중 더 잘 맞는 쪽 ────────────────────────────────────
test('실측: 주 모델이 한글("오버미")이어도 whisper("over me")로 통과', () => {
  const r = pickBestTranscript('Over me!', ['오버미', 'over me']);
  assert.equal(r.passed, true);
  assert.equal(r.transcript, 'over me');
});

test('둘 다 맞으면 주 모델 결과를 유지', () => {
  const r = pickBestTranscript('Man on!', ['Man on!', 'Man on.']);
  assert.equal(r.transcript, 'Man on!');
});

test('후보가 없으면 탈락', () => {
  assert.equal(pickBestTranscript('Man on!', []).passed, false);
});

// ── 붙여 말한 받아쓰기 (체험단 1일차 실측) ────────────────────
test('실측: "Man on!" 을 붙여 말해 "Menon." 으로 적혀도 통과', () => {
  // user-clip-71 에서 6연속 탈락한 원인. 선수는 맞게 말했는데 채점이
  // 내용어 "man" 을 못 찾았다("on" 은 기능어라 관문에서 빠진다).
  assert.ok(judgeTranscript('Man on!', 'Menon.').passed);
  assert.ok(judgeTranscript('Man on!', 'Menon. Menon.').passed);
  assert.ok(judgeTranscript('Man on!', 'Manon, Manon, Manon.').passed);
});

test('붙여쓰기 보정이 틀린 답까지 통과시키지는 않는다', () => {
  assert.equal(judgeTranscript('Man on!', 'Melon.').passed, false, '두 글자 차이는 아직 멀다');
  assert.equal(judgeTranscript('Man on!', 'I don\'t know.').passed, false);
  // 첫 글자가 다르면 통짜로도 안 받는다 — fuzzyEq를 그대로 쓰면
  // "playshort" ↔ "slayshot" 이 두 글자 차이라 통과해버린다(실측 후보).
  assert.equal(judgeTranscript('Play short', 'Slay shot').passed, false);
});

test('붙여 적힌 긴 표현도 같은 말이면 통과', () => {
  assert.ok(judgeTranscript('Play short', 'Playshot').passed);
  assert.ok(judgeTranscript('Over me!', 'Overme').passed);
});

test('한 단어 표현에는 붙여쓰기 보정이 끼어들지 않는다', () => {
  assert.equal(judgeTranscript('Turn!', 'Ten').passed, false);
  assert.ok(judgeTranscript('Turn!', 'Turn').passed);
});

// ── 한글로 적힌 받아쓰기 (체험단 1일차 실측 10건) ─────────────
test('실측: 주 모델이 한글로 적고 whisper까지 빗나간 건들 — 맞게 말했으니 통과', () => {
  // 넷 다 영문 후보가 쓸모없었다(THE BIRD / Through. / Slay shot / I don't know.)
  assert.ok(pickBestTranscript('Double!', ['더블', 'THE BIRD']).passed);
  assert.ok(pickBestTranscript('Drop!', ['드롭', 'Through.']).passed);
  assert.ok(pickBestTranscript('Play short', ['플레이 슈어트', 'Slay shot']).passed);
  assert.ok(pickBestTranscript('Man on!', ['매너는 매너는', "I don't know. I don't know."]).passed);
});

test('실측: 틀리게 말한 한글 받아쓰기는 그대로 탈락', () => {
  // 같은 클립(Double!)에서 나온 대조군 — "두고"는 double 이 아니다
  assert.equal(pickBestTranscript('Double!', ['두고', 'The word.']).passed, false);
  // "메선"은 m-s-n, "man on"은 m-n-n — /s/가 끼어 무슨 말인지 알 수 없다
  assert.equal(pickBestTranscript('Man on!', ['메선...', "I don't know."]).passed, false);
});

test('한글 판정은 자음 부류가 2개 이상일 때만 — 1개는 아무 소리나 맞는다', () => {
  // Over! 는 r 이 사라져 "ㅍ" 하나만 남는다 → 한글만으로는 판정하지 않는다
  assert.equal(judgeTranscript('Over!', '오버').passed, false);
  assert.equal(judgeTranscript('Over!', '바').passed, false);
  assert.equal(judgeTranscript('Go!', '구').passed, false);
  // 두 개 이상이면 본다
  assert.ok(judgeTranscript('Over me!', '오버미').passed);
  assert.ok(judgeTranscript('Turn!', '턴').passed);
});

test('한글은 완전 일치만 — 비슷하다고 통과시키지 않는다', () => {
  // 트랩은 ㅌ(t), 드롭은 ㄷ(d) — 외래어 표기가 평음/격음을 구분해주는 덕에
  // 가른다. 영문 쪽도 drop↔trop 은 탈락시키므로 기준이 같다.
  assert.equal(judgeTranscript('Drop!', '트랩').passed, false);
  assert.equal(judgeTranscript('Man on!', '멜론').passed, false);
  assert.equal(judgeTranscript('Hold!', '콜드').passed, false);
  assert.equal(judgeTranscript('Double!', '터널').passed, false);
});

test('한글과 영문이 동점이면 영문을 보여준다', () => {
  const r = pickBestTranscript('Over me!', ['오버미', 'over me']);
  assert.equal(r.passed, true);
  assert.equal(r.transcript, 'over me');
});

// ── 세 모델 판정(judgeSpeech) — 2026-12-15 대표 녹음 비교의 실제 받아쓰기 ──
const ECHO = STT_PROMPT; // mini가 무음에서 되뇌는 문장

test('무음: full이 축구 단어를 지어내도 발화 없음', () => {
  // 무음·잡음 녹음 3개 × 2회에서 full이 실제로 적은 것들
  for (const full of ['heading', 'get', 'Oops', 'dribble', 'Training', 'shoot']) {
    for (const mini of [ECHO, '']) {
      const r = judgeSpeech('Shoot!', { full, mini, whisper: '' });
      assert.ok(r);
      assert.equal(r.passed, false, full);
      assert.equal(r.transcript, '', full); // heard=false → "소리가 안 들렸어요"
    }
  }
  // 프롬프트 되뇌기에 "context: ###" 껍데기가 붙어 와도 노이즈
  const wrapped = `context: ###\n${STT_PROMPT}\n###`;
  assert.equal(judgeSpeech('Training', { full: 'Training', mini: wrapped, whisper: '' })!.passed, false);
});

test('full이 새로 맞힌 발화는 통과', () => {
  assert.ok(judgeSpeech('Hold!', { full: 'Hold.', mini: 'Point.', whisper: 'Orange' })!.passed);
  assert.ok(judgeSpeech('Right foot!', { full: 'Right foot.', mini: 'Great foot.', whisper: 'Gray foot.' })!.passed);
  assert.ok(judgeSpeech('Time!', { full: 'Time.', mini: 'Fine.', whisper: 'Fine.' })!.passed);
  assert.ok(judgeSpeech('Yes', { full: 'Yes.', mini: '다시.', whisper: 'Nice.' })!.passed);
});

test('mini의 한글 받아쓰기 통과 경로는 그대로 남는다(체험단 실제 기록)', () => {
  assert.ok(judgeSpeech('Double!', { full: 'The bird.', mini: '더블', whisper: 'THE BIRD' })!.passed);
  assert.ok(judgeSpeech('(Line) Up!', { full: 'I know.', mini: '라인업', whisper: 'I know.' })!.passed);
});

test('whisper만 빈 값이어도 mini가 말을 들었으면 발화로 본다', () => {
  assert.ok(judgeSpeech('Man on!', { full: 'Man on.', mini: 'Man on.', whisper: '' })!.passed);
});

test('폰 무음: whisper까지 지어내도 mini가 빈 값이면 발화 없음(12/15 폰 테스트 실측)', () => {
  const r1 = judgeSpeech('Shoot!', { full: 'forward', mini: '', whisper: 'Here we go' })!;
  assert.equal(r1.passed, false);
  assert.equal(r1.transcript, '');
  const ramble = 'Hello. My name is Jacque H. Left foot. I am 7. You can call me Danny O filters.';
  const r2 = judgeSpeech('Shoot!', { full: 'shoot', mini: '', whisper: ramble })!;
  assert.equal(r2.passed, false);
  assert.equal(r2.transcript, '');
  // 정답에 걸리는 단어를 지어내도 마찬가지
  assert.equal(judgeSpeech('Left foot!', { full: 'Left foot.', mini: '', whisper: ramble })!.transcript, '');
});

test('mini가 들었으면 whisper가 "Thank you"(무음 환각 목록)여도 발화로 본다', () => {
  // 체험단 실제 기록: Take him! → mini "Take him." / whisper "Thank you." — 통과였다
  assert.ok(judgeSpeech('Take him!', { full: 'Thank you.', mini: 'Take him.', whisper: 'Thank you.' })!.passed);
});

test('호출 실패: mini·whisper가 둘 다 실패하면 판정 불가(null)', () => {
  assert.equal(judgeSpeech('Shoot!', { full: 'shoot', mini: null, whisper: null }), null);
  // mini가 실패하면 whisper로 무음을 가린다
  assert.equal(judgeSpeech('Shoot!', { full: 'shoot', mini: null, whisper: '' })!.passed, false);
  assert.ok(judgeSpeech('Hold!', { full: 'Hold.', mini: null, whisper: 'Orange' })!.passed);
  assert.ok(judgeSpeech('Hold!', { full: null, mini: 'Hold.', whisper: 'Orange' })!.passed);
});

// ── 조기 판정 — 어떤 순서로 도착해도 끝까지 기다린 결과와 같아야 한다 ──
const EARLY_CASES: [string, SttTriple][] = [
  ['Hold!', { full: 'Hold.', mini: 'Point.', whisper: 'Orange' }],
  ['Double!', { full: 'The bird.', mini: '더블', whisper: 'THE BIRD' }],
  ['Over me!', { full: 'Oh, mommy.', mini: '어머니.', whisper: 'Over me.' }],   // whisper만 합격
  ['Drop!', { full: 'trap', mini: 'Trap.', whisper: 'Scrap.' }],               // 전원 탈락
  ['Shoot!', { full: 'shoot', mini: '', whisper: 'Here we go' }],              // 폰 무음
  ['Pass!', { full: 'pass', mini: '', whisper: 'English English English' }],   // 폰 무음
  ['Shoot!', { full: 'shoot', mini: STT_PROMPT, whisper: '' }],                // 녹음 무음
  ['Take him!', { full: 'Thank you.', mini: 'Take him.', whisper: 'Thank you.' }],
  ['Hold!', { full: 'Hold.', mini: null, whisper: 'Orange' }],                 // mini 실패
  ['Shoot!', { full: 'shoot', mini: null, whisper: '' }],                      // mini 실패 + 무음
  ['Shoot!', { full: 'shoot', mini: null, whisper: null }],                    // 판정 불가
];
const KEYS = ['full', 'mini', 'whisper'] as const;
const PERMS = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];

test('조기 판정은 도착 순서와 무관하게 끝까지 기다린 판정과 같다', () => {
  for (const [target, stt] of EARLY_CASES) {
    const full = judgeSpeech(target, stt);
    for (const perm of PERMS) {
      const partial: SttPartial = { full: undefined, mini: undefined, whisper: undefined };
      let decided: ReturnType<typeof judgeSpeechEarly> = { done: false };
      for (const i of perm) {
        partial[KEYS[i]] = stt[KEYS[i]];
        decided = judgeSpeechEarly(target, partial);
        if (decided.done) break;
      }
      assert.ok(decided.done, `${target} ${perm}`);
      const r = decided.result;
      if (full === null) { assert.equal(r, null); continue; }
      assert.ok(r, `${target} ${perm}`);
      assert.equal(r.passed, full.passed, `${target} ${perm}`);
      assert.equal(r.transcript.trim().length > 0, full.transcript.trim().length > 0, `${target} ${perm}`);
    }
  }
});

test('whisper 대기 상한: 빠른 둘이 다 와서 오답이면 whisper 없이 오답으로 끝낸다', () => {
  const st: SttPartial = { full: 'trap', mini: 'Trap.', whisper: undefined };
  assert.equal(judgeSpeechEarly('Drop!', st).done, false);           // 평소엔 기다린다
  const d = judgeSpeechEarly('Drop!', st, { giveUpWhisper: true });  // 상한이 지나면
  assert.ok(d.done && d.result && !d.result.passed && d.result.transcript.trim());
  // full이 아직이면 포기하지 않는다 — full이 가장 정확한 후보다
  assert.equal(judgeSpeechEarly('Drop!', { full: undefined, mini: 'Trap.', whisper: undefined }, { giveUpWhisper: true }).done, false);
  // mini가 실패해 whisper가 무음 판정 기준이면 포기하지 않는다
  assert.equal(judgeSpeechEarly('Drop!', { full: 'trap', mini: null, whisper: undefined }, { giveUpWhisper: true }).done, false);
});

test('조기 판정: mini가 오기 전엔 full의 합격을 믿지 않는다', () => {
  assert.equal(judgeSpeechEarly('Shoot!', { full: 'shoot', mini: undefined, whisper: undefined }).done, false);
  assert.equal(judgeSpeechEarly('Shoot!', { full: 'shoot', mini: undefined, whisper: 'Here we go' }).done, false);
});

test('조기 판정: mini가 빈 값이면 다른 둘을 기다리지 않고 바로 "안 들림"', () => {
  const d = judgeSpeechEarly('Hold!', { full: undefined, mini: '', whisper: undefined });
  assert.ok(d.done && d.result && d.result.transcript === '' && !d.result.passed);
});

test('조기 판정: mini가 들었고 full이 합격이면 whisper를 기다리지 않는다', () => {
  const d = judgeSpeechEarly('Hold!', { full: 'Hold.', mini: 'Point.', whisper: undefined });
  assert.ok(d.done && d.result?.passed);
  // 아무도 합격이 아니면 whisper를 기다린다
  assert.equal(judgeSpeechEarly('Over me!', { full: 'Oh, mommy.', mini: '어머니.', whisper: undefined }).done, false);
});

test('이어 말한 "테이킴"은 Take him! — 단어 중간 h는 사라져도 된다(12/16 폰)', () => {
  assert.ok(judgeTranscript('Take him!', '테이킴').passed);
  assert.equal(judgeTranscript('Take him!', '테이킹').passed, false); // ㅁ이 ㅇ이면 다른 말
  assert.equal(judgeTranscript('Hold!', '올드').passed, false);      // 첫소리 h는 빠지면 안 된다
});

test('whisper 대기 상한: 빠른 둘이 한글이면 whisper를 끝까지 기다린다', () => {
  const st: SttPartial = { full: '테이킨', mini: '테이킹', whisper: undefined };
  assert.equal(judgeSpeechEarly('Take him!', st, { giveUpWhisper: true }).done, false);
  st.whisper = 'Take him.';
  const d = judgeSpeechEarly('Take him!', st, { giveUpWhisper: true });
  assert.ok(d.done && d.result?.passed);
});

test('"Line up!"은 "Up!"만 외쳐도 통과 — 12/18 체험단·12/15 실측', () => {
  for (const target of ['Line up!', '(Line) Up!']) {
    assert.ok(judgeSpeech(target, { full: 'Up', mini: 'Up! Up!', whisper: 'Old. Old.' })!.passed);
    assert.ok(judgeSpeech(target, { full: 'Line off', mini: '라인업', whisper: 'Line of.' })!.passed);
    assert.ok(judgeSpeech(target, { full: 'Line up.', mini: 'Up', whisper: null })!.ratio === 1);
  }
});

test('"Up"이 아닌 소리는 여전히 탈락하고, 다른 표현에는 번지지 않는다', () => {
  for (const t of ['oh', 'All', 'stop', 'Off.', 'off', 'Shut up', 'Hurry up', '']) {
    assert.equal(judgeTranscript('Line up!', t).passed, false, t);
  }
  assert.equal(judgeSpeech('Line up!', { full: 'Up', mini: '', whisper: 'Up' })!.passed, false); // 무음
  assert.equal(judgeTranscript('Drop a bit!', 'Up').passed, false);
  assert.equal(judgeTranscript('Man on!', 'on').passed, false);
});
