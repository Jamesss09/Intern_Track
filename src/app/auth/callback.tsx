import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import * as Linking from 'expo-linking';
import { router } from 'expo-router';
import { useApp } from '@/hooks/useApp';
import { useTheme } from '@/hooks/useTheme';
import * as authService from '@/services/authService';
import { fontSize, scaledLine, spacing } from '@/constants/theme';

export default function AuthCallbackScreen() {
  const { status } = useApp();
  const { colors: c } = useTheme();
  const styles = useMemo(() => createStyles(c), [c]);
  const url = Linking.useLinkingURL();
  const started = useRef(false);
  const [verified, setVerified] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!url || started.current) return;
    started.current = true;

    void authService
      .completeAuthRedirect(url)
      .then(() => setVerified(true))
      .catch((reason) => {
        setError(
          reason instanceof Error ? reason.message : 'The confirmation link is invalid.',
        );
      });
  }, [url]);

  useEffect(() => {
    if (verified && status === 'authenticated') router.replace('/');
  }, [status, verified]);

  return (
    <View style={styles.body}>
      {error ? (
        <>
          <Text style={styles.error} accessibilityLiveRegion="polite">
            {error}
          </Text>
          <Text style={styles.caption}>Return to InternTrack and request a new email.</Text>
        </>
      ) : (
        <>
          <ActivityIndicator color={c.primary} />
          <Text style={styles.title}>
            {verified ? 'Loading your account…' : 'Confirming your email…'}
          </Text>
        </>
      )}
    </View>
  );
}

const createStyles = (c: ReturnType<typeof useTheme>['colors']) =>
  StyleSheet.create({
    body: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      gap: spacing.md,
      padding: spacing.xl,
      backgroundColor: c.bg,
    },
    title: { color: c.text, fontSize: fontSize.md },
    error: { color: c.danger, fontSize: fontSize.md, textAlign: 'center' },
    caption: {
      color: c.textMuted,
      fontSize: fontSize.sm,
      lineHeight: scaledLine(fontSize.sm, 1.5),
      textAlign: 'center',
    },
  });
