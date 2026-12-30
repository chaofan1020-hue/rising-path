/**
 * Unit tests for the Zero-AI Native Active Job Structuring Engine (`native-v2` · Q2-1).
 *
 * Ports every regression case from `scripts/jobs/test_structured_requirements.py`
 * and adds coverage for multilingual headers, dirty Oracle SkillId lines,
 * age-limit guards ("18 years old"), polluted nav rejection, and ingest wiring.
 *
 * Run:
 *   pnpm exec tsx scripts/test-job-native-structurer.ts
 */
import assert from 'node:assert/strict';

import {
  NATIVE_STRUCTURER_VERSION,
  mergeNativeStructuredRequirements,
  stripTrailingHeader,
  structureJobNative,
} from '../src/lib/job-native-structurer';
import { normalizeFeedItem } from '../src/lib/jobs-feed';
import { syncJobRecords, toJobPayload } from '../src/lib/job-sync';

let checks = 0;
function check(name: string, condition: unknown, detail = ''): void {
  checks += 1;
  assert.ok(condition, `${name}${detail ? `: ${detail}` : ''}`);
}

// 1. Header residue stripped cleanly
check(
  'header_residue',
  stripTrailingHeader(
    'Pragmatic self-starter with the ability to manage multiple tasks and meet deadlines Desirable / nice to have',
  ) === 'Pragmatic self-starter with the ability to manage multiple tasks and meet deadlines',
);

// 2. Prose guard: lowercase "requirements" in mid-sentence must stay intact
const prose = 'Receiving deliveries, processing orders and managing returns in line with manufacturer requirements';
check('prose_guard', stripTrailingHeader(prose) === prose);

// 3. ALL-CAPS header creates a benefits section without leaking the header text
const allcaps = structureJobNative({
  description: '',
  requirements:
    '- Excellent UI development skills in JavaScript/TypeScript '
    + '- Strong problem-solving skills and attention to detail '
    + 'WHAT WE CAN OFFER YOU - Competitive compensation - Annual bonus',
});
check('allcaps_benefits_present', Boolean(allcaps?.sections.benefits?.length));
check(
  'allcaps_no_header_leak',
  Object.values(allcaps?.sections ?? {}).every((items) =>
    (items ?? []).every((item) => !item.includes('WHAT WE CAN OFFER YOU')),
  ),
);

// 4. Run-on bullet recovery
const runon = structureJobNative({
  description: '',
  requirements:
    '10+ years product management and/or Product Design 10+ years of '
    + 'experience working collaboratively with engineering, design and user '
    + 'research teams Experience navigating through the full product '
    + 'life-cycle Experience presenting to executive audiences',
});
check('runon_split', (runon?.sections.requirements?.length ?? 0) >= 4, JSON.stringify(runon?.sections));
check('runon_years', runon?.facets.experience_min_years === 10, JSON.stringify(runon?.facets));

// 5. Cross-source deduplication
const dup = structureJobNative({
  description: 'Requirements - Experience with React - Strong SQL skills',
  requirements: 'Experience with React - Strong SQL skills',
});
const dupReqs = dup?.sections.requirements ?? [];
check('cross_source_dedupe', dupReqs.length === new Set(dupReqs).size && dupReqs.length === 2, JSON.stringify(dupReqs));

// 6. Explicit Preferred Qualifications attribution beats requirements field
const attr = structureJobNative({
  description: '',
  requirements:
    'Experience with React - Experience with TypeScript - '
    + 'Preferred qualifications - Experience with GraphQL - Experience with design systems',
});
check('attribution_preferred', attr?.sections.preferred?.some((it) => it.includes('GraphQL')));

// 7. Optional markers promoted from requirements -> preferred without moving hard constraints
const optional = structureJobNative({
  description: '',
  requirements:
    '- 5+ years of Python experience '
    + '- Experience with fintech or payments (nice to have) '
    + '- Kubernetes and Terraform is a plus '
    + '- Lead cross-team design reviews',
});
check('optional_promoted_paren', optional?.sections.preferred?.some((it) => it.includes('fintech')));
check('optional_promoted_plus', optional?.sections.preferred?.some((it) => it.includes('Kubernetes')));
check('optional_hard_stays', optional?.sections.requirements?.some((it) => it.includes('Python')));
check('optional_no_leak', optional?.sections.requirements?.every((it) => !it.includes('fintech')));

