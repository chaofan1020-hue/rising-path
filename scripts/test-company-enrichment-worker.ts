/**
 * Unit tests for daily incremental company profile enrichment worker (Q2-3).
 *
 * Run:
 *   pnpm exec tsx scripts/test-company-enrichment-worker.ts
 */
import assert from 'node:assert/strict';
import type { SupabaseClient } from '@supabase/supabase-js';

import {
  companyEnrichmentWorkerEnabled,
  extractRegistrableWebsiteHost,
  runCompanyEnrichmentCycle,
  toCommonsLogoUrl,
} from '../src/lib/company-enrichment-worker';

async function main() {
  assert.equal(companyEnrichmentWorkerEnabled({}), true);
  assert.equal(companyEnrichmentWorkerEnabled({ COMPANY_ENRICH_AUTO_WORKER: 'false' }), false);

  assert.equal(extractRegistrableWebsiteHost('https://www.stripe.com/careers'), 'stripe.com');
  assert.equal(extractRegistrableWebsiteHost('https://boards.greenhouse.io/acme'), null);
  assert.equal(extractRegistrableWebsiteHost('https://acme.myworkdayjobs.com/en-US'), null);
  assert.equal(
    toCommonsLogoUrl('File:AMD Logo.svg'),
    'https://commons.wikimedia.org/wiki/Special:FilePath/AMD%20Logo.svg?width=256',
  );

  const updates: Array<{ id: number; patch: Record<string, unknown> }> = [];
  const fakeClient = {
    from(table: string) {
      if (table === 'company_job_volume') {
        return {
          select: () => ({
            gte: () => ({
              order: () => ({
                limit: async () => ({
                  data: [
                    { name_key: 'acme robotics', name: 'Acme Robotics', active_jobs: 12 },
                    { name_key: 'jobgether', name: 'Jobgether', active_jobs: 50 },
                  ],
                  error: null,
                }),
              }),
            }),
          }),
        };
      }
      if (table === 'companies') {
        return {
          select: () => ({
            in: async () => ({
              data: [
                {
                  id: 101,
                  name: 'Acme Robotics',
                  domain: null,
                  website: 'https://www.acmerobotics.com/',
                  description: null,
                  logo_status: 'missing',
                  logo_url: null,
                  wikidata_qid: 'Q999999',
                },
                {
                  id: 202,
                  name: 'Jobgether',
                  domain: 'jobgether.com',
                  website: null,
                  description: null,
                  logo_status: 'missing',
                  logo_url: null,
                  wikidata_qid: null,
                },
              ],
              error: null,
            }),
          }),
          update: (patch: Record<string, unknown>) => ({
            eq: async (_col: string, id: number) => {
              updates.push({ id, patch });
              return { error: null };
            },
          }),
        };
      }
      if (table === 'jobs_v3') {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                not: () => ({
                  order: () => ({
                    limit: async () => ({
                      data: [
                        {
                          description:
                            'About Acme Robotics\nAcme Robotics builds autonomous warehouse navigation systems and fleet orchestration software for logistics leaders across North America and Europe.',
                          job_url: 'https://acmerobotics.com/jobs/1',
                        },
                      ],
                      error: null,
                    }),
                  }),
                }),
              }),
            }),
          }),
        };
      }
      throw new Error(`Unexpected table ${table}`);
    },
  } as unknown as SupabaseClient;

  const result = await runCompanyEnrichmentCycle(fakeClient, {
    limit: 10,
    apply: true,
    fetchP154: async () => new Map([['Q999999', 'https://commons.wikimedia.org/wiki/Special:FilePath/Acme.svg?width=256']]),
    persistLogo: async (company, urls) => {
      assert.equal(urls[0], 'https://commons.wikimedia.org/wiki/Special:FilePath/Acme.svg?width=256');
      return {
        logoUrl: `https://supabase.liorvix.com/storage/v1/object/public/risingpath-assets/company-logos/acme-robotics-${company.id}.svg`,
        sourceUrl: urls[0],
      };
    },
  });

  assert.equal(result.scanned, 1, 'Jobgether aggregator must be skipped');
  assert.equal(result.biosFilled, 1);
  assert.equal(result.logosFilled, 1);
  assert.equal(result.domainsFilled, 1);
  assert.equal(result.failed, 0);
  assert.equal(updates.length, 1);
  assert.equal(updates[0].id, 101);
  assert.equal(updates[0].patch.domain, 'acmerobotics.com');
  assert.equal(updates[0].patch.logo_status, 'ok');
  assert.ok(['S', 'A', 'B', 'C'].includes(String(updates[0].patch.quality_tier)));
  assert.ok(String(updates[0].patch.logo_url).includes('supabase.liorvix.com/storage/v1/object/public/risingpath-assets/company-logos/'));
  assert.ok(String(updates[0].patch.description).includes('Acme Robotics builds autonomous'));

  console.log('test-company-enrichment-worker: all assertions passed');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
