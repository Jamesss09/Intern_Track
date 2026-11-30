/**
 * Supabase's project URL and publishable key are intentionally public values.
 * They still live in Expo environment variables so development, preview, and
 * production builds can point at the right project without changing source.
 *
 * Database passwords and secret/service-role keys must never pass through this
 * module: either one would give an APK privileges that Row Level Security is
 * specifically meant to prevent.
 */

export interface SupabaseConfig {
  url: string;
  publishableKey: string;
}

type SupabaseEnvironment = {
  EXPO_PUBLIC_SUPABASE_URL?: string;
  EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY?: string;
};

/*
 * Keep these as direct process.env references. Expo's public environment
 * variable inliner only replaces static `process.env.EXPO_PUBLIC_*` access;
 * reading process.env through a dynamic object works in Metro development but
 * leaves a standalone release bundle without the values.
 */
const embeddedEnvironment: SupabaseEnvironment = {
  EXPO_PUBLIC_SUPABASE_URL: process.env.EXPO_PUBLIC_SUPABASE_URL,
  EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
};

const missingVariable = (name: keyof SupabaseEnvironment): Error =>
  new Error(
    `Supabase is not configured. Set ${name} through .env.local for local development ` +
      'and Expo environment variables for builds.',
  );

export const readSupabaseConfig = (
  environment?: SupabaseEnvironment,
): SupabaseConfig => {
  const source = environment ?? embeddedEnvironment;
  const url = source.EXPO_PUBLIC_SUPABASE_URL?.trim();
  const publishableKey = source.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim();

  if (!url) throw missingVariable('EXPO_PUBLIC_SUPABASE_URL');
  if (!publishableKey) {
    throw missingVariable('EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY');
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    throw new Error('EXPO_PUBLIC_SUPABASE_URL must be a valid HTTP or HTTPS URL.');
  }

  if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
    throw new Error('EXPO_PUBLIC_SUPABASE_URL must be a valid HTTP or HTTPS URL.');
  }

  if (!publishableKey.startsWith('sb_publishable_')) {
    throw new Error(
      'EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY must be a publishable key beginning with ' +
        '"sb_publishable_". Never put a secret or service-role key in the app.',
    );
  }

  return {
    url: parsedUrl.toString().replace(/\/$/, ''),
    publishableKey,
  };
};
