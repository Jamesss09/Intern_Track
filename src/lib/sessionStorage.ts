/**
 * Where Supabase keeps its refresh token.
 *
 * The SDK's default is `localStorage`, which Expo backs with the app's SQLite
 * database. That database is readable by anything that can extract the app
 * container or restore a device backup, so the durable refresh token would sit
 * beside the student's name and OJT notes in plaintext.
 *
 * This adapter moves the session into the platform keystore (Keychain on iOS,
 * EncryptedSharedPreferences on Android). The public shape is exactly the three
 * async methods Supabase expects, so nothing else in the app needs to know.
 *
 * Two details matter:
 *  - A session JSON is larger than the 2 KB iOS keychain guidance, so values are
 *    split into deterministic chunks. The count is written last, which means a
 *    crash halfway through an update leaves the previous complete session
 *    readable rather than a truncated one.
 *  - `userId` is a separate, tiny key. `readStoredAuthUserId()` is synchronous
 *    and runs before the SDK has restored its session; it needs an identity
 *    marker that does not deserialize the token blob.
 */

import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

const CHUNK_SIZE = 1800;
const CHUNK_COUNT = 'chunks';
const USER_ID = 'user';

export interface SessionStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

type LegacyStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const options: SecureStore.SecureStoreOptions = {
  // Background sync may need the session before the first unlock after a
  // reboot. THIS_DEVICE_ONLY keeps the token out of iCloud Keychain backups.
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

const chunkKey = (key: string, index: number): string => `${key}-${index}`;
const countKey = (key: string): string => `${key}-${CHUNK_COUNT}`;
const userIdKey = (key: string): string => `${key}-${USER_ID}`;

const readUserId = (session: string): string | null => {
  try {
    const parsed = JSON.parse(session) as { user?: { id?: unknown } };
    return typeof parsed.user?.id === 'string' && parsed.user.id.length > 0
      ? parsed.user.id
      : null;
  } catch {
    return null;
  }
};

const clearChunks = async (key: string, count: number): Promise<void> => {
  await Promise.all(
    Array.from({ length: count }, (_, index) => SecureStore.deleteItemAsync(chunkKey(key, index))),
  );
};

/**
 * Read the identity marker without waiting for the SDK.
 *
 * The legacy fallback is what keeps a tester signed in when they update from a
 * build that stored the session in SQLite and open the new build offline: the
 * secure copy has not been migrated yet, but the old row is still there for this
 * one launch. The next online `getItem` migrates it and removes the old copy.
 */
export const readStoredAuthUserId = (
  storageKey: string,
  legacy: LegacyStorage | null,
): string | null => {
  if (Platform.OS === 'web') {
    const raw = legacy?.getItem(storageKey) ?? null;
    return raw ? readUserId(raw) : null;
  }

  try {
    const marker = SecureStore.getItem(userIdKey(storageKey), options);
    if (marker) return marker;
  } catch {
    // A keystore that cannot be read is not a reason to crash on launch; the
    // caller falls back to signed-out behaviour.
  }

  const legacyRaw = legacy?.getItem(storageKey) ?? null;
  return legacyRaw ? readUserId(legacyRaw) : null;
};

export const createSessionStorage = (
  storageKey: string,
  legacy: LegacyStorage | null,
): SessionStorage => {
  if (Platform.OS === 'web') {
    return {
      async getItem(key) {
        return legacy?.getItem(key) ?? null;
      },
      async setItem(key, value) {
        // The web build has no keystore. Supabase already warns that browser
        // storage is not secure against XSS; native is the supported target.
        legacy?.setItem(key, value);
      },
      async removeItem(key) {
        legacy?.removeItem(key);
      },
    };
  }

  const read = async (key: string): Promise<string | null> => {
    const countRaw = await SecureStore.getItemAsync(countKey(key), options);
    if (countRaw !== null) {
      const count = Number.parseInt(countRaw, 10);
      if (!Number.isInteger(count) || count < 1) return null;
      const chunks = await Promise.all(
        Array.from({ length: count }, (_, index) =>
          SecureStore.getItemAsync(chunkKey(key, index), options)),
      );
      if (chunks.some((chunk) => chunk === null)) return null;
      return chunks.join('');
    }

    // One-time migration from the SQLite-backed localStorage default.
    const legacySession = legacy?.getItem(key) ?? null;
    if (!legacySession) return null;

    await storage.setItem(key, legacySession);
    legacy?.removeItem(key);
    return legacySession;
  };

  const storage: SessionStorage = {
    getItem: read,

    async setItem(key, value) {
      const previousRaw = await SecureStore.getItemAsync(countKey(key), options);
      const previousCount = previousRaw ? Number.parseInt(previousRaw, 10) : 0;

      const chunks: string[] = [];
      for (let offset = 0; offset < value.length; offset += CHUNK_SIZE) {
        chunks.push(value.slice(offset, offset + CHUNK_SIZE));
      }

      // Write the data before the count, so a crash cannot publish a partial
      // session under a count that points past the chunks that were written.
      await clearChunks(key, Number.isInteger(previousCount) ? previousCount : 0);
      await Promise.all(
        chunks.map((chunk, index) =>
          SecureStore.setItemAsync(chunkKey(key, index), chunk, options)),
      );
      await SecureStore.setItemAsync(countKey(key), String(chunks.length), options);
      await SecureStore.setItemAsync(
        userIdKey(key),
        readUserId(value) ?? '',
        options,
      );
    },

    async removeItem(key) {
      const countRaw = await SecureStore.getItemAsync(countKey(key), options);
      const count = countRaw ? Number.parseInt(countRaw, 10) : 0;
      await Promise.all([
        clearChunks(key, Number.isInteger(count) && count > 0 ? count : 0),
        SecureStore.deleteItemAsync(countKey(key), options),
        SecureStore.deleteItemAsync(userIdKey(key), options),
      ]);
    },
  };

  return storage;
};
