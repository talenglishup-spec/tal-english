import { NextRequest, NextResponse, after } from 'next/server';
import { createClient } from '@/utils/supabaseServer';
import { getSupabaseAdmin } from '@/utils/supabase';
import { pushToStaff } from '@/lib/staffPush';
import { INQUIRY_MAX_PER_DAY, inquiryKindLabel, inquiryPushBody, kstDayStartIso, parseInquiry } from '@/lib/inquiry';

export const dynamic = 'force-dynamic';

async function currentUser() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  return user;
}

/** 내가 보낸 문의 최근 10건 */
export async function GET() {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized session' }, { status: 401 });
  const { data, error } = await getSupabaseAdmin()
    .from('inquiries').select('id, kind, message, status, created_at')
    .eq('player_id', user.id).order('created_at', { ascending: false }).limit(10);
  if (error) {
    console.error('[/api/inquiry] 목록 실패:', error.message);
    return NextResponse.json({ error: '목록을 불러오지 못했어요.' }, { status: 500 });
  }
  return NextResponse.json({ items: data ?? [] });
}

/** 문의 보내기 — 저장이 끝나면 바로 답하고, 폰 알림은 그 뒤에 보낸다 */
export async function POST(req: NextRequest) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: '로그인이 풀렸어요. 다시 로그인해 주세요.' }, { status: 401 });
  const parsed = parseInquiry(await req.json().catch(() => null));
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const { id, kind, message, device, appVersion } = parsed.value;

  try {
    const db = getSupabaseAdmin();

    // 응답만 끊겨 다시 보낸 경우 — 이미 저장됐으면 성공으로 답한다.
    if (id) {
      const { data: dup } = await db.from('inquiries').select('id').eq('id', id).eq('player_id', user.id).maybeSingle();
      if (dup) return NextResponse.json({ success: true });
    }

    const { count, error: cErr } = await db.from('inquiries')
      .select('id', { count: 'exact', head: true })
      .eq('player_id', user.id).gte('created_at', kstDayStartIso());
    if (cErr) throw cErr;
    if ((count ?? 0) >= INQUIRY_MAX_PER_DAY) {
      return NextResponse.json({ error: `하루에 ${INQUIRY_MAX_PER_DAY}건까지 보낼 수 있어요. 내일 다시 보내 주세요.` }, { status: 429 });
    }

    const [{ data: views }, { data: profile }] = await Promise.all([
      db.from('clip_view_log').select('clip_id').eq('player_id', user.id)
        .order('created_at', { ascending: false }).limit(10),
      db.from('profiles').select('display_name').eq('id', user.id).maybeSingle(),
    ]);
    const recentClips = [...new Set((views ?? []).map((v) => v.clip_id))].slice(0, 3);

    const { data: row, error } = await db.from('inquiries').insert({
      ...(id ? { id } : {}),
      player_id: user.id, kind, message, device, app_version: appVersion, recent_clips: recentClips,
    }).select('id').single();
    if (error) throw error;

    after(() => pushToStaff({
      title: `📮 ${profile?.display_name || '선수'} · ${inquiryKindLabel(kind)}`,
      body: inquiryPushBody(message),
      url: '/admin/inquiries',
      tag: `inquiry-${row.id}`, // 문의마다 달라야 앞 알림을 덮지 않는다
    }));
    return NextResponse.json({ success: true });
  } catch (err: any) {
    console.error('[/api/inquiry] 저장 실패:', err?.message);
    return NextResponse.json({ error: '지금은 보내지 못했어요. 잠시 뒤 다시 눌러 주세요.' }, { status: 500 });
  }
}
