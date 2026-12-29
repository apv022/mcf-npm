import eslint from '@eslint/js';
import tseslint from 'typescript-eslint';
export default [
  {
    ignores: ['dist/**', 'courses/**', 'node_modules/**', 'test/vendor/**', '.browser-courses/**'],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      // `const { dropped: _, ...rest } = value` is how a property is left out.
      '@typescript-eslint/no-unused-vars': ['error', { ignoreRestSiblings: true }],
    },
  },
];
