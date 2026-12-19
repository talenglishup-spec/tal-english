/** 문의하기 — 폰·서버·관리자 화면이 함께 쓰는 규칙 */

export const INQUIRY_KINDS = [
  { key: 'bug', label: '잘 안 돼요', placeholder: '어떤 점이 안 됐나요? 예: 영상은 나오는데 소리가 안 나요' },
  { key: 'question', label: '궁금해요', placeholder: '무엇이 궁금한가요?' },
  { key: 'idea', label: '이런 게 있으면', placeholder: '어떤 게 있으면 좋겠나요?' },
] as const;
export type InquiryKind = (typeof INQUIRY_KINDS)[number]['key'];
export type InquiryStatus = 'new' | 'read' | 'done';

export const INQUIRY_MAX_CHARS = 500;
export const INQUIRY_MAX_PER_DAY = 10;

export const inquiryKindLabel = (k: string) => INQUIRY_KINDS.find((x) => x.key === k)?.label ?? k;
export const isInquiryStatus = (s: unknown): s is InquiryStatus => s === 'new' || s === 'read' || s === 'done';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (s: unknown): s is string => typeof s === 'string' && UUID.test(s);

export type InquiryInput = { id: string | null; kind: InquiryKind; message: string; device: string | null; appVersion: string | null };

/** 글자 수는 이모지도 1자로 센다 — DB의 char_length 와 같은 기준 */
export const inquiryLength = (s: string) => Array.from(s).length;

export function parseInquiry(body: any): { ok: true; value: InquiryInput } | { ok: false; error: string } {
  const kind = INQUIRY_KINDS.find((k) => k.key === body?.kind)?.key;
  if (!kind) return { ok: false, error: '문의 종류를 골라 주세요.' };
  // Postgres text 는 NUL 문자를 담지 못한다 — 남겨 두면 저장이 통째로 실패한다.
  const message = typeof body?.message === 'string' ? body.message.split('\0').join('').trim() : '';
  if (!message) return { ok: false, error: '내용을 적어 주세요.' };
  if (inquiryLength(message) > INQUIRY_MAX_CHARS) return { ok: false, error: `${INQUIRY_MAX_CHARS}자까지 쓸 수 있어요.` };
  const short = (v: unknown, n: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);
  return {
    ok: true,
    value: { id: isUuid(body?.id) ? body.id : null, kind, message, device: short(body?.device, 80), appVersion: short(body?.app_version, 40) },
  };
}

/** 한국 시각으로 오늘 0시 (ISO, UTC) — 하루 건수 제한의 기준 */
export function kstDayStartIso(now: Date = new Date()): string {
  const day = new Date(now.getTime() + 9 * 3600_000).toISOString().slice(0, 10);
  return new Date(`${day}T00:00:00+09:00`).toISOString();
}

/** 폰 알림 본문 — 한눈에 읽히게 한 줄로 줄인다 */
export function inquiryPushBody(message: string, max = 80): string {
  const chars = Array.from(message.replace(/\s+/g, ' ').trim());
  return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : chars.join('');
}
