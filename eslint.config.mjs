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
    // Vendored standalone workspace shell (public/workspace): plain browser JS
    // shipped as-is, not Next/React module source. The React-hooks lint rules do
    // not model its `useAts` helper and flagged it the day it was committed.
    'public/workspace/**',
    // Scratch scripts and probes (gitignored). They are not source and were the
    // reason `pnpm validate` stayed red for weeks.
    'tmp/**',
    '.tmp/**',
  ]),
]);

export default eslintConfig;
