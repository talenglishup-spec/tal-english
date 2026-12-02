import { NextRequest, NextResponse } from 'next/server';
export const dynamic = 'force-dynamic';
import webpush from 'web-push';
import { getSupabaseAdmin } from '@/utils/supabase';

/**
 * 웹푸시 학습 리마인더 — 매시간 정각 실행 (Supabase pg_cron → HTTP 호출)
 *
 * 대상: notify_opt_in = true
 *       AND COALESCE(notify_hour, 20) <= 현재 KST 시각
 *       AND 오늘 아직 학습 안 함 (player_status.last_active_date != today)
 *       AND (오늘 아직 알림이 전달되지 않음
 *            OR 전달된 뒤 선수가 알림 시각을 직접 바꿨음 — 바꾼 시각에 다시 보낸다)
 *       AND 오늘 시도 횟수가 MAX_ATTEMPTS_PER_DAY 미만
 *
 * "=" 가 아니라 "<=" 인 이유: 정각 실행을 한 번이라도 놓치면(배포 중이거나
 * 요금제가 하루 1회만 허용하면) 그날 알림이 통째로 사라진다. 지난 시각까지
 * 훑되 "오늘 이미 받았는지"로 중복을 막으면, 매시간 돌 때는 각자 고른 시각에
 * 정확히 가고 하루 1회만 돌 때도 최소 한 번은 간다.
 *
 * 동작: notification_log INSERT(nid 확보) → 유저의 active 구독 전체에 발송
 *       → 성공 시 delivered=true, 410/404 구독은 active=false로 정리
 *
 * 기존 /api/cron/streak-reminder(목업 알림톡)를 대체한다.
 */

