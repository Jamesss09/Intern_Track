import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, ScrollView, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import type { SyncConflict, SyncConflictResolution } from '@/types';
import { Button } from '@/components/FormField';
import { ScreenHeader } from '@/components/ScreenHeader';
import { useApp } from '@/hooks/useApp';
import { useTheme } from '@/hooks/useTheme';
import * as syncService from '@/services/syncService';
import { contentWidth, fontSize, fontWeight, radius, spacing } from '@/constants/theme';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

const labelFor = (entity: SyncConflict['entity_type']) => ({
  profile: 'Profile',
  internship: 'OJT placement',
  time_record: 'Time record',
  avatar: 'Profile photo',
})[entity];

const detailFor = (conflict: SyncConflict) => {
  try {
    const local = JSON.parse(conflict.local_payload) as Record<string, unknown>;
    if (conflict.entity_type === 'profile') return String(local.full_name || local.username || 'Student profile');
    if (conflict.entity_type === 'internship') {
      return String(local.company_name ?? 'Placement details');
    }
    if (conflict.entity_type === 'time_record') return String(local.date ?? 'Attendance record');
  } catch {
    // The entity label remains enough to let the user choose a version.
  }
  return labelFor(conflict.entity_type);
};

export default function SyncConflictsScreen() {
  const { user } = useApp();
  const { colors: c, elevation } = useTheme();
  const { bottom } = useSafeAreaInsets();
  const styles = useMemo(() => createStyles(c), [c]);
  const [conflicts, setConflicts] = useState<SyncConflict[]>([]);
  const [resolving, setResolving] = useState<number | null>(null);

  const load = useCallback(async () => {
    if (!user) return;
    setConflicts(await syncService.listConflicts(user.id));
  }, [user]);

  useEffect(() => {
    if (!user) return;
    let active = true;
    void syncService.listConflicts(user.id).then((rows) => {
      if (active) setConflicts(rows);
    });
    return () => {
      active = false;
    };
  }, [user]);

  const choose = (conflict: SyncConflict, resolution: SyncConflictResolution) => {
    const local = resolution === 'keep_local';
    Alert.alert(
      local ? 'Keep this device’s version?' : 'Use the account version?',
      local
        ? 'This device’s version will replace the one saved to your account.'
        : 'The version saved to your account will replace the one on this device.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: local ? 'Keep this device' : 'Use account version',
          style: local ? 'default' : 'destructive',
          onPress: () => {
            if (!user) return;
            setResolving(conflict.id);
            void syncService
              .resolveConflict(user.id, conflict.id, resolution)
              .then(load)
              .catch(() => {
                Alert.alert(
                  'Could not save your choice',
                  'Please try again.',
                );
              })
              .finally(() => setResolving(null));
          },
        },
      ],
    );
  };

  return (
    <View style={styles.flex}>
      <ScreenHeader title="Review changes" onBack={() => router.back()} />
      <ScrollView contentContainerStyle={[styles.container, { paddingBottom: bottom + spacing.xxxl }]}>
        <Text style={styles.intro}>
          Both versions are kept until you choose which one to use.
        </Text>
        {conflicts.length === 0 ? (
          <View style={[styles.card, elevation.sm]}>
            <Text style={styles.title}>No changes to review</Text>
          </View>
        ) : (
          conflicts.map((conflict) => (
            <View key={conflict.id} style={[styles.card, elevation.sm]}>
              <Text style={styles.title}>{labelFor(conflict.entity_type)}</Text>
              <Text style={styles.muted}>{detailFor(conflict)}</Text>
              <Text style={styles.muted}>
                This device and your account have different versions.
              </Text>
              <Button
                label="Keep this device"
                onPress={() => choose(conflict, 'keep_local')}
                loading={resolving === conflict.id}
                disabled={resolving !== null}
                fullWidth
              />
              <Button
                label="Use account version"
                onPress={() => choose(conflict, 'keep_remote')}
                disabled={resolving !== null}
                variant="secondary"
                fullWidth
              />
            </View>
          ))
        )}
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
    intro: { color: c.textMuted, fontSize: fontSize.sm },
    card: {
      padding: spacing.lg,
      gap: spacing.md,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      backgroundColor: c.surface,
    },
    title: { color: c.text, fontSize: fontSize.md, fontWeight: fontWeight.semibold },
    muted: { color: c.textMuted, fontSize: fontSize.sm },
  });
