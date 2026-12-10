import assert from 'node:assert/strict';

import {
  cleanDirtyJdText,
  hasConflictingWorkplaceModes,
  isGenericNoiseSkill,
} from '../src/lib/job-jd-cleaner';
import { normalizeJdText } from '../src/lib/job-llm-extraction';

// 1. Oracle HCM SkillId metadata stripping
const dellSample = [
  'Lead enterprise consulting engagements.',
  'Skill: Account Management; SkillId: 300009040055285; SectionId: 300000014032001; ContentItemId: 300000043068238',
  'Skill: Budget Management; SkillId: 300009040055293; SectionId: 300000014032001; ContentItemId: 300000038718785',
  'Experience with cloud delivery required.',
].join('\n');
const cleanedDell = cleanDirtyJdText(dellSample);
assert.ok(!cleanedDell.includes('SkillId:'), 'Oracle SkillId metadata should be stripped');
assert.ok(!cleanedDell.includes('ContentItemId:'), 'Oracle ContentItemId metadata should be stripped');
assert.ok(cleanedDell.includes('Lead enterprise consulting engagements.'), 'Real prose should remain');
assert.ok(cleanedDell.includes('Experience with cloud delivery required.'), 'Real requirements should remain');

// 2. Orphan leading ) removal and literal \n cleanup
const aliceSample = 'Roles & responsibilities:\\n) Cryogenic compatibility and low-noise analog design\\n) Python for instrument control\\n';
const cleanedAlice = cleanDirtyJdText(aliceSample);
assert.ok(!cleanedAlice.includes('\\n'), 'Literal \\n should be unescaped');
assert.ok(!cleanedAlice.includes(') Cryogenic'), 'Orphan leading ) should be removed');
assert.ok(cleanedAlice.includes('Cryogenic compatibility and low-noise analog design'), 'Clean bullet text preserved');

// Also verify normalizeJdText applies cleanDirtyJdText automatically
const normalized = normalizeJdText('<p>Hello\\n) Python experience</p><p>Skill: Risk; SkillId: 123; SectionId: 456</p>');
assert.ok(normalized.includes('Hello Python experience'));
assert.ok(!normalized.includes('SkillId:'));

// 3. Generic noise skill filter
for (const noise of ['processes', 'startup', 'tooling', 'production issues', 'tech company', 'communication', 'a very long descriptive phrase that is not a skill']) {
  assert.equal(isGenericNoiseSkill(noise), true, `Expected noise skill to be rejected: ${noise}`);
}
for (const valid of ['Python', 'AWS', 'Kubernetes', 'Financial Modeling', 'SQL', 'React']) {
  assert.equal(isGenericNoiseSkill(valid), false, `Expected concrete skill to be kept: ${valid}`);
}

// 4. Conflicting workplace mode detector
assert.equal(hasConflictingWorkplaceModes('Onsite/Hybrid/Remote depending on location'), true);
assert.equal(hasConflictingWorkplaceModes('Flexible Hybrid or Remote arrangement available'), true);
assert.equal(hasConflictingWorkplaceModes('This role is onsite in Mountain View, CA'), false);
assert.equal(hasConflictingWorkplaceModes('Fully remote within the US'), false);
assert.equal(hasConflictingWorkplaceModes('Hybrid: 3 days in office'), false);

console.log('test-job-jd-cleaner: all assertions passed');
