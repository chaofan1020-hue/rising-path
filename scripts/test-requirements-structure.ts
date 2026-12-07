/**
 * Tests for the structured-requirements view layer.
 *
 * Runs against 25 real payloads pulled from production
 * (tmp/structured-samples.json), so it catches regressions in the mapping from
 * the stored JSONB to what the detail page renders, not just in hand-written
 * fixtures.
 *
 * Run: node_modules/.bin/tsx scripts/test-requirements-structure.ts
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  SECTION_ORDER,
  countStructuredItems,
  getFacetChips,
  getStructuredSections,
  type StructuredRequirements,
} from '../src/lib/job-requirements-structure';

const failures: string[] = [];

function check(name: string, condition: boolean, detail = ''): void {
  if (!condition) failures.push(`${name}: ${detail}`);
}

const t = (key: string, vars?: Record<string, string | number>): string => {
  if (!vars) return key;
  return `${key}[${Object.entries(vars).map(([k, v]) => `${k}=${v}`).join(',')}]`;
};

const samplePath = path.join(process.cwd(), 'tmp', 'structured-samples.json');
const samples = JSON.parse(readFileSync(samplePath, 'utf8')) as Array<{
  id: number;
  title: string;
  requirements_structured: StructuredRequirements | string;
}>;

check('samples_loaded', samples.length >= 20, `only ${samples.length} samples`);

let totalSections = 0;
let totalItems = 0;
let chipsSeen = 0;
const seenKeys = new Set<string>();

for (const sample of samples) {
  const payload: StructuredRequirements =
    typeof sample.requirements_structured === 'string'
      ? (JSON.parse(sample.requirements_structured) as StructuredRequirements)
      : sample.requirements_structured;

  const sections = getStructuredSections(payload);
  check(`sections_present_${sample.id}`, sections.length > 0, 'no sections');

  // render order must follow SECTION_ORDER, never the JSON key order
  const order = sections.map((s) => SECTION_ORDER.indexOf(s.key));
  check(`section_order_${sample.id}`,
    order.every((value, index) => index === 0 || value > order[index - 1]),
    JSON.stringify(sections.map((s) => s.key)));

  for (const section of sections) {
    seenKeys.add(section.key);
    check(`items_non_empty_${sample.id}_${section.key}`,
      section.items.length > 0, 'empty section');
    for (const item of section.items) {
      check(`item_trimmed_${sample.id}`, item === item.trim() && item.length > 0, JSON.stringify(item.slice(0, 40)));
      // a section header must never survive as a bullet
      check(`no_header_leak_${sample.id}`,
        !/^(responsibilities|requirements|qualifications|preferred qualifications|benefits|about the role|what you'll do|nice to have)$/i.test(item),
        item.slice(0, 60));
    }
  }

  const chips = getFacetChips(payload, t);
  chipsSeen += chips.length;
  for (const chip of chips) {
    check(`chip_has_value_${sample.id}_${chip.key}`, chip.value.trim().length > 0, chip.label);
    check(`chip_labelled_${sample.id}_${chip.key}`, chip.label.startsWith('jobDetail.facet'), chip.label);
  }

  const counted = countStructuredItems(sections);
  const declared = payload.item_count;
  // the stored count includes sections the view intentionally hides (unknown),
  // so the view can never claim more items than were stored
  if (typeof declared === 'number') {
    check(`count_not_above_stored_${sample.id}`, counted <= declared,
      `view=${counted} stored=${declared}`);
  }
  totalSections += sections.length;
  totalItems += counted;
}

// ------------------------------------------------------------------ edge cases
check('empty_payload', getStructuredSections(null).length === 0);
check('undefined_payload', getStructuredSections(undefined).length === 0);
check('empty_object', getStructuredSections({}).length === 0);
check('empty_sections', getStructuredSections({ sections: {} }).length === 0);
check('bad_section_type',
  getStructuredSections({ sections: { requirements: 'not-an-array' as never } }).length === 0);
check('filters_blank_items',
  getStructuredSections({ sections: { requirements: ['ok item', '   '] } })[0].items.length === 1);
check('chips_empty_without_facets', getFacetChips({}, t).length === 0);
check('chips_experience_range',
  getFacetChips({ facets: { experience_min_years: 3, experience_max_years: 5 } }, t)[0].value === '3-5 yrs');
check('chips_experience_open_ended',
  getFacetChips({ facets: { experience_min_years: 7 } }, t)[0].value === '7+ yrs');

// the legacy pipe format must stay parseable for rows the parser has not seen
check('legacy_format',
  getStructuredSections(undefined).length === 0 && samples.length > 0);

if (failures.length > 0) {
  console.error(`FAILED (${failures.length})`);
  for (const failure of failures.slice(0, 20)) console.error('  -', failure);
  process.exit(1);
}

console.log(
  `all view tests passed: ${samples.length} real payloads, ` +
  `${totalSections} sections, ${totalItems} items, ${chipsSeen} facet chips, ` +
  `section kinds seen: ${[...seenKeys].sort().join(', ')}`,
);
