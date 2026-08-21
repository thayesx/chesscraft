/**
 * Minimal lint config. `node --check` only validates syntax, so scope errors
 * (a reference to a variable that was never declared) slip through and only
 * surface at runtime in the browser. `no-undef` is the rule that catches those.
 */
const browserGlobals = {
  document: 'readonly', window: 'readonly', fetch: 'readonly', console: 'readonly',
  setTimeout: 'readonly', clearTimeout: 'readonly', HTMLElement: 'readonly',
  localStorage: 'readonly', crypto: 'readonly', location: 'readonly',
  navigator: 'readonly', URLSearchParams: 'readonly',
}
const nodeGlobals = {
  process: 'readonly', console: 'readonly', Buffer: 'readonly',
  setTimeout: 'readonly', clearTimeout: 'readonly', URL: 'readonly', fetch: 'readonly',
  __dirname: 'readonly',
}

export default [
  {
    files: ['public/js/**/*.js', 'shared/**/*.js'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: browserGlobals,
    },
    rules: {
      'no-undef': 'error',
      'no-unused-vars': ['warn', { args: 'none', varsIgnorePattern: '^_' }],
    },
  },
  {
    files: ['server/**/*.js', 'test/**/*.mjs', 'shared/**/*.js'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: { ...nodeGlobals, ...browserGlobals },
    },
    rules: {
      'no-undef': 'error',
      'no-unused-vars': ['warn', { args: 'none', varsIgnorePattern: '^_' }],
    },
  },
]
