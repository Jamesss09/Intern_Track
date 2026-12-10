/**
 * The single Supabase client used by the mobile app.
 *
 * The session is kept in the platform keystore, not in the SQLite-backed
 * `localStorage` that Supabase uses by default. See `sessionStorage.ts` for the
 * migration path and chunking rules.
 */

import 'expo-sqlite/localStorage/install';

import { AppState, Platform } from 'react-native';
import { createClient } from '@supabase/supabase-js';
import { createSessionStorage, readStoredAuthUserId as readUserId } from './sessionStorage';
import { readSupabaseConfig } from './supabaseConfig';

const config = readSupabaseConfig();
// Keep the SDK's existing key so installed apps retain their saved session.
const storageKey = `sb-${new URL(config.url).hostname.split('.')[0]}-auth-token`;

const sessionStorage = createSessionStorage(storageKey, localStorage);

export const supabase = createClient(config.url, config.publishableKey, {
  auth: {
    storage: sessionStorage,
    storageKey,
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: false,
    flowType: 'pkce',
    // Correlates each email callback with its own stored verifier when a user
    // requests confirmation and recovery emails close together.
    experimental: {
      appendPkceFlowIdToRedirects: true,
    },
  },
});

/**
 * The SDK may need the network to refresh an expired session before getSession
 * can return it. Read only its saved identity for access to the local cache.
 * This does not create a session or make a token available to callers.
 */
export const readStoredAuthUserId = (): string | null => readUserId(storageKey, localStorage);

/*
 * On native, pause the refresh timer while the app is in the background and
 * check the session again when it becomes active. Supabase recommends this to
 * avoid needless timers and refresh-token races while Android suspends the app.
 * Web manages visibility itself.
 */
if (Platform.OS !== 'web') {
  AppState.addEventListener('change', (state) => {
    if (state === 'active') {
      supabase.auth.startAutoRefresh();
    } else {
      supabase.auth.stopAutoRefresh();
    }
  });
}
