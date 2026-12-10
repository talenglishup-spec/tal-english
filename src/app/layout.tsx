import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import { AuthProvider } from '@/context/AuthContext';
import PWARegistration from '@/components/PWARegistration';
import RotateGuard from '@/components/RotateGuard';

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "TAL — Take A Leap",
  description: "축구 상황에서 실제 쓰는 영어로 해외 진출까지. TAL.",
  manifest: "/manifest.json",
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "TAL",
  },
  icons: {
    apple: "/brand/tal-app-180.png",
    icon: "/brand/tal-app-192.png",
  },
};

export const viewport: Viewport = {
  themeColor: "#2563eb",
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ko">
      <head>
        {/* 쇼츠 첫 영상 로딩 단축 — YouTube 임베드가 쓰는 호스트에 DNS+TLS를
            미리 맺어 둔다. 리소스 힌트일 뿐 플레이어 UI/동작에는 관여하지 않는다. */}
        <link rel="preconnect" href="https://www.youtube.com" />
        <link rel="preconnect" href="https://www.google.com" />
        <link rel="preconnect" href="https://i.ytimg.com" />
        <link rel="preconnect" href="https://googleads.g.doubleclick.net" />
        <link rel="preconnect" href="https://static.doubleclick.net" />
        {/* 첫 화면의 큰 글씨(워드마크·문구)가 전부 Bold라, Bold만 미리 받아
            글자가 시스템 폰트로 한 번 그려졌다 바뀌는 깜빡임을 줄인다.
            Regular은 본문용이라 swap으로 늦게 와도 티가 덜 난다. */}
        <link
          rel="preload"
          href="/fonts/LINESeedKR-Bold.woff2"
          as="font"
          type="font/woff2"
          crossOrigin="anonymous"
        />
      </head>
      <body className={`${geistSans.variable} ${geistMono.variable}`}>
        <AuthProvider>
          <main>
            {children}
          </main>
        </AuthProvider>
        <PWARegistration />
        {/* 폰 가로 차단 — <main> 바깥에 둬야 main 을 숨겨도 이건 보인다. */}
        <RotateGuard />
      </body>
    </html>
  );
}
