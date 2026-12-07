/**
 * Read-path switch for the v3 catalogue (plan C7).
 *
 * After C6 the physical `public.jobs` table is archived and dropped, so `v3`
 * is the only valid target and it is now the default. `JOBS_READ_SOURCE=jobs`
 * survives as the explicit rollback switch for the window where the archive
 * table still exists (0164 moves it, 0165 drops it).
 *
 * The switch is read lazily on every call so one restart can flip it.
 */
export function jobReadTable(env: Record<string, string | undefined> = process.env): 'jobs' | 'jobs_v3' {
  const value = (env.JOBS_READ_SOURCE || 'v3').trim().toLowerCase();
  return value === 'jobs' || value === 'v2' ? 'jobs' : 'jobs_v3';
}

export function jobListingReadTable(env: Record<string, string | undefined> = process.env): 'jobs_listing' | 'jobs_listing_v3' {
  const value = (env.JOBS_READ_SOURCE || 'v3').trim().toLowerCase();
  return value === 'jobs' || value === 'v2' ? 'jobs_listing' : 'jobs_listing_v3';
}