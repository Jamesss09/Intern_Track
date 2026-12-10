import { useMemo, useState } from 'react';
import { KeyboardAvoidingView, Platform, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Button, ControlledField } from '@/components/FormField';
import { ScreenHeader } from '@/components/ScreenHeader';
import { SuccessConfirmation } from '@/components/SuccessConfirmation';
import { useSuccessConfirmation } from '@/hooks/useSuccessConfirmation';
import { useTheme } from '@/hooks/useTheme';
import * as authService from '@/services/authService';
import { contentWidth, fontSize, scaledLine, spacing } from '@/constants/theme';

const schema = z.object({
  email: z.string().min(1, 'Email is required').email('Enter a valid email address'),
});

export default function ForgotPasswordScreen() {
  const { colors: c } = useTheme();
  const { confirmation, confirmSuccess, dismissConfirmation } = useSuccessConfirmation();
  const styles = useMemo(() => createStyles(c), [c]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { control, handleSubmit } = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: { email: '' },
    mode: 'onBlur',
  });

  const submit = handleSubmit(async ({ email }) => {
    setBusy(true);
    setError(null);
    try {
      await authService.requestPasswordReset(email);
      confirmSuccess({
        title: 'Check your email',
        message: 'If an account exists for that address, a password reset link is on its way.',
        icon: 'mail-outline',
        onDone: () => router.replace('/(auth)/login'),
      });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not send the reset email.');
    } finally {
      setBusy(false);
    }
  });

  return (
    <View style={styles.flex}>
      <ScreenHeader title="Forgot Password" onBack={() => router.back()} />
      <SuccessConfirmation confirmation={confirmation} onDone={dismissConfirmation} />
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <View style={styles.body}>
          <Text style={styles.caption}>
            Enter your account email. The reset link will open InternTrack so you can choose a
            new password.
          </Text>
          <ControlledField
            control={control}
            name="email"
            label="Email address"
            icon="mail-outline"
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="email"
            keyboardType="email-address"
            textContentType="emailAddress"
            onEdit={() => setError(null)}
          />
          {error ? (
            <Text style={styles.error} accessibilityLiveRegion="polite">
              {error}
            </Text>
          ) : null}
          <Button label="Send reset link" onPress={submit} loading={busy} fullWidth />
        </View>
      </KeyboardAvoidingView>
    </View>
  );
}

const createStyles = (c: ReturnType<typeof useTheme>['colors']) =>
  StyleSheet.create({
    flex: { flex: 1, backgroundColor: c.bg },
    body: { ...contentWidth, padding: spacing.xl, gap: spacing.lg },
    caption: {
      color: c.textMuted,
      fontSize: fontSize.sm,
      lineHeight: scaledLine(fontSize.sm, 1.5),
    },
    error: { color: c.danger, fontSize: fontSize.sm },
  });
