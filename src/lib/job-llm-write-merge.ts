/**
 * Write-time rebase helpers for the grounded extraction backfill.
 *
 * A run reads rows at selection time and writes them minutes later; a full-mode
 * pass and a meta-mode pass (or two operators) can overlap. Both merge into the
 * row's *current* value instead of the snapshot the plan was built from, so a
 * stale read can never clear sections or field evidence another pass just wrote.
 */
import type { RequirementSections } from './job-requirements-structure';

/**
 * Rebase a planned `sections` patch on the row's current value. `touched` holds
 * the `sections.<key>` paths this plan is about to write; every other key is
 * filled from the newer row state. Never removes a key.
 */
export function mergeConcurrentSections(
  planned: RequirementSections | undefined,
  current: RequirementSections | undefined,
  touched: ReadonlySet<string>,
): { sections: RequirementSections; changed: boolean } {
  const sections: RequirementSections = { ...(planned ?? {}) };
  let changed = false;
  for (const [key, items] of Object.entries(current ?? {})) {
    if (!Array.isArray(items) || items.length === 0) continue;
    if (touched.has(`sections.${key}`)) continue;
    const existing = sections[key as keyof RequirementSections];
    if (Array.isArray(existing) && existing.length > 0) continue;
    sections[key as keyof RequirementSections] = items;
    changed = true;
  }
  return { sections, changed };
}

/**
 * Rebase a planned `field_evidence` patch on the row's current value. Entries
 * this run just wrote (`verified_at === stamp`) win; anything another pass
 * wrote meanwhile is kept instead of being overwritten by our stale base.
 */
export function mergeConcurrentEvidence(
  planned: Record<string, unknown>,
  current: unknown,
  stamp: string,
): Record<string, unknown> {
  const fresh = current && typeof current === 'object' && !Array.isArray(current)
    ? { ...(current as Record<string, unknown>) }
    : {};
  const freshFields = fresh.fields && typeof fresh.fields === 'object' && !Array.isArray(fresh.fields)
    ? { ...(fresh.fields as Record<string, unknown>) }
    : {};
  const plannedFields = planned.fields && typeof planned.fields === 'object' && !Array.isArray(planned.fields)
    ? (planned.fields as Record<string, unknown>)
    : {};
  for (const [key, entry] of Object.entries(plannedFields)) {
    const verifiedAt = entry && typeof entry === 'object'
      ? (entry as { verified_at?: unknown }).verified_at
      : undefined;
    if (verifiedAt === stamp || !(key in freshFields)) freshFields[key] = entry;
  }
  return { ...fresh, ...planned, fields: freshFields };
}
