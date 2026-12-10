import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { createServerClient } from '@supabase/ssr';

export async function middleware(req: NextRequest) {
  let res = NextResponse.next({
    request: req,
  });

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.SUPABASE_KEY || process.env.SUPABASE_KEY;

  // 1. 환경변수가 미등록된 경우 런타임 에러로 튕기는 현상 완벽 방어
  if (!supabaseUrl || !supabaseKey) {
    console.warn('[Middleware Warn] Supabase environment variables are missing. Bypassing authentication guard.');
    return res;
  }

  try {
    const supabase = createServerClient(
      supabaseUrl,
      supabaseKey,
      {
        cookies: {
          getAll() {
            return req.cookies.getAll();
          },
          setAll(cookiesToSet) {
            cookiesToSet.forEach(({ name, value, options }) =>
              req.cookies.set(name, value)
            );
            res = NextResponse.next({
              request: req,
            });
            cookiesToSet.forEach(({ name, value, options }) =>
              res.cookies.set(name, value, options)
            );
          },
        },
      }
    );

    const { data: { user } } = await supabase.auth.getUser();
    const pathname = req.nextUrl.pathname;

    const isAuthPage = pathname.startsWith('/login');
    const isApiRoute = pathname.startsWith('/api/');
    const isStatic = pathname.match(/\.(png|jpg|jpeg|gif|svg|ico|css|js)$/);
    const isDemo = pathname.startsWith('/shorts-demo') || pathname.startsWith('/learn-modes-demo') || pathname.startsWith('/youtube-test');
    // 개인정보처리방침은 로그인 전에 읽는 문서다. 로그인 뒤에 두면 가입 전
    // 사람에겐 어디에도 안 보이고, 로그인 화면에 링크를 달아도 누르는 순간
    // 다시 로그인 화면으로 돌아온다. 이 페이지가 YouTube 서비스 약관·Google
    // 개인정보처리방침 링크를 담고 있어 정책 III.A.1 도 여기에 걸려 있다.
    const isLegal = pathname.startsWith('/privacy');

    const isPublic = isAuthPage || isApiRoute || isStatic || isDemo || isLegal;

    // 루트 '/' 접속 시 랜딩 페이지를 건너뛰고 로그인 여부에 따라 어플 직행
    if (pathname === '/') {
      const destination = user ? '/home' : '/login';
      const redirectRes = NextResponse.redirect(new URL(destination, req.url));
      res.cookies.getAll().forEach(c => {
        redirectRes.cookies.set(c.name, c.value, c);
      });
      return redirectRes;
    }

    // /register — 구글시트에 player_id/password를 발급하던 구식 가입 경로.
    // 발급된 자격증명으로 로그인할 수단이 /login에 없어(카카오·구글·이메일뿐)
    // 가입은 되는데 로그인은 못 하는 막다른 골목이었다. 마케팅 페이지가
    // 로그인 안 한 유저에겐 어차피 위에서 먼저 튕겨나가 실제로는 안 보였지만,
    // 이 경로만 직접 북마크·검색으로 들어오면 여전히 그 골목에 빠졌다.
    // isAuthPage에서 뺐으니(위) 여기서 무조건 앱 진입점으로 되돌린다.
    if (pathname.startsWith('/register')) {
      const redirectRes = NextResponse.redirect(new URL('/', req.url));
      res.cookies.getAll().forEach(c => {
        redirectRes.cookies.set(c.name, c.value, c);
      });
      return redirectRes;
    }

    if (!user && !isPublic) {
      const redirectRes = NextResponse.redirect(new URL('/login', req.url));
      res.cookies.getAll().forEach(c => {
        redirectRes.cookies.set(c.name, c.value, c);
      });
      return redirectRes;
    }

    if (user && isAuthPage) {
      const redirectRes = NextResponse.redirect(new URL('/home', req.url));
      res.cookies.getAll().forEach(c => {
        redirectRes.cookies.set(c.name, c.value, c);
      });
      return redirectRes;
    }

  } catch (err) {
    console.error('[Middleware Error Catch]:', err);
  }

  res.headers.set('Cache-Control', 'no-store, max-age=0, must-revalidate');
  return res;
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|.*\\.).*)'],
};
