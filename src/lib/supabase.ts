/**
 * The single Supabase client used by the mobile app.
 *
 * Expo SDK 58 provides a SQLite-backed `localStorage` implementation. Supabase
 * stores its refresh token there, which keeps a user signed in across app
 * launches without introducing a second persistence library.
 */

import 'expo-sqlite/localStorage/install';

import { AppState, Platform } from 'react-native';
import { createClient } from '@supabase/supabase-js';
import { readSupabaseConfig } from './supabaseConfig';

const config = readSupabaseConfig();

export const supabase = createClient(config.url, config.publishableKey, {
  auth: {
    storage: localStorage,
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
