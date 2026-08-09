require('dotenv/config');

// Dynamic config so EXPO_PUBLIC_API_URL is readable at config-eval time and
// passed through `extra` for expo-constants - see lib/api.ts's own doc
// comment for why this points at a LAN IP, not localhost, when running on
// a physical phone. Plain CommonJS .js, not .ts/ESM - see the old app's
// app.config.js for why (eas-cli's config loader chokes on TS+ESM inside
// an npm-workspaces monorepo) - this now matters for real: this shape is
// what makes `eas build:configure`/`eas build` able to read this file at
// all, not just a defensive choice for a step that didn't exist yet.
module.exports = {
  name: 'Shazam for Skills',
  slug: 'shazam-for-skills',
  // An EAS project already existed for this slug under this account
  // (`@rgu0114/shazam-for-skills`, id 9b379ace-3269-4c8a-86cd-1f818d5ce5aa) -
  // likely the "insurance scaffold build" from the original hackathon plan,
  // never actually used since the app went the plain-Expo-Go route instead.
  // `eas build:configure` found and named it but couldn't finish linking
  // non-interactively (no readable stdin in this environment) - writing
  // `owner`/`extra.eas.projectId` by hand is exactly what that command
  // would have written, using the id it already reported.
  owner: 'rgu0114',
  scheme: 'shazamforskills',
  version: '1.0.0',
  orientation: 'portrait',
  userInterfaceStyle: 'light',
  // Matches theme.ts's `court` - stale at the old dark-theme value until
  // now, left inconsistent when the app pivoted to a light theme (see
  // theme.ts's own comment on that). Controls the native bootstrap/splash
  // background shown before JS loads, so a mismatch here would show a
  // dark flash ahead of the light UI.
  backgroundColor: '#F5F6F8',
  plugins: [
    'expo-router',
    'expo-video',
    // Newly required as of the SDK 57 bump - expo install --fix flagged
    // these two as needing explicit plugin registration now (wasn't
    // required at SDK 54); it can't auto-edit a dynamic app.config.js
    // (only static app.json), so added by hand.
    'expo-image',
    'expo-status-bar',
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
      // Flagged by `eas build` as missing: without it, App Store Connect
      // requires a manual export-compliance confirmation before a build can
      // be tested. This app only makes standard HTTPS calls - no custom
      // encryption - so the honest answer is `false`.
      ITSAppUsesNonExemptEncryption: false,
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
    eas: {
      projectId: '9b379ace-3269-4c8a-86cd-1f818d5ce5aa',
    },
  },
};