// 8. Quality gate v2: company intro prose must NOT masquerade as requirements
const metaIntro =
  'Meta Platforms, Inc. is accepting resumes for multiple Software Engineer (Systems) positions in Bellevue, WA.\n\n'
  + 'Meta Platforms, Inc. (Meta), formerly known as Facebook Inc., builds technologies that help people connect, '
  + 'find communities, and grow businesses. When Facebook launched in 2004, it changed the way people connect. '
  + 'Apps like Messenger, Instagram, and WhatsApp further empowered billions around the world. '
  + 'Now, Meta is moving beyond 2D screens toward immersive experiences like augmented and virtual reality.';
const metaRes = structureJobNative({ company: 'Meta', description: metaIntro });
check('gate_blocks_company_intro_as_requirements', !metaRes?.sections.requirements?.length, JSON.stringify(metaRes));
check('gate_records_drop_reason', Boolean(metaRes?.quality.dropped.includes('requirements')));

// 9. Dirty Oracle SkillId metadata stripped cleanly before structuring
const dirtyJd = [
  'Skill: Python; SkillId: 12345; SectionId: 99',
  'About the Role',
  '- Design distributed payment engines for international markets',
  '- Collaborate across platform and security engineering',
  'Minimum Qualifications',
  '- 4+ years of backend engineering experience in Go or Python',
  '- Bachelor\'s degree in Computer Science or related field',
  '- Must be at least 18 years old and authorized to work in the United States',
  'Preferred Qualifications',
  '- Experience with Kubernetes and Terraform',
  'Benefits',
  '- Comprehensive medical, dental, and vision coverage',
  '- 401(k) matching and annual equity refreshers',
].join('\n');
const cleanRes = structureJobNative({
  title: 'Senior Backend Engineer (Hybrid)',
  company: 'Stripe',
  description: dirtyJd,
});
check('engine_version', cleanRes?.engine === NATIVE_STRUCTURER_VERSION);
check('gate_version', cleanRes?.quality.gate === 'v2');
check('clean_responsibilities', (cleanRes?.sections.responsibilities?.length ?? 0) === 2);
check('clean_requirements', (cleanRes?.sections.requirements?.length ?? 0) >= 2);
check('clean_preferred', (cleanRes?.sections.preferred?.length ?? 0) === 1);
check('clean_benefits', (cleanRes?.sections.benefits?.length ?? 0) === 2);
check(
  'no_skillid_leak',
  Object.values(cleanRes?.sections ?? {}).every((items) => (items ?? []).every((it) => !it.includes('SkillId'))),
);
// Age requirement ("18 years old") must NOT override real 4+ years experience!
check('age_guard_experience', cleanRes?.facets.experience_min_years === 4, JSON.stringify(cleanRes?.facets));
check('facet_degree_bachelor', cleanRes?.facets.education_level === 'bachelor');
check('facet_skills_python_k8s', cleanRes?.facets.skills?.includes('Python') && cleanRes?.facets.skills?.includes('Kubernetes'));
check('facet_workplace_from_title', cleanRes?.facets.workplace_mode === 'Hybrid');

// 10. Multilingual headers (DE / JP / KR)
const germanJd = [
  'Deine Aufgaben:',
  '- Entwicklung skalierbarer Cloud-Services mit TypeScript und AWS',
  '- Enge Zusammenarbeit mit Produkt- und Design-Teams',
  'Dein Profil:',
  '- Mindestens 3 Jahre Erfahrung in der Softwareentwicklung',
  '- Sehr gute Kenntnisse in TypeScript, React und SQL',
  'Was wir bieten:',
  '- Flexible Arbeitszeiten und 30 Tage Urlaub',
].join('\n');
const deRes = structureJobNative({ company: 'Acme GmbH', description: germanJd });
check('german_responsibilities', (deRes?.sections.responsibilities?.length ?? 0) === 2);
check('german_requirements', (deRes?.sections.requirements?.length ?? 0) === 2);
check('german_benefits', (deRes?.sections.benefits?.length ?? 0) === 1);

