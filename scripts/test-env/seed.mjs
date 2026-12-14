#!/usr/bin/env node
/**
 * 本地测试岗位种子。
 *
 * 测试库是「从迁移回放出来的空库」：迁移只建表、写 taxonomy / 国家表，不会带任何岗位。
 * 所以 reset / 首次 up 之后，工作台与 AI 选岗自然是空的——不是前端坏了，是库里没有数据。
 * 这个脚本往测试库写一批可筛选的本地岗位（source_system = 'local_seed'），
 * 让岗位列表、筛选、收藏、AI 选岗有东西可测。
 *
 *   node scripts/test-env/seed.mjs
 *   node scripts/test-env/test-env.mjs seed
 *
 * 边界：
 *   - 只写本机测试库。写之前先校验 liorvix_environment = 'test'，不是测试库直接退出。
 *   - 只删 / 只写 source_system = 'local_seed' 的行，重复执行等于刷新这一批。
 *   - 不碰生产库，也不从生产库拉数据。岗位内容是本地演示数据，链接指向 example.com。
 */
import path from 'node:path';
import process from 'node:process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import dotenv from 'dotenv';
import { stackEnvPath } from './lib/paths.mjs';
import { assertTestDatabase, dbUrl, withDb } from './lib/db.mjs';

const stackEnv = dotenv.parse(readFileSync(stackEnvPath, 'utf8'));

/** 地区 → 国家/大洲，岗位表里三个字段必须一致，否则国家/大洲筛选对不上。 */
const GEO = {
  'New York, NY, United States': ['US', 'north_america'],
  'San Francisco, CA, United States': ['US', 'north_america'],
  'Seattle, WA, United States': ['US', 'north_america'],
  'Austin, TX, United States': ['US', 'north_america'],
  'London, United Kingdom': ['GB', 'europe'],
  'Manchester, United Kingdom': ['GB', 'europe'],
  'Toronto, Canada': ['CA', 'north_america'],
  'Vancouver, Canada': ['CA', 'north_america'],
  'Singapore': ['SG', 'asia'],
  'Hong Kong': ['HK', 'asia'],
  'Sydney, Australia': ['AU', 'oceania'],
  'Melbourne, Australia': ['AU', 'oceania'],
};

/** 公司主表（companies）——卡片上的公司一句话、行业、规模来自这里。 */
const COMPANIES = [
  {
    name: 'Northwind Labs',
    domain: 'northwindlabs.com',
    industry: 'Enterprise software',
    size_band: '201-500',
    hq_country: 'US',
    listed_status: 'private',
    description: 'Northwind Labs builds workflow software for logistics teams, with a platform team of about 300 engineers.',
  },
  {
    name: 'Helios Data',
    domain: 'heliosdata.io',
    industry: 'Data & analytics',
    size_band: '51-200',
    hq_country: 'US',
    listed_status: 'private',
    description: 'Helios Data runs a managed analytics warehouse and a small research team working on query optimisation.',
  },
  {
    name: 'Kestrel Capital',
    domain: 'kestrelcapital.co.uk',
    industry: 'Investment banking',
    size_band: '501-1000',
    hq_country: 'GB',
    listed_status: 'private',
    description: 'Kestrel Capital is a mid-market advisory and capital markets firm headquartered in London.',
  },
  {
    name: 'Blue Harbor Consulting',
    domain: 'blueharbor.com',
    industry: 'Management consulting',
    size_band: '1001-5000',
    hq_country: 'GB',
    listed_status: 'private',
    description: 'Blue Harbor Consulting advises retail and healthcare clients on operations and data strategy.',
  },
  {
    name: 'Meridian AI',
    domain: 'meridian.ai',
    industry: 'Artificial intelligence',
    size_band: '51-200',
    hq_country: 'SG',
    listed_status: 'private',
    description: 'Meridian AI builds document-understanding models for banks and insurers across Southeast Asia.',
  },
  {
    name: 'Lion City Pay',
    domain: 'lioncitypay.sg',
    industry: 'Fintech',
    size_band: '201-500',
    hq_country: 'SG',
    listed_status: 'private',
    description: 'Lion City Pay operates a cross-border payments platform for SMEs in Singapore and Malaysia.',
  },
  {
    name: 'Harborview Capital',
    domain: 'harborview.hk',
    industry: 'Asset management',
    size_band: '51-200',
    hq_country: 'HK',
    listed_status: 'private',
    description: 'Harborview Capital manages systematic equity strategies for institutional clients in Asia.',
  },
  {
    name: 'Maple Systems',
    domain: 'maplesystems.ca',
    industry: 'Cloud infrastructure',
    size_band: '501-1000',
    hq_country: 'CA',
    listed_status: 'public',
    ticker: 'MPLS',
    exchange: 'TSX',
    employees: 640,
    description: 'Maple Systems provides managed Kubernetes and observability tooling to Canadian enterprises.',
  },
  {
    name: 'Southern Cross Cloud',
    domain: 'southerncross.cloud',
    industry: 'Cloud platform',
    size_band: '201-500',
    hq_country: 'AU',
    listed_status: 'private',
    description: 'Southern Cross Cloud runs a regulated cloud platform for Australian government agencies.',
  },
  {
    name: 'Redwood Robotics',
    domain: 'redwoodrobotics.com',
    industry: 'Robotics',
    size_band: '51-200',
    hq_country: 'US',
    listed_status: 'private',
    description: 'Redwood Robotics builds warehouse picking arms and the perception stack that drives them.',
  },
];

