import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * 批量读取 company_logos 里"我们已经落库"的 logo。
 *
 * 优先级：company_logos（人工上传/迁移的）> companies（抓取管线写入的）。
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

  const [curated, scraped] = await Promise.all([
    client.from('company_logos').select('company_name, logo_url').in('company_name', unique),
    client
      .from('companies')
      .select('name, logo_url')
      .in('name', unique)
      .eq('logo_status', 'ok')
      .not('logo_url', 'is', null),
  ]);

  for (const row of (scraped.data ?? []) as Array<{ name: string; logo_url: string | null }>) {
    if (row.name && row.logo_url) out.set(row.name, row.logo_url);
  }
  for (const row of (curated.data ?? []) as Array<{ company_name: string; logo_url: string | null }>) {
    if (row.company_name && row.logo_url) out.set(row.company_name, row.logo_url);
  }
  return out;
}
