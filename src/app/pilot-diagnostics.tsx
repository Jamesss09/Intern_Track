import { useEffect, useMemo, useState } from 'react';
import { Alert, ScrollView, Share, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { Button } from '@/components/FormField';
import { ListRow } from '@/components/ListRow';
import { ScreenHeader } from '@/components/ScreenHeader';
import { useApp } from '@/hooks/useApp';
import { useTheme } from '@/hooks/useTheme';
import {
  buildPilotDiagnostics,
  type PilotDiagnostics,
} from '@/services/diagnosticsService';
import { contentWidth, fontSize, radius, spacing } from '@/constants/theme';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

export default function PilotDiagnosticsScreen() {
  const { user, sync, syncNow } = useApp();
  const { colors: c, elevation } = useTheme();
  const { bottom } = useSafeAreaInsets();
  const styles = useMemo(() => createStyles(c), [c]);
  const [diagnostics, setDiagnostics] = useState<PilotDiagnostics | null>(null);

  useEffect(() => {
    if (!user) return;
    let active = true;
    void buildPilotDiagnostics(user, sync).then((result) => {
      if (active) setDiagnostics(result);
    });
    return () => {
      active = false;
    };
  }, [sync, user]);

  const share = async () => {
    if (!diagnostics) return;
    try {
      await Share.share({
        title: 'InternTrack pilot diagnostics',
        message: diagnostics.report,
      });
    } catch {
      Alert.alert('Could not share diagnostics', 'Try again or take a screenshot of this page.');
    }
  };

  return (
    <View style={styles.flex}>
      <ScreenHeader title="Pilot diagnostics" onBack={() => router.back()} />
      <ScrollView contentContainerStyle={[styles.container, { paddingBottom: bottom + spacing.xxxl }]}>
        <Text style={styles.intro}>
          This report contains app and synchronization health only. It excludes your name, email,
          account ID, profile photo, companies, notes, and attendance records.
        </Text>
        <View style={[styles.card, elevation.sm]}>
          {diagnostics?.rows.map((row) => (
            <ListRow key={row.label} icon="pulse-outline" label={row.label} value={row.value} />
          ))}
          {!diagnostics ? <Text style={styles.muted}>Preparing diagnostics…</Text> : null}
        </View>
        <Button
          label="Run sync check"
          onPress={() => void syncNow()}
          loading={sync.status === 'syncing'}
          fullWidth
        />
        <Button
          label="Share diagnostic report"
          onPress={() => void share()}
          disabled={!diagnostics}
          variant="secondary"
          fullWidth
        />
      </ScrollView>
    </View>
  );
}

const createStyles = (c: ReturnType<typeof useTheme>['colors']) =>
  StyleSheet.create({
    flex: { flex: 1, backgroundColor: c.bg },
    container: {
      ...contentWidth,
      padding: spacing.lg,
      paddingBottom: spacing.xxxl,
      gap: spacing.lg,
    },
    intro: { color: c.textMuted, fontSize: fontSize.sm, lineHeight: 21 },
    muted: { color: c.textMuted, fontSize: fontSize.sm },
    card: {
      padding: spacing.lg,
      gap: spacing.xs,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      backgroundColor: c.surface,
    },
  });
