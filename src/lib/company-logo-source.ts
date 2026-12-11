import type { SupabaseClient } from '@supabase/supabase-js';
import { extractParentCompanyName } from './company-logo';

/**
 * 批量读取 company_logos 里"我们已经落库"的 logo。
 *
 * 优先级：company_logos（人工/迁移的）> companies（抓取管线写入的），
 * 并在同名未命中时允许按脏尾缀剥离后的母公司名复用已验证的 logo（零额外 DB 查询）。
 * 两者都没有时才由 `resolveDisplayLogoUrls` 回落到第三方 favicon，
 * 所以这里返回不全不是错误，只是卡片会退到 favicon 或首字母。
 *
 * `companies` 是新表（0178）。旧部署里它可能还不存在，查询报错就当空表处理，
 * 绝不因为 logo 读不到而让岗位列表 500。
 */
export async function fetchStoredCompanyLogos(
  client: SupabaseClient,
  names: string[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const unique = [...new Set(names.map((name) => name.trim()).filter(Boolean))];
  if (unique.length === 0) return out;

  const parentByOriginal = new Map<string, string>();
  const queryNames = new Set<string>(unique);
  for (const name of unique) {
    const parent = extractParentCompanyName(name);
    if (parent) {
      parentByOriginal.set(name, parent);
      queryNames.add(parent);
    }
  }
  const allNames = [...queryNames];

  const [curated, scraped] = await Promise.all([
    client.from('company_logos').select('company_name, logo_url').in('company_name', allNames),
    client
      .from('companies')
      .select('name, logo_url')
      .in('name', allNames)
      .eq('logo_status', 'ok')
      .not('logo_url', 'is', null),
  ]);

  const resolved = new Map<string, string>();
  for (const row of (scraped.data ?? []) as Array<{ name: string; logo_url: string | null }>) {
    if (row.name && row.logo_url) resolved.set(row.name, row.logo_url);
  }
  for (const row of (curated.data ?? []) as Array<{ company_name: string; logo_url: string | null }>) {
    if (row.company_name && row.logo_url) resolved.set(row.company_name, row.logo_url);
  }

  for (const name of unique) {
    const exact = resolved.get(name);
    if (exact) {
      out.set(name, exact);
      continue;
    }
    const parent = parentByOriginal.get(name);
    const parentLogo = parent ? resolved.get(parent) : undefined;
    if (parentLogo) {
      out.set(name, parentLogo);
    }
  }
  return out;
}
