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
  name: 'Skill Issue',
  slug: 'shazam-for-skills',
  // EAS project is `@rgu0114s-team/shazam-for-skills` - created in the org,
  // not either personal account, so both humans reach one project through
  // org membership rather than through an invite to someone's personal
  // account. Supersedes `@rgu0114/shazam-for-skills` (9b379ace-...), the
  // hackathon-era "insurance scaffold build" that was never used and that
  // only Richard's personal account could read.
  //
  // Changing `owner` alone does NOT re-point the project: when
  // `extra.eas.projectId` is present it IS the lookup, and it must agree
  // with `owner`/`slug` - confirmed live, twice, that eas-cli refuses to
  // run at all on a mismatch (`eas project:info` and `eas build` both
  // throw "Owner of project identified by extra.eas.projectId does not
  // match owner specified in the owner field" rather than silently
  // resolving to whichever one wins). eas-cli cannot write a dynamic
  // app.config.js, so both fields are maintained by hand here.
  owner: 'rgu0114s-team',
  scheme: 'shazamforskills',
  version: '1.0.0',
  // Icon sources and their rationale live in assets/icon/README.md. `icon` is the
  // universal fallback; `ios.icon`'s light/dark/tinted trio is what iOS actually
  // uses, and Android takes the transparent foreground over a flat court navy.
  icon: './assets/icon/icon.png',
  orientation: 'portrait',
  userInterfaceStyle: 'light',
  // Matches theme.ts's `court` - stale at the old dark-theme value until
  // now, left inconsistent when the app pivoted to a light theme (see
  // theme.ts's own comment on that). Controls the native bootstrap/splash
  // background shown before JS loads, so a mismatch here would show a
  // dark flash ahead of the light UI.
  backgroundColor: '#F3F6FA',
  plugins: [
    'expo-router',
    'expo-video',
    'expo-secure-store',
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
  web: {
    favicon: './assets/icon/favicon.png',
  },
  experiments: {
    typedRoutes: true,
  },
  ios: {
    supportsTablet: true,
    icon: {
      light: './assets/icon/icon.png',
      dark: './assets/icon/icon-dark.png',
      tinted: './assets/icon/icon-tinted.png',
    },
    // Unchanged by the rename to "Skill Issue": the bundle identifier is the app's
    // identity to the App Store and to every already-installed build. Renaming the
    // display name is free; renaming this is a new app.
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
    adaptiveIcon: {
      foregroundImage: './assets/icon/adaptive-foreground.png',
      backgroundColor: '#12243E',
    },
  },
  extra: {
    // LAN URL to api/ (e.g. http://<laptop-ip>:8787) - api/'s own README
    // covers finding your laptop's LAN IP. localhost only works from a
    // simulator/Expo-web running on the same machine as the API.
    apiUrl: process.env.EXPO_PUBLIC_API_URL,
    // Hosted Supabase Functions require anonymous bearer credentials. Local
    // development remains unauthenticated unless this is explicitly set.
    apiAuth: process.env.EXPO_PUBLIC_API_AUTH,
    eas: {
      projectId: '66a80b84-275c-4ef7-9f7c-3edd6048d7eb',
    },
  },
};
