/**
 * Comprehensive regression tests for Stage U8-10: Job Education Requirement
 * Extraction, Structuring, Card Normalization, and AI-Match PhD Title Gate.
 *
 * Covers all 8 real-world production failure categories:
 *   1. Multi-degree alternatives ("Bachelor's, Master's, or PhD", "BS/MS",
 *      multi-bullet experience ladders) -> minimum accepted floor (`bachelor`).
 *   2. Required floor + Preferred higher degree ("Bachelor's required; Master's/PhD preferred",
 *      parenthetical "(Master's preferred)", "本科及以上，硕博优先") -> `bachelor` + `education_preferred`.
 *   3. Preferred-only degree ("Master's degree is a plus", preferred section only)
 *      -> `education_level: undefined`, `education_preferred: 'master'`.
 *   4. Non-degree lexical false positives ("Scrum Master", "Master the menu",
 *      "Master Technician", "Security Master", "Integrated Master Schedule",
 *      "master plan", "master of multitasking", "MS Office", "100 ms",
 *      "Multiple Sclerosis (MS)", "BA", "MA", "LLM", "JD").
 *   5. Non-candidate contexts (tuition reimbursement, working alongside PhDs,
 *      teaching undergraduate/Master's courses, school program intro catalog,
 *      undergraduate GPA mention on a PhD job).
 *   6. Multilingual parity (Traditional Chinese `學士`/`碩士`/`大學`, Simplified
 *      `本硕`/`硕博`/`学历不限`, Japanese `博士前期` -> master vs `博士` -> phd & `学歴不問`,
 *      Korean `학사`/`석사`/`학력무관`, German `Studium`/`Promotion`, French `Bac+5`/`École d'ingénieur`).
 *   7. Clean `education_field` trimming (no "a related field and minimum",
 *      no "Nursing OR a Master", no "to the degree in which").
 *   8. AI-Match `isStrictPhdOnlyTitle` ("Senior AI Engineer (Master / PhD)" not blocked).
 *
 * Run:
 *   pnpm exec tsx scripts/test-u8-10-education-extractor.ts
 */
import assert from 'node:assert/strict';

import { extractJobEducation, isPhdOnlyJobTitle } from '../src/lib/job-education-extractor';
import { mergeNativeStructuredRequirements, NATIVE_STRUCTURER_VERSION, structureJobNative } from '../src/lib/job-native-structurer';
import { readEducation } from '../src/lib/job-card-v2';
import { isStrictPhdOnlyTitle } from '../src/lib/ai-match-rule-gaps';
import { toJobPayload } from '../src/lib/job-sync';

let checks = 0;
function check(name: string, condition: unknown, detail = ''): void {
  checks += 1;
  assert.ok(condition, `${name}${detail ? `: ${detail}` : ''}`);
}