/** 하루에 같은 선수에게 발송을 시도할 최대 횟수 (전달 실패 시 재시도 상한) */
const MAX_ATTEMPTS_PER_DAY = 3;
export async function GET(req: NextRequest) {
  try {
    const authHeader = req.headers.get('authorization');
    if (process.env.CRON_SECRET && authHeader !== 'Bearer ' + process.env.CRON_SECRET) {
      return NextResponse.json({ error: 'Unauthorized cron trigger' }, { status: 401 });
    }

    const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
    const privateKey = process.env.VAPID_PRIVATE_KEY;
    if (!publicKey || !privateKey) {
      return NextResponse.json({ error: 'VAPID keys not configured' }, { status: 500 });
    }
    webpush.setVapidDetails(
      process.env.VAPID_SUBJECT || 'mailto:tal.english.up@gmail.com',
      publicKey,
      privateKey
    );

    const supabase = getSupabaseAdmin();

    // KST 현재 시각/날짜
    const nowKST = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Seoul' }));
    const hourKST = nowKST.getHours();
    const yyyy = nowKST.getFullYear();
    const mm = String(nowKST.getMonth() + 1).padStart(2, '0');
    const dd = String(nowKST.getDate()).padStart(2, '0');
    const todayKST = `${yyyy}-${mm}-${dd}`;

    // 1) 이 시각에 알림 받기로 한 opt-in 유저
    const { data: profiles, error: pErr } = await supabase
      .from('profiles')
      .select('id, display_name, notify_hour, notify_hour_updated_at')
      .eq('notify_opt_in', true);
    if (pErr) throw pErr;

    const dueUsers = (profiles || []).filter(
      p => (p.notify_hour ?? 20) <= hourKST
    );
    if (dueUsers.length === 0) {
      return NextResponse.json({ success: true, hourKST, due: 0, sent: 0 });
    }

    // 2) 오늘 이미 학습한 유저 제외 + 스트릭 정보
    const ids = dueUsers.map(u => u.id);
    const { data: statuses } = await supabase
      .from('player_status')
      .select('player_id, last_active_date, streak_days')
      .in('player_id', ids);
    const statusMap = new Map((statuses || []).map(s => [s.player_id, s]));

    // 오늘 이미 알림을 받은 유저 — "<=" 로 훑기 때문에 이게 없으면
    // 매시간 같은 사람에게 다시 간다.
    //
    // delivered=true 인 행만 센다. 로그 행은 발송을 시도하기 전에 넣으므로,
    // 404/410(만료 구독, 따로 정리한다)이 아닌 이유로 발송이 실패하면
    // delivered=false 행만 남는다. 그 행까지 세면 한 번 실패한 선수는 그날
    // 재시도가 통째로 막힌다 — 알림을 못 받는데 받은 것으로 집계된다.
    const { data: logsToday, error: lErr } = await supabase
      .from('notification_log')
      .select('player_id, delivered, sent_at')
      .in('player_id', ids)
      .gte('sent_at', new Date(`${todayKST}T00:00:00+09:00`).toISOString());
    if (lErr) throw lErr; // 조용히 비면 중복 방지가 사라진다 — 차라리 실패시킨다

    // 오늘 마지막으로 전달된 시각. 이 뒤에 선수가 알림 시각을 바꾸면 다시 보낸다
    // (아래 targets 참고).
    const lastDeliveredAt = new Map<string, number>();
    for (const r of logsToday || []) {
      if (!r.delivered) continue;
      const t = new Date(r.sent_at).getTime();
      if (t > (lastDeliveredAt.get(r.player_id) ?? 0)) lastDeliveredAt.set(r.player_id, t);
    }
    // 시도 횟수 — 계속 실패하는 구독이 매시간 로그 행을 쌓지 않도록 상한을 둔다.
    // 발송은 안 되니 스팸은 아니지만, 발송 지표가 실패 행으로 오염된다.
    // 아래 '시각 변경 재발송'의 상한도 이게 겸한다.
    const attemptsToday = new Map<string, number>();
    for (const r of logsToday || []) attemptsToday.set(r.player_id, (attemptsToday.get(r.player_id) || 0) + 1);

    /**
     * 오늘 이미 알림을 받았는데, 그 뒤에 알림 시각을 직접 바꿨는가.
     * 바꿨다면 고른 시각에 다시 보낸다 — 시각을 옮기는 건 "그 시간엔 못 봤다"는
     * 신호이기 때문이다. notify_hour_updated_at 은 선수가 시간을 직접 고를 때만
     * 찍힌다(lib/push setNotifyHour), 화면을 열어두기만 해선 갱신되지 않는다.
     */
    const movedTimeAfterDelivery = (u: { id: string; notify_hour_updated_at?: string | null }) => {
      const last = lastDeliveredAt.get(u.id);
      if (last === undefined) return false;
      const changed = u.notify_hour_updated_at ? new Date(u.notify_hour_updated_at).getTime() : 0;
      return changed > last;
    };

    const targets = dueUsers.filter(u => {
      if (lastDeliveredAt.has(u.id) && !movedTimeAfterDelivery(u)) return false;
      if ((attemptsToday.get(u.id) || 0) >= MAX_ATTEMPTS_PER_DAY) return false;
      const s = statusMap.get(u.id);
      return !s || s.last_active_date !== todayKST;
    });

    // 3) 발송
    let sent = 0, cleaned = 0, skippedNoSub = 0;

    for (const user of targets) {
      const s = statusMap.get(user.id);
      const streak = s?.streak_days || 0;
      const name = user.display_name || '선수';

      const template = streak > 0 ? 'STREAK_KEEP' : 'COMEBACK';
      const title = streak > 0
        ? `🔥 ${streak}일 연속 훈련이 끊기기 전에!`
        : '⚽ 오늘의 훈련이 기다리고 있어요';
      const bodyText = streak > 0
        ? `${name}님, 5분이면 오늘 훈련 완료! 스트릭을 지켜요`
        : `${name}님, 표현 5개만 말하면 오늘 훈련 끝!`;

      // active 구독 조회
      const { data: subs } = await supabase
        .from('push_subscriptions')
        .select('id, endpoint, p256dh, auth')
        .eq('player_id', user.id)
        .eq('active', true);
      if (!subs || subs.length === 0) { skippedNoSub++; continue; }

      // notification_log 먼저 INSERT → nid를 페이로드에 실어 오픈 추적
      const { data: logRow, error: logErr } = await supabase
        .from('notification_log')
        .insert({
          player_id: user.id,
          template_code: template,
          cohort: user.notify_hour_updated_at ? 'custom_time' : 'default_time',
          channel: 'webpush',
          sent_hour_kst: hourKST,
          delivered: false,
        })
        .select('id')
        .single();
      if (logErr || !logRow) { console.error('[push-reminder] log insert 실패:', logErr?.message); continue; }

      const payload = JSON.stringify({ title, body: bodyText, url: '/home', nid: logRow.id });

      let anyDelivered = false;
      for (const sub of subs) {
        try {
          await webpush.sendNotification(
            { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
            payload
          );
          anyDelivered = true;
          await supabase.from('push_subscriptions')
            .update({ last_sent_at: new Date().toISOString() })
            .eq('id', sub.id);
        } catch (err: any) {
          // 만료/폐기된 구독 정리 — 안 하면 발송 지표가 오염된다
          if (err?.statusCode === 404 || err?.statusCode === 410) {
            await supabase.from('push_subscriptions')
              .update({ active: false })
              .eq('id', sub.id);
            cleaned++;
          } else {
            console.error('[push-reminder] send 실패:', err?.statusCode, err?.message);
          }
        }
      }

      if (anyDelivered) {
        await supabase.from('notification_log')
          .update({ delivered: true })
          .eq('id', logRow.id);
        sent++;
      }
    }

    return NextResponse.json({
      success: true, hourKST, todayKST,
      due: dueUsers.length, targeted: targets.length,
      // 오늘 이미 시도했다가 전달이 안 돼 다시 보낸 건 — 0이 아니면 들여다볼 신호
      retried: targets.filter(u => (attemptsToday.get(u.id) || 0) > 0 && !movedTimeAfterDelivery(u)).length,
      // 받은 뒤 알림 시각을 옮겨 다시 보낸 건
      resentAfterHourChange: targets.filter(movedTimeAfterDelivery).length,
      sent, skippedNoSub, cleanedSubscriptions: cleaned,
    });
  } catch (err: any) {
    console.error('[/api/cron/push-reminder] Error:', err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
