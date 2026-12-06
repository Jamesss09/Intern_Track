import { useEffect, useMemo, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import * as Linking from 'expo-linking';
import { router } from 'expo-router';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { passwordSchema } from '@/utils/passwordSchema';
import { Button, ControlledField } from '@/components/FormField';
import { ScreenHeader } from '@/components/ScreenHeader';
import { SuccessConfirmation } from '@/components/SuccessConfirmation';
import { useSuccessConfirmation } from '@/hooks/useSuccessConfirmation';
import { useTheme } from '@/hooks/useTheme';
import * as authService from '@/services/authService';
import { contentWidth, fontSize, spacing } from '@/constants/theme';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

const schema = z
  .object({
    password: passwordSchema,
    confirmation: z.string().min(1, 'Confirm your new password'),
  })
  .refine((values) => values.password === values.confirmation, {
    path: ['confirmation'],
    message: 'Passwords do not match',
  });

export default function ResetPasswordScreen() {
  const { colors: c } = useTheme();
  const { bottom } = useSafeAreaInsets();
  const { confirmation, confirmSuccess, dismissConfirmation } = useSuccessConfirmation();
  const styles = useMemo(() => createStyles(c), [c]);
  const url = Linking.useLinkingURL();
  const started = useRef(false);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { control, handleSubmit } = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: { password: '', confirmation: '' },
    mode: 'onBlur',
  });

  useEffect(() => {
    if (!url || started.current) return;
    started.current = true;
    void authService
      .completeAuthRedirect(url)
      .then(() => setReady(true))
      .catch((reason) => {
        setError(reason instanceof Error ? reason.message : 'The reset link is invalid.');
      });
  }, [url]);

  const submit = handleSubmit(async ({ password }) => {
    setBusy(true);
    setError(null);
    try {
      await authService.setRecoveredPassword(password);
      confirmSuccess({
        title: 'Password updated',
        message: 'Sign in with your new password.',
        icon: 'lock-closed-outline',
        onDone: () => router.replace('/(auth)/login'),
      });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not update your password.');
    } finally {
      setBusy(false);
    }
  });

  return (
    <View style={styles.flex}>
      <ScreenHeader
        title="Choose New Password"
        onBack={() => router.replace('/(auth)/login')}
      />
      <SuccessConfirmation confirmation={confirmation} onDone={dismissConfirmation} />
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          contentContainerStyle={[styles.body, { paddingBottom: bottom + spacing.xl }]}
          keyboardShouldPersistTaps="handled"
        >
          {!ready && !error ? <Text style={styles.caption}>Verifying your reset link…</Text> : null}
          <ControlledField
            control={control}
            name="password"
            label="New password"
            icon="key-outline"
            secureTextEntry
            autoCapitalize="none"
            autoComplete="new-password"
            hint="At least 8 characters, with a letter and a number."
            onEdit={() => setError(null)}
          />
          <ControlledField
            control={control}
            name="confirmation"
            label="Confirm new password"
            icon="checkmark-circle-outline"
            secureTextEntry
            autoCapitalize="none"
            autoComplete="new-password"
            onEdit={() => setError(null)}
          />
          {error ? (
            <Text style={styles.error} accessibilityLiveRegion="polite">
              {error}
            </Text>
          ) : null}
          <Button
            label="Update Password"
            onPress={submit}
            loading={busy}
            disabled={!ready}
            fullWidth
          />
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}

const createStyles = (c: ReturnType<typeof useTheme>['colors']) =>
  StyleSheet.create({
    flex: { flex: 1, backgroundColor: c.bg },
    body: { ...contentWidth, padding: spacing.xl, gap: spacing.lg },
    caption: { color: c.textMuted, fontSize: fontSize.sm },
    error: { color: c.danger, fontSize: fontSize.sm },
  });
