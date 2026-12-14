#!/usr/bin/env node
/**
 * 老前端归档：把「只被旧用户端页面引用」的文件从 src/ 移到 archive/legacy-web/。
 *
 * 默认 **dry-run**：只打印清单与统计，不改任何文件。
 *
 *   node scripts/archive-legacy-web.mjs                 # 预演
 *   node scripts/archive-legacy-web.mjs --apply         # 执行（git mv，保留历史）
 *   node scripts/archive-legacy-web.mjs --prototypes    # 顺带把 new_front/ 折进 archive/
 *   node scripts/archive-legacy-web.mjs --apply --prototypes
 *
 * 判定规则（与 docs/legacy-web-archive-plan.md §3 一致）
 * ---------------------------------------------------------------
 * 保活根（keep roots）—— 从这些入口出发可达的文件一律不动：
 *   src/app/api/**   src/app/admin/**   src/app/login/**   src/app/auth/**
 *   src/app/layout.tsx   src/app/globals.css
 *   src/server.ts   src/middleware.ts
 *   scripts/**      agent/**            （ts-check 与 test:* 都在用）
 * 归档根（legacy roots）—— src/app/ 下除保活根外的全部文件。
 *
 * 归档候选 = 从 legacy roots 可达、且从任何 keep root 都不可达的文件。
 * 另有两个例外永不移动：
 *   - src/app/page.tsx  （改成跳转到新前端的过渡桩，见方案 §3）
 *   - 任何仍然被保活根引用的文件
 */
import { readdir, readFile, writeFile, stat, mkdir, rename, rmdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const ROOT = path.resolve('.');
const ARCHIVE_DIR = path.join(ROOT, 'archive', 'legacy-web');
const PROTOTYPE_SRC = path.join(ROOT, 'new_front');
const PROTOTYPE_DST = path.join(ROOT, 'archive', 'design-prototypes');
const NEVER_MOVE = new Set(['src/app/page.tsx']);
const EXT = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json', '/index.ts', '/index.tsx'];

const args = new Set(process.argv.slice(2));
const apply = args.has('--apply');
const withPrototypes = args.has('--prototypes');

const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');

async function walk(dir, out = []) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of entries) {
    if (ent.name === 'node_modules' || ent.name.startsWith('.')) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) await walk(full, out);
    else if (/\.(ts|tsx|mts)$/.test(ent.name)) out.push(full);
  }
  return out;
}

const files = [
  ...(await walk(path.join(ROOT, 'src'))),
  ...(await walk(path.join(ROOT, 'scripts'))),
  ...(await walk(path.join(ROOT, 'agent'))),
];

async function resolveSpec(from, spec) {
  let base;
  if (spec.startsWith('@/')) base = path.join(ROOT, 'src', spec.slice(2));
  else if (spec.startsWith('.')) base = path.resolve(path.dirname(from), spec);
  else return null;
  for (const ext of EXT) {
    const candidate = base + ext;
    try {
      if ((await stat(candidate)).isFile()) return candidate;
    } catch {
      /* keep looking */
    }
  }
  return null;
}

