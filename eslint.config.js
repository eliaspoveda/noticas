import js from '@eslint/js';
import globals from 'globals';

export default [
  {
    ignores: [
      '**/node_modules/', 'apps/web/dist/', 'apps/web/dist-hosted/', 'apps/android/app/build/', 'apps/cli/dist/',
      // ESLint has no TypeScript parser here. The Deno function's logic is covered by unit tests.
      'supabase/',
    ],
  },
  js.configs.recommended,
  {
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    rules: {
      // Object rest is used on purpose to drop keys, and `== null` to match null or undefined.
      'no-unused-vars': ['error', { args: 'after-used', argsIgnorePattern: '^_', caughtErrors: 'none', ignoreRestSiblings: true }],
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'no-implicit-coercion': ['error', { allow: ['!!'] }],
      // A `let` read by an earlier closure cannot become `const` at its later assignment.
      'prefer-const': ['error', { destructuring: 'all', ignoreReadBeforeAssign: true }],
      'no-var': 'error',
    },
  },
  {
    // App code runs in the browser and the Android WebView.
    files: ['packages/*/src/**/*.js', 'packages/board/review/**/*.js', 'apps/android/web/src/**/*.js'],
    languageOptions: { globals: globals.browser },
  },
  {
    // The build prepends VERSION, SHELL and SHARE_ERRORS to the service worker.
    files: ['apps/web/scripts/sw.js'],
    languageOptions: {
      sourceType: 'script',
      globals: { ...globals.serviceworker, VERSION: 'readonly', SHELL: 'readonly', SHARE_ERRORS: 'readonly' },
    },
  },
  {
    // The command-line app runs in Node.
    files: ['apps/cli/**/*.js'],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['**/*.mjs', 'eslint.config.js'],
    languageOptions: { globals: globals.node },
  },
];