/**
 * 岗位种子。字段顺序固定，方便对照：
 * title / company / region / direction / directionCode / kind / workplace /
 * salary / [min,max,currency,period] / sponsorship / minYears / daysAgo / skills
 */
const JOBS = [
  ['Senior Backend Engineer', 'Northwind Labs', 'New York, NY, United States', 'SDE', 'sde', '社招', 'Hybrid', 'USD 150,000 - 185,000', 150000, 185000, 'USD', 'year', 'yes', 4, 1, ['Go', 'PostgreSQL', 'Kubernetes']],
  ['Software Engineer Intern', 'Northwind Labs', 'New York, NY, United States', 'SDE', 'sde', '实习', 'On-site', 'USD 45/hour', 45, 45, 'USD', 'hour', 'no', 0, 5, ['TypeScript', 'Node.js', 'React']],
  ['Staff Software Engineer, Platform', 'Northwind Labs', 'Seattle, WA, United States', 'SDE', 'sde', '社招', 'Remote', 'USD 190,000 - 230,000', 190000, 230000, 'USD', 'year', 'yes', 7, 2, ['Java', 'AWS', 'Terraform']],
  ['Frontend Engineer', 'Helios Data', 'San Francisco, CA, United States', 'SDE', 'sde', '社招', 'Remote', 'USD 130,000 - 160,000', 130000, 160000, 'USD', 'year', 'yes', 3, 0, ['TypeScript', 'React', 'CSS']],
  ['Data Scientist', 'Helios Data', 'San Francisco, CA, United States', 'Data', 'data', '社招', 'Hybrid', 'USD 140,000 - 170,000', 140000, 170000, 'USD', 'year', 'no', 3, 3, ['Python', 'SQL', 'dbt']],
  ['Analytics Engineer', 'Helios Data', 'Austin, TX, United States', 'Data', 'data', '校招', 'On-site', 'USD 105,000 - 120,000', 105000, 120000, 'USD', 'year', 'yes', 0, 6, ['SQL', 'dbt', 'Airflow']],
  ['Machine Learning Engineer', 'Redwood Robotics', 'Seattle, WA, United States', 'ML/AI', 'ml_ai', '社招', 'On-site', 'USD 160,000 - 195,000', 160000, 195000, 'USD', 'year', 'yes', 2, 1, ['PyTorch', 'Python', 'CUDA']],
  ['Perception Research Intern', 'Redwood Robotics', 'Seattle, WA, United States', 'ML/AI', 'ml_ai', '实习', 'On-site', 'USD 50/hour', 50, 50, 'USD', 'hour', 'yes', 0, 4, ['PyTorch', 'C++', 'Computer Vision']],
  ['Product Manager, Platform', 'Northwind Labs', 'New York, NY, United States', 'PM', 'pm', '社招', 'Hybrid', 'USD 150,000 - 180,000', 150000, 180000, 'USD', 'year', 'no', 4, 5, ['Roadmapping', 'SQL', 'B2B SaaS']],
  ['Investment Banking Analyst', 'Kestrel Capital', 'London, United Kingdom', 'IBD/S&T', 'ibd_st', '校招', 'On-site', 'GBP 65,000 - 75,000', 65000, 75000, 'GBP', 'year', 'yes', 0, 2, ['Financial modelling', 'Excel', 'Valuation']],
  ['Risk Analyst', 'Kestrel Capital', 'London, United Kingdom', 'Risk', 'risk', '社招', 'Hybrid', 'GBP 60,000 - 75,000', 60000, 75000, 'GBP', 'year', 'no', 2, 4, ['Python', 'Credit risk', 'SQL']],
  ['Finance Intern', 'Kestrel Capital', 'London, United Kingdom', 'Finance', 'finance', '实习', 'On-site', 'GBP 3,000/month', 3000, 3000, 'GBP', 'month', 'no', 0, 7, ['Excel', 'Accounting', 'PowerPoint']],
  ['Business Analyst', 'Blue Harbor Consulting', 'London, United Kingdom', 'Consulting', 'consulting', '校招', 'Hybrid', 'GBP 48,000 - 55,000', 48000, 55000, 'GBP', 'year', 'yes', 0, 0, ['Excel', 'Stakeholder management', 'SQL']],
  ['Data Engineer', 'Blue Harbor Consulting', 'Manchester, United Kingdom', 'Data', 'data', '社招', 'Remote', 'GBP 70,000 - 85,000', 70000, 85000, 'GBP', 'year', 'yes', 3, 3, ['Python', 'Snowflake', 'Airflow']],
  ['Marketing Associate', 'Blue Harbor Consulting', 'London, United Kingdom', 'MKT', 'mkt', '社招', 'Hybrid', 'GBP 38,000 - 45,000', 38000, 45000, 'GBP', 'year', 'no', 1, 6, ['Content', 'SEO', 'Analytics']],
  ['Machine Learning Engineer', 'Meridian AI', 'Singapore', 'ML/AI', 'ml_ai', '社招', 'Hybrid', 'SGD 9,000 - 12,000/month', 9000, 12000, 'SGD', 'month', 'yes', 2, 1, ['Python', 'Transformers', 'AWS']],
  ['Research Intern, NLP', 'Meridian AI', 'Singapore', 'ML/AI', 'ml_ai', '实习', 'On-site', 'SGD 2,500/month', 2500, 2500, 'SGD', 'month', 'yes', 0, 5, ['Python', 'NLP', 'PyTorch']],
  ['Backend Engineer', 'Lion City Pay', 'Singapore', 'SDE', 'sde', '社招', 'Remote', 'SGD 8,000 - 11,000/month', 8000, 11000, 'SGD', 'month', 'yes', 3, 2, ['Java', 'Kafka', 'PostgreSQL']],
  ['Data Analyst', 'Lion City Pay', 'Singapore', 'Data', 'data', '校招', 'On-site', 'SGD 5,500/month', 5500, 5500, 'SGD', 'month', 'no', 0, 4, ['SQL', 'Tableau', 'Python']],
  ['Quantitative Analyst', 'Harborview Capital', 'Hong Kong', 'Quant', 'quant', '社招', 'On-site', 'HKD 55,000 - 70,000/month', 55000, 70000, 'HKD', 'month', 'yes', 2, 0, ['Python', 'Statistics', 'C++']],
  ['Finance Intern', 'Harborview Capital', 'Hong Kong', 'Finance', 'finance', '实习', 'On-site', 'HKD 12,000/month', 12000, 12000, 'HKD', 'month', 'no', 0, 8, ['Excel', 'Valuation', 'Bloomberg']],
  ['Cloud Engineer', 'Maple Systems', 'Toronto, Canada', 'SDE', 'sde', '社招', 'Remote', 'CAD 120,000 - 145,000', 120000, 145000, 'CAD', 'year', 'yes', 3, 1, ['Kubernetes', 'Go', 'GCP']],
  ['Software Engineer, New Grad', 'Maple Systems', 'Toronto, Canada', 'SDE', 'sde', '校招', 'Hybrid', 'CAD 95,000 - 105,000', 95000, 105000, 'CAD', 'year', 'yes', 0, 2, ['TypeScript', 'Node.js', 'SQL']],
  ['Data Scientist', 'Maple Systems', 'Vancouver, Canada', 'Data', 'data', '社招', 'Hybrid', 'CAD 125,000 - 140,000', 125000, 140000, 'CAD', 'year', 'no', 2, 5, ['Python', 'Pandas', 'MLflow']],
  ['Site Reliability Engineer', 'Southern Cross Cloud', 'Sydney, Australia', 'SDE', 'sde', '社招', 'Hybrid', 'AUD 130,000 - 150,000', 130000, 150000, 'AUD', 'year', 'yes', 4, 3, ['Linux', 'Terraform', 'Prometheus']],
  ['Software Engineer Intern', 'Southern Cross Cloud', 'Melbourne, Australia', 'SDE', 'sde', '实习', 'On-site', 'AUD 40/hour', 40, 40, 'AUD', 'hour', 'no', 0, 6, ['JavaScript', 'Python', 'Git']],
  ['Product Manager', 'Southern Cross Cloud', 'Sydney, Australia', 'PM', 'pm', '社招', 'Hybrid', 'AUD 140,000 - 160,000', 140000, 160000, 'AUD', 'year', 'yes', 3, 4, ['Discovery', 'Analytics', 'Public sector']],
];