// --- 1. Multi-degree alternatives -> lowest accepted degree ---
{
  const a = structureJobNative({
    title: 'Software Engineer',
    description: [
      'Requirements:',
      "- Bachelor's, Master's, or PhD in Electrical Engineering, Computer Science, or related field.",
      '- 3+ years of production C++ or Python experience.',
    ].join('\n'),
  });
  check('alt_bs_ms_phd_is_bachelor', a?.facets.education_level === 'bachelor', JSON.stringify(a?.facets));
  check('alt_bs_ms_phd_field_clean', a?.facets.education_field === 'Electrical Engineering, Computer Science', JSON.stringify(a?.facets));

  const tiktokIntern = structureJobNative({
    title: 'Frontend Engineer Intern (Global CRM) - 2027 Summer',
    description: [
      'Requirements:',
      '- Currently pursuing a BS/MS degree in Computer Science, Computer Engineering or a related discipline.',
      '- Strong Computer Science fundamentals.',
    ].join('\n'),
  });
  check('bs_slash_ms_is_bachelor', tiktokIntern?.facets.education_level === 'bachelor', JSON.stringify(tiktokIntern?.facets));

  const ladder = structureJobNative({
    title: 'Senior Software Engineer, Real-Time Applications',
    description: [
      'Minimum Qualifications:',
      "- 6 years of experience with a Bachelor's degree; or 4 years with a Master's degree; or 2 years with a PhD.",
      '- Strong C++ development experience.',
    ].join('\n'),
  });
  check('exp_ladder_is_bachelor', ladder?.facets.education_level === 'bachelor', JSON.stringify(ladder?.facets));
  check('exp_ladder_no_fake_pref', !ladder?.facets.education_preferred, JSON.stringify(ladder?.facets));

  const multiBulletLadder = extractJobEducation({
    requirementsItems: [
      "Bachelor's degree in Engineering with 5+ years of relevant experience",
      "OR Master's degree and/or PhD in Computer Science or Electrical Engineering with 2-3 years of experience",
    ],
  });
  check('multi_bullet_ladder_bachelor', multiBulletLadder.education_level === 'bachelor', JSON.stringify(multiBulletLadder));

  const msOrPhd = structureJobNative({
    title: 'Senior Machine Learning Engineer',
    description: [
      'Requirements:',
      '- MS or PhD in Computer Science, Statistics, or a related quantitative field.',
      '- 5+ years of ML systems experience.',
    ].join('\n'),
  });
  check('ms_or_phd_is_master', msOrPhd?.facets.education_level === 'master', JSON.stringify(msOrPhd?.facets));

  const rtxUnivOrAdv = structureJobNative({
    title: 'Training Instructor',
    description: [
      'Qualifications You Must Have:',
      "- A University Degree or equivalent experience and minimum of 5 years prior relevant experience, or an Advanced Degree in a related field and minimum 3 years' experience.",
      '- Master Instructor or Master Training Specialist certification.',
    ].join('\n'),
  });
  check('univ_degree_or_advanced_is_bachelor', rtxUnivOrAdv?.facets.education_level === 'bachelor', JSON.stringify(rtxUnivOrAdv?.facets));
  check('rtx_no_garbage_field', !rtxUnivOrAdv?.facets.education_field, JSON.stringify(rtxUnivOrAdv?.facets));
}

// --- 2. Required floor + Preferred higher degree ---
{
  const googlePm = structureJobNative({
    title: 'Senior Product Manager, Google Workspace',
    description: [
      'Minimum qualifications:',
      "- Bachelor's degree or equivalent practical experience.",
      '- 8 years of experience in product management.',
      'Preferred qualifications:',
      "- Master's degree or PhD in a technology or business-related field.",
    ].join('\n'),
  });
  check('req_bs_pref_ms_phd_floor', googlePm?.facets.education_level === 'bachelor', JSON.stringify(googlePm?.facets));
  check('req_bs_pref_ms_phd_pref', googlePm?.facets.education_preferred === 'master', JSON.stringify(googlePm?.facets));

  const inlineSemicolon = structureJobNative({
    title: 'Director, Global Marketing',
    description: [
      'Requirements:',
      "- Bachelor's degree required; advanced degree (MBA, PhD, PharmD, or equivalent) preferred.",
      '- 10+ years of commercial biotech experience.',
    ].join('\n'),
  });
  check('inline_semi_floor_bachelor', inlineSemicolon?.facets.education_level === 'bachelor', JSON.stringify(inlineSemicolon?.facets));
  check('inline_semi_pref_master', inlineSemicolon?.facets.education_preferred === 'master', JSON.stringify(inlineSemicolon?.facets));

  const parenPref = extractJobEducation({
    requirementsItems: ["Bachelor's degree in Computer Science (Master's or PhD preferred)"],
  });
  check('paren_pref_floor_bachelor', parenPref.education_level === 'bachelor', JSON.stringify(parenPref));
  check('paren_pref_master', parenPref.education_preferred === 'master', JSON.stringify(parenPref));

  const hsReqAssocPlus = structureJobNative({
    title: 'Facilities Maintenance Technician',
    description: [
      'Requirements:',
      '- High School Diploma or GED required.',
      '- Associate degree or skilled trades training a plus.',
      '- Minimum 2 years of maintenance experience.',
    ].join('\n'),
  });
  check('hs_req_assoc_plus_floor', hsReqAssocPlus?.facets.education_level === 'high_school', JSON.stringify(hsReqAssocPlus?.facets));
  check('hs_req_assoc_plus_pref', hsReqAssocPlus?.facets.education_preferred === 'associate', JSON.stringify(hsReqAssocPlus?.facets));
}

