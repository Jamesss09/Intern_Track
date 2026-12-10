/* eslint-disable import/first -- Jest mocks must be declared before the imports they replace. */
const mockSecureValues = new Map<string, string>();

jest.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  getItem: jest.fn((key: string) => mockSecureValues.get(key) ?? null),
  getItemAsync: jest.fn(async (key: string) => mockSecureValues.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => {
    mockSecureValues.set(key, value);
  }),
  deleteItemAsync: jest.fn(async (key: string) => {
    mockSecureValues.delete(key);
  }),
}));

import { Platform } from 'react-native';
import { createSessionStorage, readStoredAuthUserId } from './sessionStorage';

const KEY = 'sb-project-auth-token';
const session = (id: string) =>
  JSON.stringify({ access_token: 'access', refresh_token: 'refresh', user: { id } });

const legacyStore = () => {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
};

beforeEach(() => {
  mockSecureValues.clear();
  (Platform as { OS: string }).OS = 'ios';
});

describe('keystore session storage', () => {
  it('round-trips a session larger than one keychain item in chunks', async () => {
    const legacy = legacyStore();
    const storage = createSessionStorage(KEY, legacy);
    const value = session('user-123').replace('}', `,"pad":"${'x'.repeat(5000)}"}`);

    await storage.setItem(KEY, value);

    expect(await storage.getItem(KEY)).toBe(value);
    expect(mockSecureValues.get(`${KEY}-chunks`)).toBe('3');
    expect(mockSecureValues.get(`${KEY}-user`)).toBe('user-123');
    // The plaintext session must never be written to the legacy store.
    expect(legacy.values.size).toBe(0);
  });

  it('reads the identity marker synchronously without the token blob', () => {
    mockSecureValues.set(`${KEY}-user`, 'user-abc');

    expect(readStoredAuthUserId(KEY, null)).toBe('user-abc');
  });

  it('migrates a legacy SQLite session once and deletes the plaintext copy', async () => {
    const legacy = legacyStore();
    legacy.setItem(KEY, session('legacy-user'));
    const storage = createSessionStorage(KEY, legacy);

    await expect(storage.getItem(KEY)).resolves.toBe(session('legacy-user'));
    expect(legacy.getItem(KEY)).toBeNull();
    expect(readStoredAuthUserId(KEY, legacy)).toBe('legacy-user');
  });

  it('removes every chunk and the identity marker', async () => {
    const storage = createSessionStorage(KEY, legacyStore());
    await storage.setItem(KEY, session('user-123') + 'x'.repeat(4000));

    await storage.removeItem(KEY);

    expect(mockSecureValues.size).toBe(0);
    expect(await storage.getItem(KEY)).toBeNull();
    expect(readStoredAuthUserId(KEY, null)).toBeNull();
  });

  it('replaces a longer session without leaving stale chunks behind', async () => {
    const storage = createSessionStorage(KEY, legacyStore());
    await storage.setItem(KEY, session('first') + 'a'.repeat(4000));

    await storage.setItem(KEY, session('second'));

    expect(await storage.getItem(KEY)).toBe(session('second'));
    expect(mockSecureValues.get(`${KEY}-chunks`)).toBe('1');
    expect(mockSecureValues.has(`${KEY}-1`)).toBe(false);
    expect(readStoredAuthUserId(KEY, null)).toBe('second');
  });

  it('uses localStorage on web because there is no keystore', async () => {
    (Platform as { OS: string }).OS = 'web';
    const legacy = legacyStore();
    const storage = createSessionStorage(KEY, legacy);

    await storage.setItem(KEY, session('web-user'));

    expect(legacy.getItem(KEY)).toBe(session('web-user'));
    expect(readStoredAuthUserId(KEY, legacy)).toBe('web-user');
    await storage.removeItem(KEY);
    expect(legacy.getItem(KEY)).toBeNull();
  });
});
