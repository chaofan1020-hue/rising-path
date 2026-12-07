/**
 * Renders the real structured-requirements component against a payload copied
 * straight out of the production jobs_v3 table, so the release is verified on
 * real data instead of a synthetic fixture.
 *
 * The detail page is client-rendered, so the production HTML shell carries no job
 * content; SSR here is the honest equivalent check.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import React from 'react';
import fs from 'node:fs';
import { JobRequirementsStructured } from '../src/components/job-requirements-structured';
import { LanguageProvider } from '../src/lib/language-context';
import type { StructuredRequirements } from '../src/lib/job-requirements-structure';

const payload = JSON.parse(
  fs.readFileSync(new URL('../tmp/real-payload.json', import.meta.url), 'utf-8'),
) as StructuredRequirements;

const html = renderToStaticMarkup(
  React.createElement(LanguageProvider, null,
    React.createElement(JobRequirementsStructured, { structured: payload })),
);

const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

console.log('html_bytes:', html.length);
console.log('section cards (rounded-xl):', (html.match(/rounded-xl/g) ?? []).length);
console.log('badges:', (html.match(/class="[^"]*badge/g) ?? []).length);
console.log('visible_text:', text.slice(0, 420));
console.log('');
for (const marker of [
  '职责', '任职要求', '加分', '经验', '学历', '技能', '已把原文拆成',
  'Responsibilities', 'Requirements', 'Skills', 'Experience',
]) {
  if (text.includes(marker)) console.log(`  found: ${marker}`);
}