const graph = new Map();
for (const file of files) {
  const text = await readFile(file, 'utf8');
  const deps = new Set();
  const re = /(?:from\s*|import\s*\(\s*|require\(\s*|import\s+)['"]([^'"]+)['"]/g;
  let m;
  while ((m = re.exec(text))) {
    const resolved = await resolveSpec(file, m[1]);
    if (resolved && resolved !== file) deps.add(resolved);
  }
  graph.set(file, [...deps]);
}

function closure(entries) {
  const seen = new Set();
  const stack = [...entries];
  while (stack.length) {
    const cur = stack.pop();
    if (seen.has(cur)) continue;
    seen.add(cur);
    for (const dep of graph.get(cur) || []) if (!seen.has(dep)) stack.push(dep);
  }
  return seen;
}

const isKeepEntry = (f) => {
  const r = rel(f);
  return (
    r.startsWith('scripts/') ||
    r.startsWith('agent/') ||
    r === 'src/server.ts' ||
    r === 'src/middleware.ts' ||
    r === 'src/app/layout.tsx' ||
    r === 'src/app/globals.css' ||
    r.startsWith('src/app/api/') ||
    r.startsWith('src/app/admin/') ||
    r.startsWith('src/app/login/') ||
    r.startsWith('src/app/auth/')
  );
};

const keep = closure(files.filter(isKeepEntry));
const legacy = closure(files.filter((f) => rel(f).startsWith('src/app/') && !isKeepEntry(f)));

const archive = [...legacy].filter((f) => !keep.has(f) && !NEVER_MOVE.has(rel(f))).sort();

const byPrefix = (list, depth) => {
  const out = {};
  for (const f of list) {
    const key = rel(f).split('/').slice(0, depth).join('/');
    out[key] = (out[key] || 0) + 1;
  }
  return out;
};

if (archive.length === 0 && !(withPrototypes && existsSync(PROTOTYPE_SRC))) {
  console.log('没有可归档的文件（src/app 下已无旧用户端路由）。这是幂等重跑的正常结果。');
  process.exit(0);
}

console.log(`模式：${apply ? 'APPLY（会 git mv）' : 'DRY-RUN（不改文件）'}`);
console.log(`扫描 ${files.length} 个文件；保活可达 ${keep.size}；旧页可达 ${legacy.size}`);
console.log(`待归档 ${archive.length} 个：`);
for (const [prefix, count] of Object.entries(byPrefix(archive, 2)).sort((a, b) => b[1] - a[1])) {
  console.log(`  ${prefix.padEnd(20)} ${count}`);
}
console.log('');
for (const f of archive) console.log(`  ${rel(f)}`);
if (withPrototypes && existsSync(PROTOTYPE_SRC)) {
  console.log('');
  console.log(`另外：${rel(PROTOTYPE_SRC)}/ → ${rel(PROTOTYPE_DST)}/（设计稿，未纳入 git）`);
}

if (!apply) {
  console.log('\n预演结束。确认清单无误后加 --apply 执行。');
  process.exit(0);
}

function gitMove(fromRel, toRel) {
  execFileSync('git', ['mv', fromRel, toRel], { cwd: ROOT, stdio: 'inherit' });
}

for (const file of archive) {
  const fromRel = rel(file);
  const toRel = path.posix.join('archive/legacy-web', fromRel.slice('src/'.length));
  const toAbs = path.join(ROOT, toRel);
  await mkdir(path.dirname(toAbs), { recursive: true });
  gitMove(fromRel, toRel);
}

// 清掉 src/ 下变空的目录（自底向上）。
async function pruneEmptyDirs(dir) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const ent of entries) {
    if (ent.isDirectory()) await pruneEmptyDirs(path.join(dir, ent.name));
  }
  const left = await readdir(dir);
  if (left.length === 0 && dir !== path.join(ROOT, 'src')) await rmdir(dir);
}
await pruneEmptyDirs(path.join(ROOT, 'src', 'app'));

if (withPrototypes && existsSync(PROTOTYPE_SRC)) {
  await mkdir(path.dirname(PROTOTYPE_DST), { recursive: true });
  if (!existsSync(PROTOTYPE_DST)) await rename(PROTOTYPE_SRC, PROTOTYPE_DST);
  else console.log(`跳过 ${rel(PROTOTYPE_DST)}：目标已存在，请人工合并。`);
}

await mkdir(ARCHIVE_DIR, { recursive: true });
await writeFile(
  path.join(ROOT, 'archive', 'README.md'),
  `# archive/ — 只读历史

这里放的是**已经下线、不再参与构建**的代码。它们不在 Next 构建图内
（\`next build\` 只编译 \`src/app\` 与它 import 到的东西），也不被 \`src/\` 引用。

| 目录 | 是什么 | 线上还在跑吗 |
| --- | --- | --- |
| \`legacy-web/\` | 旧 Next 站（\`src/app\`）的用户端页面、组件、hooks 与渲染层 lib | 线上仍在跑，版本冻结在 \`prod-legacy-20261214\` / 分支 \`release/live-legacy\` |
| \`design-prototypes/\` | 原 \`new_front/\` 设计稿（\`liorvix-*.html\` 原型与截图脚本） | 否 |

## 规则（对人和对 AI 都一样）

1. **只读**：禁止新增、禁止修改、禁止格式化。
2. **禁止 import**：\`src/**\` 不得引用 \`archive/**\`（ESLint \`no-restricted-imports\` 会报错）。
3. **要复用它，先读懂再重写**：新前端是 \`liorvix-web/\`（原生 JS），服务端能力在 \`src/app/api/**\` +
   \`src/lib/**\`，都不在这里。
4. 取回单个文件：\`git checkout prod-legacy-20261214 -- src/app/jobs\`；整体回滚：\`git revert <归档提交>\`。

归档原因、清单与恢复方案见 [\`../docs/legacy-web-archive-plan.md\`](../docs/legacy-web-archive-plan.md)。
`,
  'utf8',
);

console.log(`\n完成：${archive.length} 个文件已移入 archive/legacy-web/，并写了 archive/README.md。`);
console.log('接下来（见方案 §5）：');
console.log('  1) src/app/page.tsx 改成跳转桩（不要一起归档）；');
console.log('  2) tsconfig.json exclude 加 "archive"，eslint globalIgnores 加 "archive/**"；');
console.log('  3) pnpm run ts-check && pnpm run lint:build && pnpm next build。');
