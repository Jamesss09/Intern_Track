import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, ScrollView, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import type { SyncConflict, SyncConflictResolution } from '@/types';
import { Button } from '@/components/FormField';
import { ScreenHeader } from '@/components/ScreenHeader';
import { useApp } from '@/hooks/useApp';
import { useTheme } from '@/hooks/useTheme';
import * as syncService from '@/services/syncService';
import { formatDateLong, formatTime12h } from '@/utils/dateFormatter';
import { formatHours } from '@/utils/progressCalculator';
import { contentWidth, fontSize, fontWeight, radius, scaledLine, spacing } from '@/constants/theme';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

const labelFor = (entity: SyncConflict['entity_type']) => ({
  profile: 'Profile',
  internship: 'OJT placement',
  time_record: 'Time record',
  avatar: 'Profile photo',
})[entity];

const textOf = (value: unknown) =>
  value === null || value === undefined || value === '' ? 'None' : String(value);

const dateOf = (value: unknown) => {
  if (typeof value !== 'string' || !value) return 'None';
  try {
    return formatDateLong(value);
  } catch {
    return value;
  }
};

const timeOf = (value: unknown) =>
  typeof value === 'string' && value ? formatTime12h(value) : 'None';

const hoursOf = (minutes: unknown) =>
  typeof minutes === 'number' && Number.isFinite(minutes)
    ? `${formatHours(minutes / 60)} hrs`
    : 'None';

interface ComparisonRow {
  label: string;
  value: string;
}

/**
 * The two payloads are what the student is choosing between, so the screen must
 * show them. Rendering the raw JSON would be unreadable on a phone; these are
 * the same fields the form and the PDF use, in the same units.
 */
const comparisonFor = (conflict: SyncConflict, payload: string): ComparisonRow[] => {
  try {
    const value = JSON.parse(payload) as Record<string, unknown>;
    if (conflict.entity_type === 'time_record') {
      return [
        { label: 'Date', value: dateOf(value.date) },
        { label: 'Time in', value: timeOf(value.time_in) },
        { label: 'Time out', value: timeOf(value.time_out) },
        {
          label: 'Break',
          value:
            typeof value.break_minutes === 'number'
              ? `${value.break_minutes} min`
              : 'None',
        },
        { label: 'Hours', value: hoursOf(value.total_minutes) },
        { label: 'Activity', value: textOf(value.notes) },
      ];
    }
    if (conflict.entity_type === 'internship') {
      return [
        { label: 'Company', value: textOf(value.company_name) },
        { label: 'Position', value: textOf(value.position) },
        {
          label: 'Required hours',
          value:
            typeof value.required_hours === 'number'
              ? `${formatHours(value.required_hours)} hrs`
              : 'None',
        },
        { label: 'Start', value: dateOf(value.start_date) },
        { label: 'End', value: dateOf(value.end_date) },
      ];
    }
    if (conflict.entity_type === 'profile') {
      return [
        { label: 'Name', value: textOf(value.full_name) },
        { label: 'Username', value: textOf(value.username) },
        { label: 'Student ID', value: textOf(value.student_id) },
        { label: 'Course', value: textOf(value.course) },
        { label: 'Year level', value: textOf(value.year_level) },
        { label: 'Block', value: textOf(value.block) },
      ];
    }
  } catch {
    // Fall back to the buttons alone; the label still identifies the record.
  }
  return [];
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
              <Text style={styles.muted}>
                This device and your account have different versions. Choose which one to keep.
              </Text>
              {[
                { heading: 'This device', rows: comparisonFor(conflict, conflict.local_payload) },
                { heading: 'Your account', rows: comparisonFor(conflict, conflict.remote_payload) },
              ].map((version) =>
                version.rows.length > 0 ? (
                  <View key={version.heading} style={styles.compareGroup}>
                    <Text style={styles.compareHeading}>{version.heading}</Text>
                    {version.rows.map((row) => (
                      <View key={row.label} style={styles.compareRow}>
                        <Text style={styles.compareLabel}>{row.label}</Text>
                        <Text style={styles.compareValue}>{row.value}</Text>
                      </View>
                    ))}
                  </View>
                ) : null,
              )}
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
    compareGroup: {
      gap: spacing.xs,
      padding: spacing.md,
      borderRadius: radius.md,
      backgroundColor: c.surfaceAlt,
    },
    compareHeading: {
      fontSize: fontSize.xs,
      fontWeight: fontWeight.semibold,
      color: c.textMuted,
      letterSpacing: 0.6,
      textTransform: 'uppercase',
    },
    compareRow: { gap: 1 },
    compareLabel: { fontSize: fontSize.xs, color: c.textSubtle },
    compareValue: {
      fontSize: fontSize.sm,
      color: c.text,
      lineHeight: scaledLine(fontSize.sm, 1.4),
    },
  });
