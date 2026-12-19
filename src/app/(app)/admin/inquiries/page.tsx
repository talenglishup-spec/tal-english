'use client';

import { useCallback, useEffect, useState } from 'react';
import { inquiryKindLabel, type InquiryStatus } from '@/lib/inquiry';
import styles from './inquiries.module.css';

type Item = {
  id: string; kind: string; message: string; status: InquiryStatus; player_name: string;
  device: string | null; app_version: string | null; recent_clips: string[]; created_at: string;
};

const TABS = [
  { key: 'open', label: '처리할 문의' },
  { key: 'done', label: '해결됨' },
] as const;

const when = (iso: string) => new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', weekday: 'short', hour: 'numeric', minute: '2-digit',
}).format(new Date(iso));

export default function InquiriesPage() {
  const [items, setItems] = useState<Item[] | null>(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<(typeof TABS)[number]['key']>('open');
  const [saving, setSaving] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch('/api/admin/inquiries', { cache: 'no-store' });
      const j = await r.json().catch(() => null);
      if (!r.ok) {
        setError(r.status === 401 || r.status === 403
          ? '관리자 계정으로 로그인해야 볼 수 있습니다.'
          : '문의를 불러오지 못했습니다. 새로고침을 눌러 주세요.');
        return;
      }
      setError('');
      setItems(j.items);
    } catch (e) { setError('인터넷 연결을 확인해 주세요.'); }
  }, []);

  // 알림을 눌러 앱으로 돌아왔을 때 새 문의가 바로 보이게 다시 읽는다.
  useEffect(() => {
    load();
    const onVisible = () => { if (document.visibilityState === 'visible') load(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [load]);

  const setStatus = async (id: string, status: InquiryStatus) => {
    setSaving(id);
    try {
      const r = await fetch('/api/admin/inquiries', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, status }),
      });
      if (!r.ok) throw new Error();
      setError('');
      setItems((prev) => prev && prev.map((i) => (i.id === id ? { ...i, status } : i)));
    } catch (e) {
      setError('저장하지 못했습니다. 다시 눌러 주세요.');
    } finally { setSaving(null); }
  };

  const all = items ?? [];
  const unread = all.filter((i) => i.status === 'new').length;
  const inTab = (i: Item, key: string) => (key === 'done') === (i.status === 'done');
  // 안 읽은 문의가 위로. 서버가 최신순으로 주고 sort 는 그 순서를 지킨다.
  const shown = all.filter((i) => inTab(i, tab))
    .sort((a, b) => Number(b.status === 'new') - Number(a.status === 'new'));

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <a href="/home" className={styles.back} aria-label="홈으로">‹</a>
        <h1 className={styles.title}>선수 문의</h1>
        {unread > 0 && <span className={styles.unread}>안 읽음 {unread}</span>}
        <button type="button" className={styles.reload} onClick={load}>새로고침</button>
      </header>

      <div className={styles.tabs}>
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            aria-pressed={tab === t.key}
            className={`${styles.tab} ${tab === t.key ? styles.tabOn : ''}`}
            onClick={() => setTab(t.key)}
          >
            {t.label} {all.filter((i) => inTab(i, t.key)).length}
          </button>
        ))}
      </div>

      {error && <p role="alert" className={styles.error}>{error}</p>}
      {!items && !error && <p className={styles.empty}>불러오는 중…</p>}
      {items && shown.length === 0 && (
        <p className={styles.empty}>{tab === 'done' ? '해결한 문의가 아직 없습니다.' : '처리할 문의가 없습니다.'}</p>
      )}

      {shown.map((i) => (
        <article key={i.id} className={`${styles.card} ${i.status === 'new' ? styles.cardNew : ''}`}>
          <div className={styles.head}>
            <b>{i.player_name}</b>
            <span className={styles.kind}>{inquiryKindLabel(i.kind)}</span>
            <time className={styles.time} dateTime={i.created_at}>{when(i.created_at)}</time>
          </div>
          <p className={styles.message}>{i.message}</p>
          <dl className={styles.info}>
            <dt>폰</dt><dd>{i.device || '알 수 없음'}</dd>
            <dt>직전에 본 영상</dt><dd>{i.recent_clips.length ? i.recent_clips.join(' · ') : '없음'}</dd>
            <dt>앱 버전</dt><dd>{i.app_version || '알 수 없음'}</dd>
          </dl>
          <div className={styles.actions}>
            {i.status === 'new' && (
              <button type="button" disabled={saving === i.id} onClick={() => setStatus(i.id, 'read')}>확인함</button>
            )}
            {i.status === 'done' ? (
              <button type="button" disabled={saving === i.id} onClick={() => setStatus(i.id, 'read')}>다시 열기</button>
            ) : (
              <button type="button" className={styles.primary} disabled={saving === i.id} onClick={() => setStatus(i.id, 'done')}>해결됨</button>
            )}
          </div>
        </article>
      ))}
    </main>
  );
}
