import { normalizeAuthDeepLink } from './authDeepLink';

describe('normalizeAuthDeepLink', () => {
  it('turns custom-scheme hosts into Expo Router paths without losing PKCE data', () => {
    expect(
      normalizeAuthDeepLink(
        'interntrack://auth/callback?code=abc&sb_flow_id=flow-1',
      ),
    ).toBe('/auth/callback?code=abc&sb_flow_id=flow-1');
    expect(
      normalizeAuthDeepLink('interntrack://reset-password?code=recovery'),
    ).toBe('/reset-password?code=recovery');
  });

  it('leaves unrelated and malformed paths unchanged', () => {
    expect(normalizeAuthDeepLink('/(auth)/login')).toBe('/(auth)/login');
    expect(normalizeAuthDeepLink('https://example.com/auth/callback')).toBe(
      'https://example.com/auth/callback',
    );
    expect(normalizeAuthDeepLink('not a url')).toBe('not a url');
  });
});
