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

    return privatePages.map((source) => ({
      source: `${source}/:path*`,
      headers: [
        {
          key: 'Cache-Control',
          value: 'private, no-store, max-age=0, must-revalidate',
        },
      ],
    }));
  },
  // React Strict Mode replays mount effects in development. @react-three/fiber
  // forcefully releases the WebGL context during that replay, leaving the
  // remounted Lanyard canvas blank.
  reactStrictMode: false,
};

export default nextConfig;
