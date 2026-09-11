import { describe, expect, it, vi } from 'vitest';

import { createSessionStorage } from './sessionStorage';

describe('anonymous session storage', () => {
  it('uses sessionStorage on web so refresh credentials end with the browser tab', async () => {
    const values = new Map<string, string>();
    const webStorage = {
      getItem: vi.fn((key: string) => values.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => values.set(key, value)),
    };
    const secureStorageLoader = vi.fn();
    const storage = createSessionStorage({ platform: 'web', webStorage, secureStorageLoader });

    await storage.write('saved-session');
    await expect(storage.read()).resolves.toBe('saved-session');
    expect(secureStorageLoader).not.toHaveBeenCalled();
  });

  it('loads SecureStore lazily on native platforms', async () => {
    const secureStore = {
      getItemAsync: vi.fn(async () => 'native-session'),
      setItemAsync: vi.fn(async () => undefined),
    };
    const storage = createSessionStorage({
      platform: 'ios',
      webStorage: undefined,
      secureStorageLoader: vi.fn(async () => secureStore),
    });

    await expect(storage.read()).resolves.toBe('native-session');
    await storage.write('updated-session');
    expect(secureStore.setItemAsync).toHaveBeenCalledWith('anonymous-api-session', 'updated-session');
  });
});
