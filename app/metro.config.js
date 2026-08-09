const { getDefaultConfig } = require('expo/metro-config');
const path = require('path');

// app/ never imported a sibling npm-workspace package before `pipeline`
// (see docs/decisions/0015-on-device-ios-extraction.md) - Metro's default
// config does NOT resolve modules hoisted to the monorepo root on its own
// (a well-known Expo+monorepo gap, not specific to this repo), so without
// this, `import { analyzeAttempt } from 'pipeline'` resolves fine in
// Node/tsc but fails at Metro bundle time with a module-not-found error
// that looks unrelated to the actual cause.
const projectRoot = __dirname;
const workspaceRoot = path.resolve(projectRoot, '..');

const config = getDefaultConfig(projectRoot);

config.watchFolders = [workspaceRoot];
config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, 'node_modules'),
  path.resolve(workspaceRoot, 'node_modules'),
];

module.exports = config;
