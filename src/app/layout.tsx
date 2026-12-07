import type { Metadata } from 'next';
import { Outfit } from 'next/font/google';
import { ThemeProvider } from '@/lib/theme-context';
import { LanguageProvider } from '@/lib/language-context';
import './globals.css';

/**
 * E4d：Google Fonts 的 <link rel="stylesheet"> 是第三方阻塞渲染资源，
 * 国内网络会把 FCP/LCP 拖到 3-5 秒。改成 next/font 在构建期下载、
 * 同源 /_next/static 提供，页面不再等 fonts.googleapis.com。
 * Ma Shan Zheng（手写体）站内没有地方用，顺手从请求里去掉。
 */
const outfit = Outfit({
  subsets: ['latin'],
  weight: ['600', '700', '800'],
  variable: '--font-outfit',
  display: 'swap',
});

export const metadata: Metadata = {
  // OG/canonical 用绝对地址：不设 metadataBase 时 Next 会输出相对路径，
  // 分享卡片和搜索抓取都可能拿不到图。
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL?.trim() || 'https://liorvix.com'),
  title: 'Liorvix',
  description:
    '专为海外留学生打造的一站式求职平台，提供岗位查询、AI选岗、简历优化、自动网申等功能',
  keywords: [
    '留学生求职',
    '海外求职',
    '岗位查询',
    'AI选岗',
    '简历优化',
    'ATS简历',
    '网申',
    '求职平台',
  ],
  authors: [{ name: 'Liorvix Team' }],
  generator: 'Liorvix',
  icons: {
    icon: '/logo.svg',
    apple: '/logo.svg',
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className={`${outfit.variable} antialiased bg-background`}>
        <ThemeProvider>
          <LanguageProvider>
            {children}
          </LanguageProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
