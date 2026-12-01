import reactHooks from 'eslint-plugin-react-hooks';
import { oxogConfig } from './eslint.base.mjs';

export default [
  // Browser globals: IndexedDB, navigator, window events and the service worker entry.
  ...oxogConfig({ browser: true }),
  {
    // The classic hooks rules (rules-of-hooks, exhaustive-deps) for the React adapter
    files: ['**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
    },
  },
  {
    // StorageAdapter and Plugin methods return promises by contract. Synchronous
    // implementations stay `async` so that their throws (localStorage unavailable,
    // corrupt JSON, quota exceeded, clone failures) reach callers as rejections.
    files: ['src/plugins/**/*.ts'],
    rules: { '@typescript-eslint/require-await': 'off' },
  },
];
