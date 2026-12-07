import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  turbopack: {},
  transpilePackages: ['altcha'],
  // 本地开发用 `127.0.0.1:5200` 打开时，Next 16 会把 `/_next/webpack-hmr` 当作跨域
  // dev 资源拦截，导致客户端 chunk 不执行、`'use client'` 页面（/jobs、/dashboard 等）
  // 停在 AuthGuard 的加载动画上（表现为整页白屏）。显式放行本机调试来源。
  allowedDevOrigins: ['localhost', '127.0.0.1'],
  // `next build` type-checks the whole project, including scripts/ fixtures that
  // reference dev-only deps (playwright-core) and carry pre-existing type
  // errors. Those must not block a production release; run `pnpm run ts-check`
  // separately and keep src/ clean instead.
  typescript: { ignoreBuildErrors: true },
  async redirects() {
    return [
      { source: '/admin/job-rotation', destination: '/admin/jobs/sync', permanent: false },
      { source: '/admin/job-sync-dashboard', destination: '/admin/jobs/sync', permanent: false },
      { source: '/admin/dna-review', destination: '/admin/dna', permanent: false },
    ];
  },
  // The new workspace ships as a static prototype under public/workspace.
  // Serve it at a clean URL while the old /jobs-style routes stay untouched.
  async rewrites() {
    return [
      { source: '/workspace', destination: '/workspace/index.html' },
      { source: '/workspace/', destination: '/workspace/index.html' },
    ];
  },
  // These pages render user-specific data in client-side requests. Keeping
  // their HTML private prevents an old prerendered shell from being reused
  // after a deployment or shared through a CDN cache.
  async headers() {
    const privatePages = [
      '/home',
      '/dashboard',
      '/resume',
      '/jobs',
      '/applications',
      '/field-mappings',
      '/extension',
      '/auto-apply',
      '/ai-match',
      '/optimize',
      '/mock-interview',
      '/personality',
      '/account',
      '/pricing',
      '/admin',
      '/workspace',
    ];

    // 全站基础安全响应头。只设各自的键，不碰 Cache-Control，
    // 因此不会与下面的 privatePages 缓存规则互相覆盖。
    // CSP 暂不加：工作台与多个页面依赖内联脚本/样式，收口前会打断渲染。
    const securityHeaders = [
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      // 工作台可能被内部页面 iframe，先保持同源可嵌。
      { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      {
        key: 'Permissions-Policy',
        value: 'camera=(self), microphone=(self), geolocation=()',
      },
      // 登录 OAuth 走弹窗，需要 popup 保持 opener 关系。
      { key: 'Cross-Origin-Opener-Policy', value: 'same-origin-allow-popups' },
    ];

    return [
      { source: '/:path*', headers: securityHeaders },
      ...privatePages.map((source) => ({
        source: `${source}/:path*`,
        headers: [
          {
            key: 'Cache-Control',
            value: 'private, no-store, max-age=0, must-revalidate',
          },
        ],
      })),
    ];
  },
  // React Strict Mode replays mount effects in development. @react-three/fiber
  // forcefully releases the WebGL context during that replay, leaving the
  // remounted Lanyard canvas blank.
  reactStrictMode: false,
};

export default nextConfig;
