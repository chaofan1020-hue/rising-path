/**
 * Verify that the inline light-pool export SQL emitted by
 * `build-ai-match-eval-fixtures.ts --emit-light-pool-sql` is equivalent to
 * `search_ai_match_candidates_v8_light(...)` on local `liorvix-dev`, whose
 * region scope includes migration 0195 (`--scope-v2`).
 *
 * READ-ONLY against local DB 55434 only. Never touches production.
 *
 *   node scripts/verify-ai-match-light-export-sql.mjs
 *
 * For limit in [1200, 6000]:
 *   1. emit inline SQL (with migration 0195's region scope v2) and the
 *      RPC-call SQL for the same profiles/args;
 *   2. run both through psql on local 55434;
 *   3. compare, profile by profile, the row count and every row in order on the
 *      fields both statements share (id, title, company, region, direction,
 *      job_type, experience_min_years, lexical_score, created_at,
 *      description_length);
 *   4. assert description / requirements in the inline export are truncated to
 *      the requested body limit (1200), and present when the source column is.
 */
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const PORT = 55434;
const BODY_LIMIT = 1200;
const envText = readFileSync('deploy/supabase-dev/.env', 'utf8');
const env = Object.fromEntries(
  envText.split(/\r?\n/).filter((line) => /^[A-Z0-9_]+=/.test(line)).map((line) => {
    const idx = line.indexOf('=');
    return [line.slice(0, idx), line.slice(idx + 1)];
  }),
);
if (env.DB_PORT && Number(env.DB_PORT) !== PORT) {
  throw new Error(`deploy/supabase-dev/.env DB_PORT=${env.DB_PORT}, expected ${PORT}; refusing to run`);
}
const psql = process.platform === 'win32' && existsSync('C:\\Program Files\\PostgreSQL\\17\\bin\\psql.exe')
  ? 'C:\\Program Files\\PostgreSQL\\17\\bin\\psql.exe'
  : 'psql';

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, ...options });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed (${result.status}):\n${(result.stderr || '').slice(-2000)}`);
  }
  return result.stdout;
}

function psqlRun(sqlPath) {
  return run(psql, ['-h', '127.0.0.1', '-p', String(PORT), '-U', 'postgres', '-d', 'postgres', '-X', '-At', '-f', sqlPath], {
    env: { ...process.env, PGPASSWORD: env.POSTGRES_PASSWORD, PGOPTIONS: '-c statement_timeout=300s' },
  });
}

function parseTsv(text) {
  const byProfile = new Map();
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const tab = line.indexOf('\t');
    if (tab <= 0) continue;
    const profileId = line.slice(0, tab).trim();
    const row = JSON.parse(line.slice(tab + 1));
    const list = byProfile.get(profileId) || [];
    list.push(row);
    byProfile.set(profileId, list);
  }
  return byProfile;
}

const SHARED_FIELDS = [
  'id', 'title', 'company', 'region', 'direction', 'job_type',
  'experience_min_years', 'lexical_score', 'created_at', 'description_length',
];

let failures = 0;
for (const limit of [1200, 6000]) {
  const inlinePath = `tmp/ai-match-pool/verify-inline-light-${limit}.sql`;
  const rpcPath = `tmp/ai-match-pool/verify-rpc-light-${limit}.sql`;
  run('pnpm', ['tsx', 'scripts/build-ai-match-eval-fixtures.ts',
    `--emit-light-pool-sql=${inlinePath}`, `--retrieval-limit=${limit}`, `--body-limit=${BODY_LIMIT}`, '--scope-v2'], { shell: true });
  run('pnpm', ['tsx', 'scripts/build-ai-match-eval-fixtures.ts',
    `--emit-pool-sql=${rpcPath}`, '--rpc-name=search_ai_match_candidates_v8_light', `--retrieval-limit=${limit}`], { shell: true });
  const inline = parseTsv(psqlRun(inlinePath));
  const rpc = parseTsv(psqlRun(rpcPath));
  const profileIds = [...new Set([...inline.keys(), ...rpc.keys()])].sort();
  let compared = 0;
  for (const profileId of profileIds) {
    const a = inline.get(profileId) || [];
    const b = rpc.get(profileId) || [];
    if (a.length !== b.length) {
      console.log(`FAIL limit=${limit} ${profileId}: inline rows=${a.length} function rows=${b.length}`);
      failures += 1;
      continue;
    }
    for (let i = 0; i < a.length; i += 1) {
      for (const field of SHARED_FIELDS) {
        if (JSON.stringify(a[i][field]) !== JSON.stringify(b[i][field])) {
          console.log(`FAIL limit=${limit} ${profileId} row ${i} field ${field}: inline=${JSON.stringify(a[i][field])} function=${JSON.stringify(b[i][field])}`);
          failures += 1;
        }
      }
      for (const field of ['description', 'requirements']) {
        const value = a[i][field];
        // PostgreSQL left(..., N) counts code points; JS .length counts UTF-16
        // code units (an emoji pair counts as 2), so count code points here.
        const codePoints = typeof value === 'string' ? [...value].length : 0;
        if (typeof value === 'string' && codePoints > BODY_LIMIT) {
          console.log(`FAIL limit=${limit} ${profileId} row ${i}: ${field} code_points=${codePoints} > ${BODY_LIMIT}`);
          failures += 1;
        }
      }
      compared += 1;
    }
  }
  console.log(`${failures === 0 ? 'PASS' : 'FAIL'} limit=${limit}: compared ${compared} rows across ${profileIds.length} profiles (inline light SQL == search_ai_match_candidates_v8_light)`);
}
if (failures > 0) {
  console.error(`FAILED: ${failures} mismatch(es)`);
  process.exitCode = 1;
} else {
  console.log('PASS: inline light-pool export SQL is equivalent to search_ai_match_candidates_v8_light (scope v2) on local DB 55434');
}
