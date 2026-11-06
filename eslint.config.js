import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';

export default tseslint.config(
  {
    ignores: ['**/dist/**', '**/node_modules/**', '**/*.tsbuildinfo', 'vendor/**'],
  },

  // Base for the whole monorepo
  js.configs.recommended,
  ...tseslint.configs.recommended,

  {
    rules: {
      // adbkit / scrcpy ship no types — `any` at the boundary with them is
      // deliberate. We warn so it doesn't spread, but don't block.
      '@typescript-eslint/no-explicit-any': 'warn',
      // an empty `catch {}` during resource cleanup is intentional
      'no-empty': ['error', { allowEmptyCatch: true }],
      // `let x; ...closures reading x...; x = ...` is a valid pattern
      'prefer-const': ['error', { ignoreReadBeforeAssign: true }],
      // new core rule, sometimes overzealous — warns for now, doesn't block
      'no-useless-assignment': 'warn',
    },
  },

  // Backend: provider + server (Node)
  {
    files: ['packages/{provider,provider-ios,server}/src/**/*.ts'],
    languageOptions: {
      globals: globals.node,
      parserOptions: { ecmaVersion: 2023, sourceType: 'module' },
    },
    rules: {
      // Unused args prefixed with _ are intentional (Fastify handlers)
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },

  // Frontend: web (React 19 + Vite)
  {
    files: ['packages/web/src/**/*.{ts,tsx}'],
    languageOptions: {
      globals: globals.browser,
      parserOptions: {
        ecmaVersion: 2023,
        sourceType: 'module',
        ecmaFeatures: { jsx: true },
      },
    },
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: {
      // react-hooks 7 brings in React Compiler rules. They find real problems
      // (e.g. setState in an effect in ScreenViewer), but fixing them is a separate
      // task — for now they warn, don't block the build. Raise to 'error' after cleanup.
      ...Object.fromEntries(
        Object.keys(reactHooks.configs.recommended.rules).map((r) => [r, 'warn'])
      ),
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },

  // shared: pure TS with no environment
  {
    files: ['packages/shared/src/**/*.ts'],
    languageOptions: {
      parserOptions: { ecmaVersion: 2023, sourceType: 'module' },
    },
  }
);
