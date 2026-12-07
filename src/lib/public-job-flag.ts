/**
 * 公开岗位详情页开关（决策 D2，12-07 批准）：未登录访客可看 `/jobs/[id]`。
 *
 * 默认关闭。关闭时保持原样：页面套 AuthGuard、接口 401。回滚只要不设这个变量。
 *
 * NEXT_PUBLIC_ 前缀是给浏览器用的——页面在客户端渲染，构建时会被内联；
 * PUBLIC_ 这一份给服务端接口用，两边可以独立打开（例如先放接口再放页面）。
 */
export function isPublicJobDetailEnabled(): boolean {
  const raw = process.env.NEXT_PUBLIC_PUBLIC_JOB_DETAIL ?? process.env.PUBLIC_JOB_DETAIL ?? '0';
  return raw === '1' || raw.toLowerCase() === 'true';
}