const SLUG = (value) => value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');

/** 卡片/详情页要读的正文：一段简介 + 职责与要求，保证不是空壳。 */
function describe(job) {
  const [title, company, region, , , kind, , , , , , , , , , skills] = job;
  const stack = skills.join(', ');
  const kindText = kind === '实习' ? 'internship' : kind === '校招' ? 'new-grad' : 'full-time';
  return [
    `${company} is hiring a ${title} (${kindText}) in ${region}.`,
    `You will work with ${stack} on production systems, partner with product and design, and ship changes behind measurable rollout gates.`,
    'We review every application within two weeks. Visa sponsorship is decided per role and stated on the posting.',
    '',
    'What you will do:',
    `- Own a slice of the ${title.toLowerCase()} surface end to end, from design notes to rollout.`,
    `- Work daily in ${stack}.`,
    '- Write down what you learned so the next person starts faster.',
    '',
    'What we look for:',
    '- Clear written communication in English.',
    '- Evidence of shipping something real, at work, at school, or in open source.',
    '- Curiosity about how the product is used, not only about the code.',
  ].join('\n');
}

function annualRange(salaryMin, salaryMax, period) {
  const factor = period === 'hour' ? 2080 : period === 'month' ? 12 : 1;
  return [Math.round(salaryMin * factor), Math.round(salaryMax * factor)];
}

