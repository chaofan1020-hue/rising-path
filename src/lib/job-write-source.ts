/**
 * Write-path switch for the v3 cutover (plan C3/C5/C7).
 *
 * Read and write stay two separate switches:
 *
 *   JOBS_READ_SOURCE=v3   — live. The catalogue is served from `jobs_v3`.
 *   JOBS_WRITE_SOURCE=v3  — live since 11-27. Inserts/updates go to `jobs_v3`.
 *
 * C7: `v3` is now the default on both switches, because 0164 stops the shadow
 * and moves `public.jobs` into `archive`. Setting the env var to `jobs` is the
 * rollback while that archived table still exists; after 0165 drops it the
 * rollback value is meaningless and only `v3` works.
 *
 * Every write of job rows must go through this helper and *never* through
 * `jobReadTable()`: a flipped read flag must not redirect an upsert into the
 * table the caller only meant to read from.
 */

export type JobWriteTable = 'jobs' | 'jobs_v3';

function writeTarget(env: Record<string, string | undefined>): JobWriteTable {
  const value = (env.JOBS_WRITE_SOURCE || 'v3').trim().toLowerCase();
  return value === 'jobs' || value === 'v2' ? 'jobs' : 'jobs_v3';
}

export function jobWriteTable(env: Record<string, string | undefined> = process.env): JobWriteTable {
  return writeTarget(env);
}

export function jobWriteIsV3(env: Record<string, string | undefined> = process.env): boolean {
  return writeTarget(env) === 'jobs_v3';
}

/**
 * Tables a hard DELETE has to touch.
 *
 * While 0163's shadow existed an application-level delete had to be issued to
 * both tables, because the reverse shadow deliberately does not mirror DELETE.
 * 0164 removes the shadows, so a delete now only ever touches `jobs_v3`; naming
 * the archived table here would target a relation that no longer exists.
 */
export function jobDeleteTables(env: Record<string, string | undefined> = process.env): JobWriteTable[] {
  return [writeTarget(env)];
}