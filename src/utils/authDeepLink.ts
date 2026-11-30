const AUTH_CALLBACK = '/auth/callback';
const RESET_PASSWORD = '/reset-password';

/**
 * Custom-scheme URLs treat the first segment as a hostname. Expo Router routes
 * use a pathname, so normalize only InternTrack's two Auth destinations while
 * preserving Supabase's PKCE query parameters.
 */
export const normalizeAuthDeepLink = (path: string): string => {
  try {
    const url = new URL(path);
    if (url.protocol !== 'interntrack:') return path;

    const route = url.hostname ? `/${url.hostname}${url.pathname}` : url.pathname;
    if (route !== AUTH_CALLBACK && route !== RESET_PASSWORD) return path;
    return `${route}${url.search}${url.hash}`;
  } catch {
    return path;
  }
};