// --- 3. Preferred-only degree (no required degree floor) ---
{
  const prefOnlySection = structureJobNative({
    title: 'Senior Software Engineer - Data & Agentic AI',
    description: [
      'Requirements:',
      '- 5+ years building distributed data systems in Python and Go.',
      '- Deep familiarity with Kafka and Kubernetes.',
      'Preferred Qualifications:',
      "- A master's degree in Computer Science or a related discipline is a plus.",
    ].join('\n'),
  });
  check('pref_only_no_hard_floor', !prefOnlySection?.facets.education_level, JSON.stringify(prefOnlySection?.facets));
  check('pref_only_sets_preferred', prefOnlySection?.facets.education_preferred === 'master', JSON.stringify(prefOnlySection?.facets));
  check('pref_only_field', prefOnlySection?.facets.education_field === 'Computer Science', JSON.stringify(prefOnlySection?.facets));

  const amdInlinePref = extractJobEducation({
    requirementsItems: [
      "Bachelor's, Master's, or PhD degree in Computer Science, Computer Engineering, or an equivalent field preferred.",
    ],
  });
  check('inline_preferred_no_hard_floor', !amdInlinePref.education_level, JSON.stringify(amdInlinePref));
  check('inline_preferred_min_bachelor', amdInlinePref.education_preferred === 'bachelor', JSON.stringify(amdInlinePref));
}

// --- 4. Non-degree lexical false positives (MUST ALL BE UNDEFINED) ---
{
  const falsePositiveBullets = [
    'You are a master of multitasking, excelling at organizing competing priorities.',
    'Master the menu: learn the details of all menu items, promotions, and specials.',
    'Autonomy, mastery, and learning define how we work; master new skills every quarter.',
    'Experience as a Master Technician, Master Electrician, or Master Mechanic.',
    'Experience using a Security Master or Master Data Management (MDM) platform.',
    'Design and execute a 3-year automation master plan and Integrated Master Schedules (IMS).',
    'Project Management or Scrum master experience, or Six Sigma Master Black Belt.',
    'Proficiency in G-Suite and MS Office programs (MS Word, MS Excel, MS Project) with <15 ms latency.',
    'Partner with BA and QA teams across MA, BS 7671 compliance, and Multiple Sclerosis (MS) clinics.',
    'Hands-on experience fine-tuning LLM agents and reviewing JD requirements.',
  ];
  for (let i = 0; i < falsePositiveBullets.length; i += 1) {
    const res = extractJobEducation({
      requirementsItems: [falsePositiveBullets[i]],
      fullCleanText: falsePositiveBullets[i],
    });
    check(
      `fp_zero_match_${i}`,
      !res.education_level && !res.education_preferred,
      `${falsePositiveBullets[i]} -> ${JSON.stringify(res)}`,
    );
  }
}

// --- 5. Non-candidate contexts (tuition, mentoring PhDs, school catalog, undergrad GPA on PhD role) ---
{
  const nonCandidate = structureJobNative({
    title: 'Platform Engineer',
    company: 'Audencia',
    description: [
      'Audencia is a business school offering Grande Ecole Program, Bachelors, BBAs, MScs, MBA, Doctorate in Business Administration and Executive Education.',
      'What You Will Do:',
      '- Collaborate closely with PhD researchers and postdoctoral fellows to productionize models.',
      '- Mentor undergraduate students during summer hackathons.',
      'Benefits:',
      "- Tuition reimbursement towards a Bachelor's or Master's degree.",
      'Requirements:',
      '- 4+ years of production TypeScript and Kubernetes engineering.',
    ].join('\n'),
  });
  check('non_candidate_zero_degree', !nonCandidate?.facets.education_level && !nonCandidate?.facets.education_preferred, JSON.stringify(nonCandidate?.facets));

  const phdWithUndergradGpa = extractJobEducation({
    title: 'Quantitative Researcher (PhD)',
    requirementsItems: [
      'PhD in Mathematics, Physics, Statistics, or Computer Science required.',
      'Strong academic record including undergraduate GPA >= 3.7.',
    ],
  });
  check('phd_not_downgraded_by_undergrad_gpa', phdWithUndergradGpa.education_level === 'phd', JSON.stringify(phdWithUndergradGpa));
}

