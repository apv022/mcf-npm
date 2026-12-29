import eslint from '@eslint/js';
import tseslint from 'typescript-eslint';
export default [
  {
    ignores: ['dist/**', 'courses/**', 'node_modules/**', 'test/vendor/**', '.browser-courses/**'],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // Node scripts whose callbacks run in a page.
    files: ['browser/figures/**'],
    languageOptions: {
      globals: Object.fromEntries(
        `console document window localStorage requestAnimationFrame getComputedStyle performance
        queueMicrotask setTimeout scrollY URL Element Event MutationObserver MCFFigures good log`
          .split(/\s+/)
          .map((name) => [name, 'readonly']),
      ),
    },
  },
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      // `const { dropped: _, ...rest } = value` is how a property is left out.
      '@typescript-eslint/no-unused-vars': ['error', { ignoreRestSiblings: true }],
    },
  },
];
