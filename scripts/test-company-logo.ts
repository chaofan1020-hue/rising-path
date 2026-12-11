import assert from 'node:assert/strict';
import {
  extractDomainFromWebsiteUrl,
  extractParentCompanyName,
  getCompanyBackupFaviconUrl,
  getCompanyFaviconUrl,
  getCompanyLogoUrl,
  isMonochromeLogoUrl,
  resolveDisplayLogoUrls,
} from '@/lib/company-logo';
import { fetchStoredCompanyLogos } from '@/lib/company-logo-source';

assert.equal(getCompanyFaviconUrl('Amazon'), 'https://favicon.im/amazon.com?larger=true');
assert.equal(getCompanyBackupFaviconUrl('Amazon'), 'https://www.google.com/s2/favicons?domain=amazon.com&sz=128');
assert.equal(getCompanyLogoUrl('Amazon'), 'https://api.iconify.design/simple-icons:amazon.svg');

const amazon = resolveDisplayLogoUrls('Amazon');
assert.equal(amazon.logo_url, 'https://favicon.im/amazon.com?larger=true');
assert.equal(amazon.logo_fallback_url, 'https://www.google.com/s2/favicons?domain=amazon.com&sz=128');

const uploaded = resolveDisplayLogoUrls('Amazon', null, 'https://cdn.example.com/amazon.png');
assert.equal(uploaded.logo_url, 'https://cdn.example.com/amazon.png');
assert.equal(uploaded.logo_fallback_url, 'https://favicon.im/amazon.com?larger=true');

assert.equal(isMonochromeLogoUrl('https://api.iconify.design/simple-icons:amazon.svg'), true);
assert.equal(isMonochromeLogoUrl('https://cdn.jsdelivr.net/npm/simple-icons@latest/icons/amazon.svg'), true);
assert.equal(isMonochromeLogoUrl('https://example.supabase.co/storage/v1/object/public/risingpath-assets/logos/imported/amazon.svg'), true);
assert.equal(isMonochromeLogoUrl('https://cdn.example.com/amazon.png'), false);

const skippedIconify = resolveDisplayLogoUrls('Amazon', null, 'https://api.iconify.design/simple-icons:amazon.svg');
assert.equal(skippedIconify.logo_url, 'https://favicon.im/amazon.com?larger=true');
assert.equal(skippedIconify.logo_fallback_url, 'https://www.google.com/s2/favicons?domain=amazon.com&sz=128');

const evercore = resolveDisplayLogoUrls('Evercore', 'https://evercore.tal.net/vx/mobile-0/appcentre-ext/brand-4/candidate/job/3298/details?ref=rss');
// 人工维护表里的域名仍然可用（这条走 COMPANY_DOMAINS，不是猜出来的）
assert.equal(evercore.logo_url, 'https://favicon.im/evercore.com?larger=true');

// 12-10 生产事故回归：不再用公司名拼 `{slug}.com`，没有验证域名就没有 favicon 兜底
const guessed = resolveDisplayLogoUrls('Smart Working Solutions');
assert.equal(guessed.logo_url, null);
assert.equal(guessed.logo_fallback_url, null);

// 有 companies.domain 这类验证过的域名时，favicon 兜底才启用
const verified = resolveDisplayLogoUrls('Smart Working Solutions', null, null, 'smartworkingsolutions.com');
assert.equal(verified.logo_url, 'https://favicon.im/smartworkingsolutions.com?larger=true');
assert.equal(verified.logo_fallback_url, 'https://www.google.com/s2/favicons?domain=smartworkingsolutions.com&sz=128');