// --- 6. Multilingual parity (ZH-TW, ZH-CN, JA, KO, DE, FR) ---
{
  // Traditional Chinese (HK / TW): previously missed 學士/碩士 and fell straight into 博士!
  const twAllThree = extractJobEducation({
    requirementsItems: ['具備電機、資訊工程或相關科系之學士、碩士或博士學位'],
  });
  check('zh_tw_bs_ms_phd_is_bachelor', twAllThree.education_level === 'bachelor', JSON.stringify(twAllThree));

  const twUnivOrMs = extractJobEducation({
    fullCleanText: '資格經歷\n大學／碩士以上學歷，藥學或醫藥科學相關科系',
  });
  check('zh_tw_univ_or_ms_is_bachelor', twUnivOrMs.education_level === 'bachelor', JSON.stringify(twUnivOrMs));

  // Simplified Chinese shorthand: 本硕 / 硕博 / 本科即可硕博优先 / 学历不限
  const zhBenShuo = extractJobEducation({
    requirementsItems: ['计算机或相关专业本硕及以上学历，硕士博士更好'],
  });
  check('zh_cn_benshuo_floor_bachelor', zhBenShuo.education_level === 'bachelor', JSON.stringify(zhBenShuo));

  const zhShuoBo = extractJobEducation({
    requirementsItems: ['机器学习相关方向硕博学历'],
  });
  check('zh_cn_shuobo_is_master', zhShuoBo.education_level === 'master', JSON.stringify(zhShuoBo));

  const zhNoLimit = extractJobEducation({
    requirementsItems: ['学历不限，本科优先，看重实际工程能力'],
  });
  check('zh_no_limit_no_floor', !zhNoLimit.education_level && zhNoLimit.education_preferred === 'bachelor', JSON.stringify(zhNoLimit));

  // Japanese: 博士前期課程 is Master's, NOT PhD!
  const jaMaster = extractJobEducation({
    requirementsItems: ['情報科学または関連分野の修士号（博士前期課程修了）以上'],
  });
  check('ja_hakushi_zenki_is_master', jaMaster.education_level === 'master', JSON.stringify(jaMaster));

  const jaPhd = extractJobEducation({
    requirementsItems: ['物理学または計算機科学の博士号（博士後期課程修了）'],
  });
  check('ja_hakushi_kouki_is_phd', jaPhd.education_level === 'phd', JSON.stringify(jaPhd));

  const jaNoLimit = extractJobEducation({
    requirementsItems: ['学歴不問・実務経験3年以上'],
  });
  check('ja_gakureki_fumon', !jaNoLimit.education_level, JSON.stringify(jaNoLimit));

  // Korean
  const koBachelor = extractJobEducation({
    requirementsItems: ['컴퓨터공학 등 관련 전공 학사 이상 (석·박사 우대)'],
  });
  check('ko_bachelor_with_ms_phd_pref', koBachelor.education_level === 'bachelor' && koBachelor.education_preferred === 'master', JSON.stringify(koBachelor));

  // German & French
  const deStudium = extractJobEducation({
    requirementsItems: ['Abgeschlossenes Studium der Informatik oder Wirtschaftsinformatik'],
  });
  check('de_studium_is_bachelor', deStudium.education_level === 'bachelor', JSON.stringify(deStudium));

  const frBac5 = extractJobEducation({
    requirementsItems: ["Diplômé(e) d'une École d'ingénieurs ou Master 2 (Bac+5) en informatique"],
  });
  check('fr_bac5_is_master', frBac5.education_level === 'master', JSON.stringify(frBac5));
}

