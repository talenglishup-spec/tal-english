import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

/**
 * 배포 식별자 — 앱이 "지금 돌고 있는 버전"과 비교해 갱신 여부를 판단한다.
 *
 * 체험단 중에는 수정이 잦은데, 이미 앱을 열어 둔 선수에게는 새 배포가
 * 닿지 않는다(브라우저가 받아 둔 코드를 계속 쓴다). 매번 "아래로 당겨
 * 새로고침하라"고 말할 수는 없으므로, 앱이 스스로 확인하고 조용히 다시
 * 읽게 한다.
 *
 * 캐시되면 옛 값을 보고 "같다"고 판단하므로 반드시 no-store 로 내린다.
 */
export async function GET() {
    const v =
        process.env.VERCEL_GIT_COMMIT_SHA ||
        process.env.VERCEL_DEPLOYMENT_ID ||
        'dev';

    return NextResponse.json(
        { v },
        { headers: { 'Cache-Control': 'no-store, must-revalidate' } },
    );
}