export async function seedJobs({ log = console.log, ifEmpty = false } = {}) {
  const url = dbUrl(stackEnv, 'postgres');
  await assertTestDatabase(url);

  if (ifEmpty) {
    const existing = await withDb(url, async (client) => {
      const result = await client.query(
        `select count(*)::int as jobs from public.jobs_v3
          where is_active and coalesce(is_closed, false) = false
            and display_status in ('listed', 'enriched')`,
      );
      return result.rows[0].jobs;
    });
    if (existing > 0) {
      log(`[seed] 库里已有 ${existing} 条在架岗位，跳过（要刷新本地种子请显式运行 test-env.mjs seed）。`);
      return [];
    }
  }

  const now = Date.now();
  const day = 24 * 60 * 60 * 1000;

  const inserted = await withDb(url, async (client) => {
    await client.query('begin');
    try {
      // 只清理上一批本地种子；真实同步数据（collector / smoke）不动。
      const removed = await client.query(`delete from public.jobs_v3 where source_system = 'local_seed'`);

      for (const company of COMPANIES) {
        await client.query(
          `insert into public.companies
             (name, domain, website, industry, size_band, hq_country, description,
              listed_status, ticker, exchange, employees, profile_status, logo_status, created_at, updated_at)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'ok','missing',now(),now())
           on conflict (lower(btrim(name))) do update set
             domain = excluded.domain,
             website = excluded.website,
             industry = excluded.industry,
             size_band = excluded.size_band,
             hq_country = excluded.hq_country,
             description = excluded.description,
             listed_status = excluded.listed_status,
             ticker = excluded.ticker,
             exchange = excluded.exchange,
             employees = excluded.employees,
             updated_at = now()`,
          [
            company.name, company.domain ?? null, company.domain ? `https://${company.domain}` : null,
            company.industry, company.size_band, company.hq_country, company.description,
            company.listed_status, company.ticker ?? null, company.exchange ?? null, company.employees ?? null,
          ],
        );
      }

      const ids = [];
      for (const job of JOBS) {
        const [title, company, region, direction, directionCode, kind, workplace,
          salary, salaryMin, salaryMax, currency, period, sponsorship, minYears, daysAgo, skills] = job;
        const [countryCode, continent] = GEO[region] ?? [null, null];
        if (!countryCode) throw new Error(`岗位种子缺少地区映射：${region}`);
        const [annualMin, annualMax] = annualRange(salaryMin, salaryMax, period);
        const postedAt = new Date(now - daysAgo * day).toISOString();
        const validThrough = new Date(now + (30 + daysAgo * 3) * day).toISOString();
        const externalId = `seed-${SLUG(company)}-${SLUG(title)}-${kind}`;

        const result = await client.query(
          `insert into public.jobs_v3 (
             title, company, region, country_code, continent,
             direction, direction_code, direction_origin, direction_confidence,
             audience, job_type, employment_type, workplace_type,
             description, requirements, salary_range, salary_source,
             salary_min, salary_max, salary_currency, salary_period,
             salary_annual_min, salary_annual_max,
             sponsorship, experience_min_years, experience_max_years, experience_text,
             job_url, apply_url, is_active, is_closed, display_status, is_list_only,
             source_system, source_key, external_job_id, source_tier,
             matches_target_region, posted_at, first_seen_at, last_seen_at, last_verified_at,
             valid_through, deadline_source, location_source,
             field_evidence, requirements_structured,
             created_at, updated_at
           ) values (
             $1,$2,$3,$4,$5,
             $6,$7,'rule',0.9,
             '留学生',$8,$9,$10,
             $11,$12,$13,'official_description',
             $14,$15,$16,$17,
             $18,$19,
             $20,$21,$22,$23,
             $24,$25,true,false,'listed',false,
             'local_seed','local_seed',$26,'A',
             true,$27,now(),now(),now(),
             $28,'official_description','official_description',
             '{"source_type":"official_detail_page"}'::jsonb,
             $29::jsonb,
             now(),now()
           ) returning id`,
          [
            title, company, region, countryCode, continent,
            direction, directionCode,
            kind, null, workplace,
            describe(job), `Experience with ${skills.join(', ')}.`,
            salary,
            salaryMin, salaryMax, currency, period,
            annualMin, annualMax,
            sponsorship, minYears, minYears === 0 ? 1 : minYears + 3,
            minYears === 0 ? '0-1 years' : `${minYears}+ years`,
            `https://example.com/careers/${SLUG(company)}/${SLUG(title)}`,
            `https://example.com/apply/${SLUG(company)}/${SLUG(title)}`,
            externalId, postedAt, validThrough,
            JSON.stringify({ facets: { skills } }),
          ],
        );
        ids.push(result.rows[0].id);
      }

      await client.query('commit');
      // 岗位筛选栏的计数来自 job_facet_counts，生产由同步钩子刷新；本地种子写完后
      // 手动刷一次，否则筛选项只有 employment_kind 一维（其余维度读不到计数）。
      await client.query('select public.refresh_job_facets()');
      return { removed: removed.rowCount, ids };
    } catch (error) {
      await client.query('rollback').catch(() => undefined);
      throw error;
    }
  });

  log(`[seed] 岗位 ${inserted.ids.length} 条（清理旧种子 ${inserted.removed} 条），公司 ${COMPANIES.length} 家`);
  log(`[seed] id 区间：${inserted.ids[0]} - ${inserted.ids[inserted.ids.length - 1]}`);
  log('[seed] 试一下：');
  log('  http://127.0.0.1:5300/app           工作台岗位板');
  log('  http://127.0.0.1:5200/api/jobs?limit=5');
  log('  http://127.0.0.1:5200/api/jobs?region=美国&kind=实习');
  return inserted.ids;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  seedJobs({ ifEmpty: process.argv.includes('--if-empty') }).catch((error) => {
    console.error(`\n[seed] 失败：${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  });
}
