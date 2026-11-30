import { readSupabaseConfig } from './supabaseConfig';

const validEnvironment = {
  EXPO_PUBLIC_SUPABASE_URL: 'https://example.supabase.co',
  EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test-value',
};

describe('readSupabaseConfig', () => {
  it('returns normalized public client configuration', () => {
    expect(
      readSupabaseConfig({
        EXPO_PUBLIC_SUPABASE_URL: ' https://example.supabase.co/ ',
        EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: ' sb_publishable_test-value ',
      }),
    ).toEqual({
      url: 'https://example.supabase.co',
      publishableKey: 'sb_publishable_test-value',
    });
  });

  it.each([
    [
      { ...validEnvironment, EXPO_PUBLIC_SUPABASE_URL: '' },
      'EXPO_PUBLIC_SUPABASE_URL',
    ],
    [
      { ...validEnvironment, EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: '' },
      'EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
    ],
  ])('reports a missing environment variable', (environment, name) => {
    expect(() => readSupabaseConfig(environment)).toThrow(name);
  });

  it.each(['not a url', 'file:///private/project'])(
    'rejects an invalid project URL: %s',
    (url) => {
      expect(() =>
        readSupabaseConfig({
          ...validEnvironment,
          EXPO_PUBLIC_SUPABASE_URL: url,
        }),
      ).toThrow('valid HTTP or HTTPS URL');
    },
  );

  it.each(['anon-key', 'sb_secret_do-not-ship'])(
    'rejects a non-publishable key: %s',
    (publishableKey) => {
      expect(() =>
        readSupabaseConfig({
          ...validEnvironment,
          EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: publishableKey,
        }),
      ).toThrow('publishable key');
    },
  );
});
