import js from '@eslint/js';
import pluginVue from 'eslint-plugin-vue';
import tseslint from 'typescript-eslint';

const forbiddenPlatformPaths = [
  {
    name: 'fs',
    message: 'Use FileSystemProvider / ProjectStorage abstractions instead of Node fs.',
  },
  {
    name: 'node:fs',
    message: 'Use FileSystemProvider / ProjectStorage abstractions instead of node:fs.',
  },
  {
    name: 'node:fs/promises',
    message: 'Use FileSystemProvider / ProjectStorage abstractions instead of node:fs/promises.',
  },
  {
    name: 'child_process',
    message: 'Process execution belongs exclusively in native/worker adapters.',
  },
  {
    name: 'node:child_process',
    message: 'Process execution belongs exclusively in native/worker adapters.',
  },
];

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/coverage/**',
      '**/.venv/**',
      '**/__pycache__/**',
      'apps/desktop/src-tauri/target/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  ...pluginVue.configs['flat/recommended'],
  {
    files: ['**/*.vue'],
    languageOptions: {
      parserOptions: {
        parser: tseslint.parser,
      },
    },
    rules: {
      'no-undef': 'off',
      'vue/max-attributes-per-line': 'off',
      'vue/singleline-html-element-content-newline': 'off',
      'vue/html-self-closing': 'off',
    },
  },
  {
    files: ['**/*.ts', '**/*.mts', '**/*.vue'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
      ],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },
  {
    // Platform isolation: shared packages and Web must never import Tauri or Node process/fs APIs
    files: ['packages/**/*.ts', 'apps/web/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: forbiddenPlatformPaths,
          patterns: [
            {
              group: ['@tauri-apps/*'],
              message: 'Tauri APIs are forbidden in shared packages and apps/web.',
            },
          ],
        },
      ],
    },
  },
  {
    // Dependency DAG enforcement: packages/shared must stay leaf-level
    files: ['packages/shared/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: forbiddenPlatformPaths,
          patterns: [
            {
              group: ['@videoforge/*', '@tauri-apps/*'],
              message: 'packages/shared cannot depend on other @videoforge/* or Tauri packages.',
            },
          ],
        },
      ],
    },
  },
  {
    // Dependency DAG enforcement: packages/project-schema may depend only on shared
    files: ['packages/project-schema/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: forbiddenPlatformPaths,
          patterns: [
            {
              group: [
                '@videoforge/media-engine',
                '@videoforge/editor-core',
                '@videoforge/editor-ui',
                '@videoforge/render-core',
                '@tauri-apps/*',
              ],
              message: 'packages/project-schema may only depend on @videoforge/shared.',
            },
          ],
        },
      ],
    },
  },
);
