// Undercut lint (ESLint 8 legacy config; eslint-config-expo 9's flat config needs ESLint 9 — F-034).
// The Cloud Functions have their own toolchain and are excluded here.
module.exports = {
  root: true,
  extends: ['expo'],
  // eslint-config-expo 58 turns on the React Compiler rules as errors. The app does not use the
  // compiler, so its findings are shown as warnings; the two classic hooks rules keep their levels.
  rules: Object.fromEntries(
    ['static-components', 'use-memo', 'preserve-manual-memoization', 'immutability', 'globals', 'refs',
      'set-state-in-effect', 'error-boundaries', 'purity', 'set-state-in-render', 'config', 'gating']
      .map((r) => [`react-hooks/${r}`, 'warn']),
  ),
  ignorePatterns: ['functions/', 'dist/', 'android/', 'android-bundle/', 'undercut-site/', 'node_modules/', 'scripts/', '*.js', '*.cjs'],
};