// 11. Polluted nav shell is rejected cleanly (returns null)
const polluted = structureJobNative({
  description: 'Accounting Manager | DigitalOcean\n- Blog\n- Docs\n- Careers\n- Pricing\n' + 'x'.repeat(250),
});
check('polluted_returns_null', polluted === null);

// 12. Merge helper preserves historical `llm` sub-object while enriching missing skills
const mergedWithLlm = mergeNativeStructuredRequirements(
  { llm: { summary: 'Existing summary' }, sections: { responsibilities: ['Keep me'] }, facets: {} },
  cleanRes!,
);
check('merge_preserves_llm', (mergedWithLlm.llm as Record<string, unknown>).summary === 'Existing summary');
check('merge_fills_missing_skills', Array.isArray((mergedWithLlm.facets as Record<string, unknown>).skills));

// 13. Feed ingest (`normalizeFeedItem`) auto-populates `native-v2` without LLM
const feedRecord = normalizeFeedItem({
  id: 'stripe-99',
  external_job_id: 'greenhouse:stripe:999',
  source_key: 'greenhouse:stripe',
  title: 'Backend Engineer',
  company_name: 'Stripe',
  source_url: 'https://stripe.com/jobs/999',
  location: 'San Francisco, CA, United States',
  country: 'United States',
  description: dirtyJd,
  status: 'open',
});
check('feed_sets_native_v2', feedRecord?.requirements_parser_version === NATIVE_STRUCTURER_VERSION);
check('feed_sets_sections', Boolean((feedRecord?.requirements_structured as { item_count?: number })?.item_count));

// 14. `toJobPayload` preserves existing structure when routine sync description is unchanged AND already on current version
const unchangedPayload = toJobPayload(feedRecord!, {
  id: 1,
  job_url: 'https://stripe.com/jobs/999',
  company: 'Stripe',
  source_system: 'collector_feed',
  external_job_id: 'greenhouse:stripe:999',
  description: feedRecord!.description,
  requirements_parser_version: NATIVE_STRUCTURER_VERSION,
  is_active: true,
  is_closed: false,
});
check('unchanged_sync_omits_structured', !('requirements_structured' in unchangedPayload));

// 15. `toJobPayload` writes `native-v2` on brand-new insert
const insertPayload = toJobPayload(feedRecord!);
check('insert_includes_structured', insertPayload.requirements_parser_version === NATIVE_STRUCTURER_VERSION);

// 16. Stage S12-3: no blob short-circuit (merges title + requirements + fullCleanText, cap=16, suppresses employer self-tag)
const mergedSkillsRes = structureJobNative({
  title: 'Senior Software Engineer .NET',
  company: 'Oracle',
  description:
    'Oracle builds enterprise cloud software.\n\n'
    + 'About the stack: You will work daily with C#, Python, SQL, Docker, Kubernetes, Terraform, AWS, Redis, PostgreSQL, Playwright, Selenium, and Kafka.\n\n'
    + 'Requirements\n'
    + '- Strong Machine Learning fundamentals and clean software design',
});
check(
  's12_3_merges_title_and_full_skills',
  Boolean(
    mergedSkillsRes?.facets.skills?.includes('.NET')
    && mergedSkillsRes?.facets.skills?.includes('Machine Learning')
    && mergedSkillsRes?.facets.skills?.includes('C#')
    && mergedSkillsRes?.facets.skills?.includes('Playwright')
    && !mergedSkillsRes?.facets.skills?.includes('Oracle'),
  ),
  JSON.stringify(mergedSkillsRes?.facets.skills),
);

