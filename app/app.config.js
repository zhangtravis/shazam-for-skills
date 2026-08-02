require('dotenv/config');

// Dynamic config so EXPO_PUBLIC_API_URL is readable at config-eval time and
// passed through `extra` for expo-constants - see lib/api.ts's own doc
// comment for why this points at a LAN IP, not localhost, when running on
// a physical phone. Plain CommonJS .js, not .ts/ESM - see the old app's
// app.config.js for why (eas-cli's config loader chokes on TS+ESM inside
// an npm-workspaces monorepo); kept even though this build has no EAS step
// yet, since it's the one config shape known to work here.
module.exports = {
  name: 'Shazam for Skills',
  slug: 'shazam-for-skills',
  scheme: 'shazamforskills',
  version: '1.0.0',
  orientation: 'portrait',
  userInterfaceStyle: 'dark',
  backgroundColor: '#10141A',
  plugins: [
    'expo-router',
    'expo-video',
    [
      'expo-camera',
      {
        cameraPermission: 'Record your attempt so your coach can break down the film.',
        // Video-only capture (CameraView `mute`) - no NSMicrophoneUsageDescription,
        // no Android RECORD_AUDIO. The coach analyzes pose, not sound.
        recordAudioAndroid: false,
      },
    ],
    [
      'expo-image-picker',
      {
        photosPermission: 'Pick a clip of your attempt so your coach can break down the film.',
      },
    ],
  ],
  experiments: {
    typedRoutes: true,
  },
  ios: {
    supportsTablet: true,
    bundleIdentifier: 'com.shazamforskills.app',
    infoPlist: {
      NSCameraUsageDescription: 'Record your attempt so your coach can break down the film.',
    },
  },
  android: {
    package: 'com.shazamforskills.app',
  },
  extra: {
    // LAN URL to api/ (e.g. http://<laptop-ip>:8787) - api/'s own README
    // covers finding your laptop's LAN IP. localhost only works from a
    // simulator/Expo-web running on the same machine as the API.
    apiUrl: process.env.EXPO_PUBLIC_API_URL,
  },
};
