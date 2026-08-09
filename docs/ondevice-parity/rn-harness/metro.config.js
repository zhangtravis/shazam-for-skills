const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

// `.mp4` is a default Metro asset extension already; `.task` (MediaPipe's
// model bundle format) is not, and `require(...)`-ing one without this
// resolves to nothing at bundle time with no build-time error - a real,
// easy-to-miss trap worth documenting since nothing else in this repo needed
// a non-default asset extension before.
config.resolver.assetExts.push('task');

module.exports = config;
