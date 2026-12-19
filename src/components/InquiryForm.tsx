'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { INQUIRY_KINDS, INQUIRY_MAX_CHARS, inquiryLength, type InquiryKind, type InquiryStatus } from '@/lib/inquiry';
import styles from './InquiryForm.module.css';

type Sent = { id: string; kind: InquiryKind; message: string; status: InquiryStatus; created_at: string };

const STATUS_LABEL: Record<InquiryStatus, string> = { new: '보냈어요', read: '확인했어요 ✓', done: '해결했어요 ✓' };

// 쓰던 글은 폰에 잠깐 남긴다. 새 버전이 배포되면 앱이 돌아오는 순간 스스로
// 새로고침하는데(ShortsExperience 의 버전 확인), 그때 쓰던 글이 날아가면 안 된다.
const DRAFT_KEY = 'tal_inquiry_draft';
type Draft = { id: string | null; kind: InquiryKind; message: string };
const newId = () => { try { return crypto.randomUUID(); } catch (e) { return null; } };

export default function InquiryForm({ device, getAppVersion }: { device: string; getAppVersion: () => string | null }) {
  const [draft, setDraft] = useState<Draft>(() => ({ id: newId(), kind: 'bug', message: '' }));
  const [sending, setSending] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [sent, setSent] = useState<Sent[]>([]);
  const busy = useRef(false);

  const loadSent = useCallback(async () => {
    try {
      const r = await fetch('/api/inquiry', { cache: 'no-store' });
      if (r.ok) setSent((await r.json()).items ?? []);
    } catch (e) { /* 목록은 없어도 쓰고 보낼 수 있다 */ }
  }, []);

  useEffect(() => {
    try {
      const d = JSON.parse(sessionStorage.getItem(DRAFT_KEY) || 'null');
      if (d?.message && INQUIRY_KINDS.some((k) => k.key === d.kind)) setDraft(d);
    } catch (e) {}
    loadSent();
  }, [loadSent]);

  const edit = (patch: Partial<Draft>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    setNote(null);
    try { sessionStorage.setItem(DRAFT_KEY, JSON.stringify(next)); } catch (e) {}
  };

  const length = inquiryLength(draft.message.trim());
  const tooLong = length > INQUIRY_MAX_CHARS;

  const send = async () => {
    if (busy.current || !length || tooLong) return;
    busy.current = true;
    setSending(true);
    setNote(null);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 12000);
    try {
      const r = await fetch('/api/inquiry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...draft, device, app_version: getAppVersion()?.slice(0, 7) }),
        signal: ctrl.signal,
      });
      const j = await r.json().catch(() => null);
      if (!r.ok) {
        setNote({ ok: false, text: j?.error || '지금은 보내지 못했어요. 잠시 뒤 다시 눌러 주세요.' });
        return;
      }
      try { sessionStorage.removeItem(DRAFT_KEY); } catch (e) {}
      setDraft({ id: newId(), kind: draft.kind, message: '' });
      setNote({ ok: true, text: '잘 전달됐어요. 고마워요!' });
      loadSent();
    } catch (e) {
      setNote({ ok: false, text: '인터넷 연결이 불안정해요. 쓴 글은 그대로 있으니 다시 눌러 주세요.' });
    } finally {
      clearTimeout(timer);
      busy.current = false;
      setSending(false);
    }
  };

  return (
    <div className={styles.box}>
      <div className={styles.kinds} role="group" aria-label="문의 종류">
        {INQUIRY_KINDS.map((k) => (
          <button
            key={k.key}
            type="button"
            aria-pressed={draft.kind === k.key}
            disabled={sending}
            className={`${styles.kind} ${draft.kind === k.key ? styles.kindOn : ''}`}
            onClick={() => edit({ kind: k.key })}
          >
            {k.label}
          </button>
        ))}
      </div>
      <textarea
        className={styles.text}
        rows={4}
        value={draft.message}
        disabled={sending}
        aria-label="문의 내용"
        placeholder={INQUIRY_KINDS.find((k) => k.key === draft.kind)?.placeholder}
        onChange={(e) => edit({ message: e.target.value })}
      />
      <div className={styles.meta}>
        <span>이름, 폰 종류, 방금 본 영상이 함께 전달돼요</span>
        <span className={tooLong ? styles.over : undefined}>{length}/{INQUIRY_MAX_CHARS}</span>
      </div>
      <button type="button" className={styles.send} disabled={sending || !length || tooLong} onClick={send}>
        {sending ? '보내는 중…' : '보내기'}
      </button>
      <div role="status" className={`${styles.note} ${note?.ok ? styles.noteOk : styles.noteBad}`}>{note?.text}</div>

      {sent.length > 0 && (
        <div className={styles.sent}>
          <div className={styles.sentTitle}>내가 보낸 문의</div>
          {sent.map((s) => (
            <div key={s.id} className={styles.sentRow}>
              <span className={styles.sentText}>{s.message}</span>
              <span className={`${styles.status} ${s.status !== 'new' ? styles.statusOn : ''}`}>{STATUS_LABEL[s.status]}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