// 17. List-only re-sync & mixed-shape `syncJobRecords` update batch partitioning:
//     PostgREST batch `.upsert()` pads missing keys with NULL; partitioning by exact
//     key shape prevents wiping `requirements_structured` on unchanged rows.
const listOnlyJob = {
  ...feedRecord!,
  description: null,
  requirements: null,
  nice_to_have: null,
  requirements_structured: undefined,
  requirements_structured_at: undefined,
  requirements_parser_version: undefined,
};
const listOnlyKeepCurrent = toJobPayload(listOnlyJob, {
  id: 2,
  job_url: 'https://stripe.com/jobs/999',
  company: 'Stripe',
  source_system: 'collector_feed',
  external_job_id: 'greenhouse:stripe:999',
  description: feedRecord!.description,
  requirements_parser_version: NATIVE_STRUCTURER_VERSION,
  is_active: true,
  is_closed: false,
});
check('list_only_preserves_current_structured', !('requirements_structured' in listOnlyKeepCurrent));
const listOnlyHealNull = toJobPayload(listOnlyJob, {
  id: 2,
  job_url: 'https://stripe.com/jobs/999',
  company: 'Stripe',
  source_system: 'collector_feed',
  external_job_id: 'greenhouse:stripe:999',
  description: feedRecord!.description,
  requirements_parser_version: null,
  is_active: true,
  is_closed: false,
});
check('list_only_heals_null_structured', listOnlyHealNull.requirements_parser_version === NATIVE_STRUCTURER_VERSION && Boolean(listOnlyHealNull.requirements_structured));

async function testBatchKeyShapePartitioning() {
  const upsertCalls: Array<Array<Record<string, unknown>>> = [];
  const existingRows = [
    {
      id: 101,
      job_url: 'https://stripe.com/jobs/101',
      company: 'Stripe',
      source_system: 'collector_feed',
      external_job_id: 'greenhouse:stripe:101',
      description: feedRecord!.description,
      requirements_parser_version: NATIVE_STRUCTURER_VERSION,
      is_active: true,
      is_closed: false,
    },
    {
      id: 102,
      job_url: 'https://stripe.com/jobs/102',
      company: 'Stripe',
      source_system: 'collector_feed',
      external_job_id: 'greenhouse:stripe:102',
      description: feedRecord!.description,
      requirements_parser_version: 'v6-rules-2026-12-10',
      is_active: true,
      is_closed: false,
    },
  ];
  const fakeClient = {
    from(table: string) {
      if (table === 'job_sync_records') {
        return {
          select: () => ({ in: async () => ({ data: [], error: null }) }),
          upsert: async () => ({ data: null, error: null }),
        };
      }
      return {
        select: () => ({
          in: async (_col: string, vals: string[]) => ({
            data: existingRows.filter((r) => vals.includes(r.external_job_id) || vals.includes(r.job_url)),
            error: null,
          }),
        }),
        upsert: async (rows: Array<Record<string, unknown>>) => {
          upsertCalls.push(rows);
          return { data: rows, error: null };
        },
      };
    },
  };
  const job101 = { ...feedRecord!, external_job_id: 'greenhouse:stripe:101', job_url: 'https://stripe.com/jobs/101', source_url: 'https://stripe.com/jobs/101' };
  const job102 = { ...feedRecord!, external_job_id: 'greenhouse:stripe:102', job_url: 'https://stripe.com/jobs/102', source_url: 'https://stripe.com/jobs/102' };
  await syncJobRecords(fakeClient as never, [job101, job102]);
  check('mixed_batch_split_into_two_upserts', upsertCalls.length === 2, `calls=${upsertCalls.length}`);
  const batch101 = upsertCalls.find((b) => b.some((r) => r.id === 101));
  const batch102 = upsertCalls.find((b) => b.some((r) => r.id === 102));
  check('unchanged_row_batch_omits_structured_key', Boolean(batch101) && batch101!.every((r) => !('requirements_structured' in r)));
  check('upgraded_row_batch_includes_structured_key', Boolean(batch102) && batch102!.every((r) => r.requirements_parser_version === NATIVE_STRUCTURER_VERSION && Boolean(r.requirements_structured)));
}

testBatchKeyShapePartitioning().then(() => {
  console.log(`job-native-structurer: ${checks}/${checks} checks passed`);
});
