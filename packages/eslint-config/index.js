import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import prettier from 'eslint-config-prettier';
import tseslint from 'typescript-eslint';

import { appBoundary } from './boundaries.js';

export default defineConfig(
  globalIgnores([
    '**/dist/**',
    '**/coverage/**',
    '**/.turbo/**',
    '**/.next/**',
    '**/.drift-tmp/**',
  ]),
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      parserOptions: { projectService: true },
    },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/switch-exhaustiveness-check': 'error',
      // Pino arrives later; until then nothing logs.
      'no-console': 'error',
    },
  },
  {
    // Plain JS/config files are not part of any tsconfig project.
    files: ['**/*.{js,mjs,cjs}'],
    extends: [tseslint.configs.disableTypeChecked],
  },
  {
    // Apps (and every package except db, which opts out in its own config) never touch the driver or schema.
    files: ['**/*.{ts,tsx,js,mjs,cjs}'],
    ...appBoundary,
  },
  // Must stay last: turns off every rule that would conflict with Prettier.
  prettier,
);
