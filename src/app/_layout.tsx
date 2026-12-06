// Side effect only. Must be first: it filters a dev warning that Expo Router
// raises from its own initial-URL promise, and the root layout is evaluated
// before that promise settles.
import '@/dev/ignoreUpstreamWarnings';
// Initializes the one Supabase client and its persistent native auth storage.
import '@/lib/supabase';
// Defines the headless task in the global scope before any screen mounts.
import '@/services/backgroundSync';

import { useEffect, useMemo, useState } from 'react';
import { Platform, View } from 'react-native';
import { DarkTheme, DefaultTheme, Stack, ThemeProvider as NavigationThemeProvider } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AppProvider } from '@/context/AppContext';
import { ThemeProvider } from '@/context/ThemeContext';
import { AppErrorBoundary } from '@/components/AppErrorBoundary';
import { ReminderNavigation } from '@/components/ReminderNavigation';
import { StartupScreen } from '@/components/StartupScreen';
import { ThemeRipple } from '@/components/ThemeRipple';
import { useTheme } from '@/hooks/useTheme';
import { useReduceMotion } from '@/hooks/useReduceMotion';
import { fontSize, fontWeight } from '@/constants/theme';

/**
 * A cold launch starts with the branded startup screen for at least this long.
 *
 * The native splash covers the first frames, then `StartupScreen` takes over.
 * Session restoration is usually faster than this, which made the old screen
 * flash for a few hundred milliseconds — too brief to read as a deliberate
 * launch moment. Warm resumes do not remount the root layout, so they are not
 * delayed.
 */
const MIN_SPLASH_MS = 3000;

/**
 * Root layout. Providers only - no auth logic here.
 *
 * The redirect lives in `index.tsx` instead, because a `<Redirect>` during the
 * provider's own render would run before the database has finished opening and
 * bounce the user to the login screen on every cold launch.
 *
 * The navigator sits inside `ThemedStack` so its header colours can read the
 * active theme; `Stack` must not be rendered before the provider resolves.
 */
export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <AppErrorBoundary>
          <AppProvider>
            <ThemedStack />
          </AppProvider>
        </AppErrorBoundary>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}

function ThemedStack() {
  const { colors: c, mode, hydrated } = useTheme();
  const reduceMotion = useReduceMotion();
  const [minimumSplashElapsed, setMinimumSplashElapsed] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setMinimumSplashElapsed(true), MIN_SPLASH_MS);
    return () => clearTimeout(timer);
  }, []);

  const animation = reduceMotion ? 'none' as const : Platform.OS === 'android' ? 'slide_from_right' as const : 'default' as const;
  const navigationTheme = useMemo(() => {
    const base = mode === 'dark' ? DarkTheme : DefaultTheme;
    return {
      ...base,
      colors: { ...base.colors, background: c.bg, card: c.surface, text: c.text, border: c.border, primary: c.primary },
    };
  }, [c, mode]);
  const screenOptions = useMemo(
    () => ({
      animation,
      headerStyle: { backgroundColor: c.bg },
      headerTintColor: c.primary,
      headerTitleStyle: { color: c.text, fontSize: fontSize.lg, fontWeight: fontWeight.bold },
      headerShadowVisible: false,
      contentStyle: { backgroundColor: c.bg },
    }),
    [animation, c],
  );

  if (!hydrated || !minimumSplashElapsed) return <StartupScreen />;

  return (
    <NavigationThemeProvider value={navigationTheme}>
      <View style={{ flex: 1, backgroundColor: c.bg }}>
      <StatusBar style={mode === 'dark' ? 'light' : 'dark'} />
      <Stack screenOptions={screenOptions}>
        <Stack.Screen name="index" options={{ headerShown: false }} />
        <Stack.Screen name="(auth)" options={{ headerShown: false }} />
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="auth/callback" options={{ headerShown: false }} />
        <Stack.Screen name="reset-password" options={{ headerShown: false }} />
        <Stack.Screen name="internship-setup" options={{ headerShown: false }} />
        <Stack.Screen name="change-password" options={{ headerShown: false }} />
        <Stack.Screen name="sync-conflicts" options={{ headerShown: false }} />
        <Stack.Screen name="pilot-diagnostics" options={{ headerShown: false }} />
        <Stack.Screen
          name="add-record"
          options={{ headerShown: false, presentation: 'modal', animation: reduceMotion ? 'none' : 'slide_from_bottom' }}
        />
        <Stack.Screen name="print-records" options={{ headerShown: false }} />
      </Stack>
      {Platform.OS === 'android' || Platform.OS === 'ios' ? <ReminderNavigation /> : null}
      <ThemeRipple reduceMotion={reduceMotion} />
      </View>
    </NavigationThemeProvider>
  );
}
