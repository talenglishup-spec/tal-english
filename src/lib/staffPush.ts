import webpush from 'web-push';
import { getSupabaseAdmin } from '@/utils/supabase';

/**
 * 운영진(ADMIN_EMAIL·TEACHER_EMAILS) 폰으로 웹푸시. 받는 목록이 requireStaffAuth 와
 * 같아서, 알림을 받은 사람은 눌렀을 때 관리자 화면도 반드시 열린다.
 * 실패해도 던지지 않는다 — 알림은 덤이고 문의 저장이 먼저다.
 * notification_log 에는 남기지 않는다(선수 리마인더의 오픈율 집계용이다).
 */
export async function pushToStaff(msg: { title: string; body: string; url: string; tag: string }): Promise<number> {
  try {
    const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
    const privateKey = process.env.VAPID_PRIVATE_KEY;
    const emails = [process.env.ADMIN_EMAIL, ...(process.env.TEACHER_EMAILS || '').split(',')]
      .map((e) => (e || '').trim()).filter(Boolean);
    if (!publicKey || !privateKey || emails.length === 0) return 0;
    webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:tal.english.up@gmail.com', publicKey, privateKey);

    const supabase = getSupabaseAdmin();
    const { data: staff, error } = await supabase.from('profiles').select('id').in('email', emails);
    if (error) throw error;
    if (!staff?.length) return 0;
    const { data: subs, error: sErr } = await supabase
      .from('push_subscriptions').select('id, endpoint, p256dh, auth')
      .in('player_id', staff.map((s) => s.id)).eq('active', true);
    if (sErr) throw sErr;

    const payload = JSON.stringify(msg);
    const sent = await Promise.all((subs || []).map(async (sub): Promise<number> => {
      try {
        await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload);
        return 1;
      } catch (err: any) {
        if (err?.statusCode === 404 || err?.statusCode === 410) {
          await supabase.from('push_subscriptions').update({ active: false }).eq('id', sub.id);
        } else {
          console.error('[staffPush] send 실패:', err?.statusCode, err?.message);
        }
        return 0;
      }
    }));
    return sent.reduce((a, b) => a + b, 0);
  } catch (err: any) {
    console.error('[staffPush] 실패:', err?.message);
    return 0;
  }
}
