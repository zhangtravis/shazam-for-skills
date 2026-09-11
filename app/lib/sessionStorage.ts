import { Platform } from 'react-native';

import type { SessionStorage } from './anonymousSession';

const SESSION_KEY = 'anonymous-api-session';

interface WebStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

interface SecureStorage {
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string): Promise<void>;
}

interface StorageDependencies {
  platform: string;
  webStorage: WebStorage | undefined;
  secureStorageLoader(): Promise<SecureStorage>;
}

export function createSessionStorage(dependencies: StorageDependencies): SessionStorage {
  if (dependencies.platform === 'web') {
    if (!dependencies.webStorage) throw new Error('sessionStorage is unavailable for anonymous API authentication.');
    return {
      read: async () => dependencies.webStorage!.getItem(SESSION_KEY),
      write: async (value) => dependencies.webStorage!.setItem(SESSION_KEY, value),
    };
  }

  return {
    read: async () => (await dependencies.secureStorageLoader()).getItemAsync(SESSION_KEY),
    write: async (value) => (await dependencies.secureStorageLoader()).setItemAsync(SESSION_KEY, value),
  };
}

export function getAnonymousSessionStorage(): SessionStorage {
  return createSessionStorage({
    platform: Platform.OS,
    webStorage: typeof sessionStorage === 'undefined' ? undefined : sessionStorage,
    // Lazy loading keeps native module resolution away from web and from
    // screen tests that replace native boundaries.
    secureStorageLoader: () => import('expo-secure-store'),
  });
}