// --- 7. Clean `education_field` & `mergeNativeStructuredRequirements` override ---
{
  const noisyFields: Array<[string, string | undefined]> = [
    ["Bachelor's degree in Nursing OR a Master's degree in Healthcare", 'Nursing'],
    ["Bachelor's degree in engineering and/or minimum Eight (8) years experience", 'Engineering'],
    ["Bachelor's degree in safety or chemical, master's preferred", 'Safety or chemical'],
    ["Bachelor's or Master's degree in engineering or a related technical field, with 5-8+ years", 'Engineering'],
    ["Bachelor's degree in a related field and minimum 3 years experience", undefined],
    [' Operate independently to the degree in which you own regional outcomes with Bachelor degree', undefined],
  ];
  for (const [clause, expected] of noisyFields) {
    const res = extractJobEducation({ requirementsItems: [clause] });
    check(`clean_field_${clause.slice(0, 28)}`, res.education_field === expected, `got ${JSON.stringify(res.education_field)}, expected ${JSON.stringify(expected)}`);
  }

  // Merge helper MUST overwrite stale legacy `phd` on historical `llm` rows
  const fresh = structureJobNative({
    title: 'Backend Engineer',
    description: "Requirements:\n- Bachelor's or Master's degree in Computer Science\n- 3+ years Go experience",
  })!;
  const merged = mergeNativeStructuredRequirements(
    {
      llm: { summary: 'Backend role' },
      sections: { requirements: ['Keep'] },
      facets: { education_level: 'phd', education_field: 'a related field and minimum', skills: ['Go'] },
    },
    fresh,
  );
  const mergedFacets = merged.facets as Record<string, unknown>;
  check('merge_overwrites_stale_phd', mergedFacets.education_level === 'bachelor', JSON.stringify(mergedFacets));
  check('merge_overwrites_stale_field', mergedFacets.education_field === 'Computer Science', JSON.stringify(mergedFacets));

  // job-card-v2 `readEducation` safety
  check('card_v2_reads_preferred', readEducation({ facets: { education_level: 'bachelor', education_preferred: 'master', education_field: 'CS' } }).preferred === 'master');
  check('card_v2_rejects_bare_ba_or_degree', readEducation({ facets: { education_level: 'BA team' } }).level === null);

  // Dry-run rescues: "What You'll Need" after "What You'll Do", "Minimum Education... (Required):", and 7-major comma list
  const synopsysWhatYouNeed = extractJobEducation({
    fullCleanText: [
      "What You'll Do",
      '- Drive PrimeTime adoption with ASIC customers',
      "What You'll Need",
      "* Bachelor's degree in Electrical Engineering or equivalent, with 5+ years of hands-on experience in ASIC/SoC design",
    ].join('\n'),
  });
  check('prose_what_you_need_rescued', synopsysWhatYouNeed.education_level === 'bachelor' && synopsysWhatYouNeed.education_field === 'Electrical Engineering', JSON.stringify(synopsysWhatYouNeed));

  const careDxHeader = extractJobEducation({
    fullCleanText: [
      'Responsibilities:',
      '- Achieve and exceed sales targets',
      'Minimum Education, Experience, & Specialized Knowledge (Required):',
      '- Bachelor degree required preferably in a science or related degree.',
    ].join('\n'),
  });
  check('prose_min_edu_header_rescued', careDxHeader.education_level === 'bachelor' && careDxHeader.education_field === 'Science', JSON.stringify(careDxHeader));

  const sevenMajors = extractJobEducation({
    requirementsItems: [
      "Currently pursuing a bachelor's degree in Business Administration , Economics, Industrial Engineering, Mechanical Engineering, Electrical & Electronic Engineering, Computer Science, Data Science, or another relevant engineering or business discipline.",
    ],
  });
  check('seven_majors_keeps_clean_leading_majors', sevenMajors.education_level === 'bachelor' && sevenMajors.education_field === 'Business Administration, Economics', JSON.stringify(sevenMajors));
}

// --- 8. AI-Match PhD-only title gate ---
{
  check('phd_only_true_for_phd_grad', isStrictPhdOnlyTitle('Quantitative Research - Economics PhD Graduate') && isPhdOnlyJobTitle('Quantitative Research - Economics PhD Graduate'));
  check('phd_only_true_for_postdoc', isStrictPhdOnlyTitle('Postdoctoral Researcher, Machine Learning'));
  check('phd_only_false_for_master_slash_phd', !isStrictPhdOnlyTitle('Senior Artificial Intelligence (AI) Engineer (Master / PhD)'));
  check('phd_only_false_for_bs_ms_phd', !isStrictPhdOnlyTitle('Research Intern (BS/MS/PhD)'));
  check('phd_only_false_for_zh_shuobo', !isStrictPhdOnlyTitle('大模型算法工程师（硕博）'));
  check('phd_only_false_for_ja_zenki', !isStrictPhdOnlyTitle('研究開発職（博士前期・後期）'));
}

