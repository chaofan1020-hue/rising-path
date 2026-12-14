import nextTs from 'eslint-config-next/typescript';
import nextVitals from 'eslint-config-next/core-web-vitals';
import { defineConfig, globalIgnores } from 'eslint/config';

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      'react-hooks/set-state-in-effect': 'off',
      // Existing pages intentionally use refs and event helpers in render-adjacent
      // paths; keep the upgrade from turning these established patterns into a
      // release-blocking lint failure while they are migrated incrementally.
      'react-hooks/immutability': 'off',
      'react-hooks/purity': 'off',
      'react-hooks/refs': 'off',
    },
  },
  {
    // `archive/**` 是只读历史（旧用户端界面 + 设计稿），不属于活的构建图。
    // 单向边界：src 可以读 git 历史，但不能 import 归档代码——否则旧界面会
    // 顺着 import 重新长回构建里，这正是归档要解决的问题。
    files: ['src/**/*.{ts,tsx,mts}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['**/archive/**', '../../archive/*', '../../../archive/*'],
              message: 'archive/ 是只读历史代码，禁止被 src/ 引用。要复用请读它、理解它，然后在新前端 liorvix-web 重写。',
            },
          ],
        },
      ],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    '.next/**',
    '.next-*/**',
    'out/**',
    'build/**',
    'next-env.d.ts',
    // Build artifacts:
    'server.js',
    'dist/**',
    // Script files (CommonJS):
    'scripts/**/*.js',
    'scripts/**/*.cjs',
    // Local browser diagnostics are generated artifacts, not source files.
    '.playwright-cli/**',
    'output/playwright/**',
    // Scratch scripts and probes (gitignored). They are not source and were the
    // reason `pnpm validate` stayed red for weeks.
    'tmp/**',
    '.tmp/**',
    '.tmp-*/**',
    // Same category: ad-hoc browser captures under the prototype folder.
    'new_front/tmp/**',
    // 旧用户端界面与设计稿：只读历史，不参与 lint/build。
    'archive/**',
    // Independent nested git repo (new frontend)
    'liorvix-web/**',
  ]),
]);

export default eslintConfig;
