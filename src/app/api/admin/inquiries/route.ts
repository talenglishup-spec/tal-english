import { NextRequest, NextResponse } from 'next/server';
import { requireStaffAuth } from '@/utils/supabaseServer';
import { getSupabaseAdmin } from '@/utils/supabase';
import { getClipItems } from '@/lib/sheets';
import { aiReelTarget } from '@/lib/aiReels';
import { isInquiryStatus, isUuid } from '@/lib/inquiry';

export const dynamic = 'force-dynamic';

/** 문의 목록 — 최근 200건, 이름과 "직전에 본 영상"의 표현을 붙여서 */
export async function GET() {
  const auth = await requireStaffAuth();
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  try {
    const db = getSupabaseAdmin();
    const { data, error } = await db.from('inquiries').select('*')
      .order('created_at', { ascending: false }).limit(200);
    if (error) throw error;
    const rows = data ?? [];

    const phraseOf = new Map<string, string>();
    const nameOf = new Map<string, string>();
    if (rows.length) {
      // 시트를 못 읽어도 문의는 보여야 한다 — 그때는 clip_id 를 그대로 띄운다.
      const [profiles, clips] = await Promise.all([
        db.from('profiles').select('id, display_name').in('id', [...new Set(rows.map((r) => r.player_id))]),
        getClipItems().catch(() => []),
      ]);
      for (const p of profiles.data ?? []) nameOf.set(p.id, p.display_name);
      for (const c of clips) phraseOf.set(c.clip_id, c.target_phrase || c.title_ko);
    }

    return NextResponse.json({
      items: rows.map(({ player_id, recent_clips, ...r }) => ({
        ...r,
        player_name: nameOf.get(player_id) || '이름 없음',
        recent_clips: (recent_clips ?? []).map((c: string) => {
          const reel = aiReelTarget(c);
          return reel ? `${reel} (릴스)` : phraseOf.get(c) || c;
        }),
      })),
    });
  } catch (err: any) {
    console.error('[/api/admin/inquiries] 목록 실패:', err?.message);
    return NextResponse.json({ error: err?.message || '불러오지 못했습니다.' }, { status: 500 });
  }
}

/** 상태 바꾸기 — 새 문의 / 확인함 / 해결됨 */
export async function PATCH(req: NextRequest) {
  const auth = await requireStaffAuth();
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const body = await req.json().catch(() => null);
  if (!isUuid(body?.id) || !isInquiryStatus(body?.status)) {
    return NextResponse.json({ error: 'id와 status가 필요합니다.' }, { status: 400 });
  }
  const { data, error } = await getSupabaseAdmin().from('inquiries')
    .update({ status: body.status }).eq('id', body.id).select('id');
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data?.length) return NextResponse.json({ error: '문의를 찾을 수 없습니다.' }, { status: 404 });
  return NextResponse.json({ success: true });
}