// --- 9. Stage S11-3: High school / GED / HS diploma / Secondary / Associate blind spots & sync auto-upgrade ---
{
  const santanderDataQuality = extractJobEducation({
    title: 'Staff, Data Quality',
    requirementsItems: [
      "High school diploma or associate degree required; bachelor's degree -preferred",
      '0+ years of experience in data entry, quality assurance, operations, or administrative support',
    ],
  });
  check(
    's11_3_santander_hs_required_bachelor_preferred',
    santanderDataQuality.education_level === 'high_school' && santanderDataQuality.education_preferred === 'bachelor',
    JSON.stringify(santanderDataQuality),
  );

  const santanderBanker = extractJobEducation({
    requirementsItems: [
      'Diploma or General Education Degree (GED) required',
      "Advanced degrees (Associates and/or Bachelor's)",
    ],
  });
  check('s11_3_santander_general_ed_ged', santanderBanker.education_level === 'high_school', JSON.stringify(santanderBanker));

  const eurofinsLab = extractJobEducation({
    requirementsItems: [
      'HS Diploma required',
      'BA degree recommended but not required',
      'AS or BS Degree in Microbiology, Food Sciences, Chemistry, Biology, Biochemistry or a related field.',
    ],
  });
  check('s11_3_eurofins_hs_diploma_required', eurofinsLab.education_level === 'high_school', JSON.stringify(eurofinsLab));

  const geVernova = extractJobEducation({
    requirementsItems: [
      "Bachelor's degree in engineering, Construction Management, Supply Chain, Business, or related field (or HS / GED with equivalent experience).",
    ],
  });
  check('s11_3_ge_vernova_hs_slash_ged', geVernova.education_level === 'high_school', JSON.stringify(geVernova));

  const trace3 = extractJobEducation({
    requirementsItems: [
      '4 years with a BS degree or 6 years with AS degree or 8 years with HS or GED of general work experience',
    ],
  });
  check('s11_3_trace3_hs_or_ged', trace3.education_level === 'high_school', JSON.stringify(trace3));

  const amgen = extractJobEducation({
    requirementsItems: [
      'High school/GED + 4 years Manufacturing work experience',
      "Associate's + 2 years Manufacturing work experience",
      "Bachelor's + 6 months Manufacturing work experience",
    ],
  });
  check('s11_3_amgen_hs_no_space_slash_ged', amgen.education_level === 'high_school', JSON.stringify(amgen));

  const amgenAssocOnly = extractJobEducation({
    requirementsItems: [
      "Associate's + 2 years Manufacturing work experience",
      "Bachelor's + 6 months Manufacturing work experience",
    ],
  });
  check('s11_3_amgen_associate_plus_years', amgenAssocOnly.education_level === 'associate', JSON.stringify(amgenAssocOnly));

  const eyIntern = extractJobEducation({
    requirementsItems: ['High school / College / University degree'],
  });
  check('s11_3_ey_hs_slash_college', eyIntern.education_level === 'high_school', JSON.stringify(eyIntern));

  const abbott = extractJobEducation({
    requirementsItems: [
      "Bachelor's degree in Life Sciences, Engineering, Marketing, Business, Finance, or related field of study; or High School",
    ],
  });
  check('s11_3_abbott_or_high_school', abbott.education_level === 'high_school', JSON.stringify(abbott));

  const caciTrainee = extractJobEducation({
    title: 'AI Prompt Engineering Trainee (High School)',
    requirementsItems: ['Currently enrolled in high school (senior year) and on track to graduate by June 2027'],
  });
  check('s11_3_caci_enrolled_in_high_school', caciTrainee.education_level === 'high_school', JSON.stringify(caciTrainee));

  const abbSecondary = extractJobEducation({
    requirementsItems: ['Secondary school or university degree in a technical field.'],
  });
  check('s11_3_abb_secondary_or_university', abbSecondary.education_level === 'high_school', JSON.stringify(abbSecondary));

  const eurofinsAsOrBs = extractJobEducation({
    requirementsItems: ['AS or BS Degree in Microbiology, Chemistry, or a related field.'],
  });
  check('s11_3_as_or_bs_degree_is_associate', eurofinsAsOrBs.education_level === 'associate', JSON.stringify(eurofinsAsOrBs));

  // Negative guards: must NOT false-positive as high_school / associate
  const kbrGedAgency = extractJobEducation({
    requirementsItems: [
      'Support for the Intelligence Community Customer Ground Enterprise Directorate (GED).',
      'GED plays a critical role in enabling intelligence-gathering missions.',
      "Bachelor's degree in Systems Engineering or Computer Science",
    ],
  });
  check('s11_3_kbr_ged_acronym_not_high_school', kbrGedAgency.education_level === 'bachelor', JSON.stringify(kbrGedAgency));

  const teacherInHighSchool = extractJobEducation({
    requirementsItems: [
      'Teaching experience in an upper elementary, middle, or high school with an underserved population',
      'Teaching experience in an elementary, middle, or high school.',
      "Bachelor's degree in Education required",
    ],
  });
  check('s11_3_teaching_in_high_school_not_hs_degree', teacherInHighSchool.education_level === 'bachelor', JSON.stringify(teacherInHighSchool));

  const ixlSecondaryLevel = extractJobEducation({
    requirementsItems: [
      'BA/BS degree in a relevant field and prior experience in a related role',
      'Experience as a math teacher in the Australian education system (primary or secondary school level)',
    ],
  });
  check('s11_3_ixl_secondary_level_not_hs_degree', ixlSecondaryLevel.education_level === 'bachelor', JSON.stringify(ixlSecondaryLevel));

  const suchAsDegree = extractJobEducation({
    requirementsItems: [
      'Must demonstrate leadership traits such as degree of ownership and accountability.',
      "Bachelor's degree in Business required.",
    ],
  });
  check('s11_3_such_as_degree_not_associate', suchAsDegree.education_level === 'bachelor', JSON.stringify(suchAsDegree));

  // toJobPayload auto-upgrades legacy v6-rules-2026-12-10 even when description is unchanged,
  // while skipping redundant writes when row is already on NATIVE_STRUCTURER_VERSION.
  const sameDesc = "Requirements:\n- High school diploma or associate degree required; bachelor's degree -preferred\n- Strong attention to detail and Excel proficiency for daily quality reviews.";
  const structuredPayload = structureJobNative({ title: 'Staff, Data Quality', company: 'Santander', description: sameDesc })!;
  const baseJob = {
    title: 'Staff, Data Quality',
    company: 'Santander',
    region: 'MA Wilmington, United States',
    direction: 'Data',
    audience: '留学生',
    job_type: '社招',
    description: sameDesc,
    overview: null,
    responsibilities: null,
    requirements: null,
    nice_to_have: null,
    requirements_structured: structuredPayload as unknown as Record<string, unknown>,
    requirements_structured_at: '2026-12-30T08:00:00.000Z',
    requirements_parser_version: NATIVE_STRUCTURER_VERSION,
    salary_range: '$35,250.00 USD',
    job_url: 'https://santander.wd3.myworkdayjobs.com/job/1071916',
    source_url: 'https://santander.wd3.myworkdayjobs.com/job/1071916',
    sponsorship: 'no' as const,
    is_active: true,
    is_closed: false,
  };
  const upgraded = toJobPayload(baseJob, {
    id: 1071916,
    job_url: baseJob.job_url,
    company: 'Santander',
    source_system: 'collector_feed',
    external_job_id: 'req-1071916',
    description: sameDesc,
    requirements_parser_version: 'v6-rules-2026-12-10',
    is_active: true,
    is_closed: false,
  });
  check(
    's11_3_sync_upgrades_legacy_v6_rules',
    upgraded.requirements_parser_version === NATIVE_STRUCTURER_VERSION && Boolean(upgraded.requirements_structured),
    JSON.stringify(upgraded.requirements_parser_version),
  );
  const keptCurrent = toJobPayload(baseJob, {
    id: 1071916,
    job_url: baseJob.job_url,
    company: 'Santander',
    source_system: 'collector_feed',
    external_job_id: 'req-1071916',
    description: sameDesc,
    requirements_parser_version: NATIVE_STRUCTURER_VERSION,
    is_active: true,
    is_closed: false,
  });
  check(
    's11_3_sync_keeps_current_version_when_unchanged',
    keptCurrent.requirements_structured === undefined && keptCurrent.requirements_parser_version === undefined,
    JSON.stringify(keptCurrent.requirements_parser_version),
  );
}

console.log(`test-u8-10-education-extractor: ${checks}/${checks} checks passed`);