async function testCompanyOptionsRefresh() {
  process.env.SUPABASE_URL = 'https://supabase.test';
  process.env.SUPABASE_ANON_KEY = 'test-anon-key';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';

  const originalFetch = globalThis.fetch;
  const originalLogo = 'https://cdn.example.com/amazon-first.png';
  const replacementLogo = 'https://cdn.example.com/amazon-replacement.png';
  const configuredLogo = 'https://cdn.example.com/amazon-configured.png';
  let uploaded: string | null = originalLogo;
  let configured: string | null = configuredLogo;
  let aggregateReads = 0;
  globalThis.fetch = async (input) => {
    const url = new URL(input instanceof Request ? input.url : input);
    assert.equal(url.origin, 'https://supabase.test');
    switch (url.pathname) {
      case '/rest/v1/rpc/list_active_company_options':
        aggregateReads += 1;
        return Response.json([{ company_name: 'Amazon', job_count: 12, logo_url: originalLogo }]);
      case '/rest/v1/company_logos':
        return Response.json(uploaded ? [{ company_name: 'Amazon', logo_url: uploaded }] : []);
      case '/rest/v1/company_config':
        assert.equal(url.searchParams.get('is_active'), 'eq.true');
        return Response.json(configured ? [{ company_name: 'Amazon', logo_url: configured }] : []);
      default:
        throw new Error(`Unexpected Supabase request: ${url.pathname}`);
    }
  };

  try {
    const { GET } = await import('../src/app/api/jobs/companies/route');
    const read = (etag?: string) => GET(new Request('https://example.com/api/jobs/companies', {
      headers: etag ? { 'If-None-Match': etag } : undefined,
    }));

    const [first, concurrent] = await Promise.all([read(), read()]);
    assert.equal(first.status, 200);
    assert.equal(first.headers.get('cache-control'), 'private, no-cache');
    assert.equal(concurrent.headers.get('etag'), first.headers.get('etag'));
    assert.equal((await first.json()).companies[0].logo_url, originalLogo);
    const firstTag = first.headers.get('etag');
    assert.ok(firstTag);
    const unchanged = await read(firstTag);
    assert.equal(unchanged.status, 304);
    assert.equal(await unchanged.text(), '');

    uploaded = replacementLogo;
    const updated = await read(firstTag);
    assert.equal(updated.status, 200);
    assert.notEqual(updated.headers.get('etag'), firstTag);
    assert.deepEqual(await updated.json(), {
      companies: [{
        company_name: 'Amazon',
        logo_url: replacementLogo,
        fallback_logo_url: 'https://favicon.im/amazon.com?larger=true',
        job_count: 12,
      }],
      total: 1,
    });

    uploaded = null;
    assert.equal((await (await read()).json()).companies[0].logo_url, configuredLogo);
    configured = null;
    assert.equal((await (await read()).json()).companies[0].logo_url, 'https://favicon.im/amazon.com?larger=true');
    assert.equal(aggregateReads, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function testWebsiteAndParentReuse() {
  // website -> domain 提取（剥离 www、屏蔽招聘平台 host）
  assert.equal(extractDomainFromWebsiteUrl('http://www.crai.com/'), 'crai.com');
  assert.equal(extractDomainFromWebsiteUrl('https://sub.example.co.uk/about'), 'example.co.uk');
  assert.equal(extractDomainFromWebsiteUrl('https://boards.greenhouse.io/foo'), null);
  assert.equal(extractDomainFromWebsiteUrl('crai.com'), 'crai.com');

  // 脏尾缀母公司提取
  assert.equal(extractParentCompanyName('CLEAR - Corporate'), 'CLEAR');
  assert.equal(extractParentCompanyName('AB InBev | Growth Group'), 'AB InBev');
  assert.equal(extractParentCompanyName('3 Day Blinds (Sales Support)'), '3 Day Blinds');
  assert.equal(extractParentCompanyName('Bank of America'), null);

  // verifiedWebsite 兜底
  const cra = resolveDisplayLogoUrls('Unknown Cra Co', null, null, null, 'http://www.crai.com/');
  assert.equal(cra.logo_url, 'https://favicon.im/crai.com?larger=true');
  assert.equal(cra.logo_fallback_url, 'https://www.google.com/s2/favicons?domain=crai.com&sz=128');

  // 脏尾缀公司走 curated 母公司域名 & stored logo 复用
  const clearCorp = resolveDisplayLogoUrls('CLEAR - Corporate');
  assert.equal(clearCorp.logo_url, 'https://favicon.im/clearme.com?larger=true');

  const queries: string[][] = [];
  const fakeSupabase = {
    from(table: string) {
      return {
        select() { return this; },
        in(_col: string, vals: string[]) {
          queries.push([table, ...vals]);
          return table === 'companies'
            ? {
                eq() { return this; },
                not() {
                  return Promise.resolve({
                    data: [{ name: 'CLEAR', logo_url: 'https://supabase.liorvix.com/clear.png' }],
                  });
                },
              }
            : Promise.resolve({ data: [] });
        },
      };
    },
  };
  const logosMap = await fetchStoredCompanyLogos(fakeSupabase as never, ['CLEAR - Corporate', 'NoLogo Inc']);
  assert.equal(logosMap.get('CLEAR - Corporate'), 'https://supabase.liorvix.com/clear.png');
  assert.equal(logosMap.has('NoLogo Inc'), false);
  assert.ok(queries.some((q) => q[0] === 'companies' && q.includes('CLEAR') && q.includes('CLEAR - Corporate')));
}

Promise.all([testCompanyOptionsRefresh(), testWebsiteAndParentReuse()]).then(() => {
  console.log('company logo and filter cache tests passed');
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
