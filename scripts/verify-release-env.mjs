#!/usr/bin/env node
/**
 * Fail an EAS build before install when the Supabase public config is missing.
 *
 * `src/lib/supabaseConfig.ts` throws at module load, so an APK built without
 * these values compiles cleanly and crashes on first launch. EAS runs npm's
 * `eas-build-pre-install` hook inside the build environment, which is the
 * earliest point where the injected EAS environment variables are visible.
 */

const url = process.env.EXPO_PUBLIC_SUPABASE_URL?.trim();
const key = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim();

const problems = [];

if (!url) {
  problems.push('EXPO_PUBLIC_SUPABASE_URL is missing.');
} else {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') problems.push('EXPO_PUBLIC_SUPABASE_URL must use https.');
    if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') {
      problems.push('EXPO_PUBLIC_SUPABASE_URL points at localhost.');
    }
  } catch {
    problems.push('EXPO_PUBLIC_SUPABASE_URL is not a valid URL.');
  }
}

if (!key) {
  problems.push('EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY is missing.');
} else if (
  key.startsWith('sb_secret_') ||
  key.includes('service_role') ||
  key.includes('"role":"service_role"')
) {
  problems.push('EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY looks like a secret/service-role key.');
}

if (problems.length > 0) {
  console.error('Release configuration check failed:');
  for (const problem of problems) console.error(`  - ${problem}`);
  console.error(
    '\nSet these variables in the EAS environment for the profile being built ' +
      '(eas env:list --environment production). See docs/PILOT_READINESS.md.',
  );
  process.exit(1);
}

const host = new URL(url).host;
console.log(`Release configuration OK: ${host} (key ${key.slice(0, 8)}...).`);
