import { useMemo, useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { router } from 'expo-router';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { passwordSchema } from '@/utils/passwordSchema';
import { useApp } from '@/hooks/useApp';
import { useTheme } from '@/hooks/useTheme';
import { useSuccessConfirmation } from '@/hooks/useSuccessConfirmation';
import { Avatar } from '@/components/Avatar';
import { ScreenHeader } from '@/components/ScreenHeader';
import { Button, ControlledField } from '@/components/FormField';
import { SuccessConfirmation } from '@/components/SuccessConfirmation';
import { contentWidth, fontSize, fontWeight, radius, scaledLine, spacing } from '@/constants/theme';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

const schema = z.object({
  username: z.string().trim().min(2, 'Enter a username').max(40, 'Use 40 characters or fewer'),
  email: z.string().trim().min(1, 'Email is required').email('Enter a valid email address'),
  password: passwordSchema,
});

type RegisterValues = z.infer<typeof schema>;

export default function RegisterScreen() {
  const { register: createAccount, busy, error, clearError } = useApp();
  const { colors: c } = useTheme();
  const { bottom } = useSafeAreaInsets();
  const { confirmation, confirmSuccess, dismissConfirmation } = useSuccessConfirmation();
  const styles = useMemo(() => createStyles(c), [c]);
  const [submitted, setSubmitted] = useState(false);

  const { control, handleSubmit } = useForm<RegisterValues>({
    resolver: zodResolver(schema),
    defaultValues: { username: '', email: '', password: '' },
    mode: 'onBlur',
  });
  const name = useWatch({ control, name: 'username' });

  const onSubmit = handleSubmit(async (values) => {
    setSubmitted(true);
    clearError();
    try {
      const result = await createAccount(values);
      if (result === 'confirmation-required') {
        confirmSuccess({
          title: 'Check your email',
          message: 'Open the confirmation link on this device to finish creating your account.',
          icon: 'mail-outline',
          onDone: () => router.replace('/(auth)/login'),
        });
      }
    } catch {
      // Auth errors are displayed below the form.
    }
  });

  const onEdit = () => { if (submitted) clearError(); };

  return (
    <View style={styles.flex}>
      <ScreenHeader title="Create Account" onBack={() => router.back()} />
      <SuccessConfirmation confirmation={confirmation} onDone={dismissConfirmation} />
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView
          contentContainerStyle={[styles.container, { paddingBottom: bottom + spacing.xxxl }]}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.lead}>
            <Avatar name={name ?? ''} size={72} />
            <Text style={styles.leadText}>Add your school details in Profile after you sign up.</Text>
          </View>
          <ControlledField
            control={control}
            name="username"
            label="Username"
            icon="person-outline"
            placeholder="Choose a display name"
            onEdit={onEdit}
            autoCapitalize="none"
            autoComplete="username"
            textContentType="username"
          />
          <ControlledField
            control={control}
            name="email"
            label="Email"
            icon="mail-outline"
            placeholder="you@example.com"
            onEdit={onEdit}
            autoCapitalize="none"
            keyboardType="email-address"
            autoComplete="email"
            textContentType="emailAddress"
          />
          <ControlledField
            control={control}
            name="password"
            label="Password"
            icon="lock-closed-outline"
            onEdit={onEdit}
            secureTextEntry
            autoCapitalize="none"
            autoComplete="new-password"
            hint="At least 8 characters, with a letter and a number."
          />
          {submitted && error ? (
            <View style={styles.alert} accessibilityLiveRegion="polite">
              <Ionicons name="alert-circle" size={16} color={c.danger} />
              <Text style={styles.alertText}>{error}</Text>
            </View>
          ) : null}
          <Button label="Register" onPress={onSubmit} loading={busy} fullWidth />
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}

const createStyles = (c: ReturnType<typeof useTheme>['colors']) =>
  StyleSheet.create({
    flex: { flex: 1, backgroundColor: c.bg },
    container: { ...contentWidth, padding: spacing.xl, gap: spacing.lg, paddingBottom: spacing.xxxl },
    lead: { alignItems: 'center', gap: spacing.md },
    leadText: {
      fontSize: fontSize.sm,
      color: c.textMuted,
      lineHeight: scaledLine(fontSize.sm, 1.5),
      textAlign: 'center',
    },
    alert: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      backgroundColor: c.dangerSoft,
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.danger,
      padding: spacing.md,
    },
    alertText: { flex: 1, color: c.danger, fontSize: fontSize.sm, fontWeight: fontWeight.medium },
  });
