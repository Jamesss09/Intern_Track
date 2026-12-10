import { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Link, useFocusEffect } from 'expo-router';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useApp } from '@/hooks/useApp';
import { useTheme } from '@/hooks/useTheme';
import { Button } from '@/components/FormField';
import { EmptyState } from '@/components/EmptyState';
import { LoadingSkeleton } from '@/components/LoadingSkeleton';
import { ActivityCalendar } from '@/components/ActivityCalendar';
import { ProgressBar } from '@/components/ProgressBar';
import { ScreenHeader } from '@/components/ScreenHeader';
import { StatCard } from '@/components/StatCard';
import * as timeRecordService from '@/services/timeRecordService';
import type { DailyTotal } from '@/services/timeRecordService';
import type { TimeRecord } from '@/types';
import { formatHoursHuman } from '@/utils/progressCalculator';
import { formatDateWithWeekday, shiftIso, todayIso } from '@/utils/dateFormatter';
import { contentWidth, fontSize, fontWeight, radius, scaledLine, spacing, NUMERIC } from '@/constants/theme';

/** Longest run of consecutive logged days ending at today or yesterday. */
const currentStreak = (days: DailyTotal[]): number => {
  if (days.length === 0) return 0;

  const today = todayIso();
  const newest = days[0].date;

  // Yesterday still counts: a streak is not broken at midnight, it is broken
  // once a whole day has been missed.
  if (newest !== today && newest !== shiftIso(today, -1)) return 0;

  // `getDailyTotals` is newest-first, so the run is contiguous from index 0.
  let streak = 1;
  for (let i = 1; i < days.length; i += 1) {
    if (shiftIso(days[i - 1].date, -1) === days[i].date) streak += 1;
    else break;
  }

  return streak;
};

export default function ProgressScreen() {
  const { internship, summary, refreshSummary, sync } = useApp();
  const { colors: c, elevation } = useTheme();
  const styles = useMemo(() => createStyles(c), [c]);

  const [loaded, setLoaded] = useState<{
    placementId: number;
    days: DailyTotal[];
    records: TimeRecord[];
  } | null>(null);
  const [failedPlacementId, setFailedPlacementId] = useState<number | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const placementId = internship?.id;
  const daily = loaded && loaded.placementId === placementId ? loaded.days : null;
  const records = loaded && loaded.placementId === placementId ? loaded.records : null;

  const load = useCallback(async () => {
    if (placementId === undefined) return;
    setFailedPlacementId(null);
    try {
      const [days, placementRecords] = await Promise.all([
        timeRecordService.getDailyTotals(placementId),
        timeRecordService.listByInternship(placementId),
        refreshSummary(),
      ]);
      setLoaded({ placementId, days, records: placementRecords });
    } catch {
      setFailedPlacementId(placementId);
    }
  }, [placementId, refreshSummary]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  /** A pull can restore days while this tab is already focused. */
  useEffect(() => {
    if (!sync.lastSyncedAt) return;
    // Deferred so the focus effect finishes before this triggers a reload.
    const timer = setTimeout(() => void load(), 0);
    return () => clearTimeout(timer);
  }, [sync.lastSyncedAt, load]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await load();
    } finally {
      setRefreshing(false);
    }
  }, [load]);

  if (!internship) {
    return (
      <View style={styles.flex}>
        <ScreenHeader title="Progress" />
        <View style={styles.container}>
          <EmptyState
            title="Nothing to measure yet"
            message="Set up your OJT and log some days to see your progress."
            action={
              <Link href="/internship-setup" asChild>
                <Button label="Add OJT details" onPress={() => {}} />
              </Link>
            }
          />
        </View>
      </View>
    );
  }

  if (!daily || !records || !summary) {
    return (
      <View style={styles.flex}>
        <ScreenHeader title="Progress" subtitle={internship.company_name} />
        <View style={styles.container}>
          {failedPlacementId === placementId ? (
            <EmptyState title="Could not load progress" message="Try loading your logged hours again."
              action={<Button label="Try again" onPress={() => void onRefresh()} />} />
          ) : <LoadingSkeleton label="Loading progress" />}
        </View>
      </View>
    );
  }

  /**
   * Average over days actually logged, not calendar days elapsed. Dividing by
   * elapsed days is the kind of number that makes a student feel behind when
   * they are exactly on schedule.
   */
  const average = daily.length ? summary.completed / daily.length : 0;
  const best = daily.reduce((max, day) => Math.max(max, day.total_hours), 0);
  const streak = currentStreak(daily);

  return (
    <View style={styles.flex}>
      <ScreenHeader title="Progress" subtitle={internship.company_name} />

      <ScrollView
        contentContainerStyle={styles.container}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={c.primary} />
        }
      >
        {/*
          The Dashboard answers "how much is left"; this screen answers "how am
          I pacing". The percentage and the completed/required pair lead here,
          and the stat cards below carry the streak, the average, and the
          calendar that explain the number.
        */}
        <View style={[styles.card, elevation.sm]}>
          <Text style={styles.kicker}>OJT progress</Text>
          <View style={styles.progressLead}>
            <Text style={[styles.percentDisplay, summary.isComplete && styles.percentDone]}>
              {summary.percent.toFixed(0)}%
            </Text>
            <View style={styles.progressCount}>
              <Text style={styles.progressCompleted}>
                {formatHoursHuman(summary.completed)}
              </Text>
              <Text style={styles.progressOf}>
                {`of ${formatHoursHuman(summary.required)}`}
              </Text>
            </View>
          </View>

          <ProgressBar progress={summary.percent} height={12} showLabel={false} />

          <Text style={styles.ledger}>
            {summary.isComplete
              ? 'All required hours are complete.'
              : `${formatHoursHuman(summary.remaining)} left to complete your OJT.`}
          </Text>
        </View>

        {summary.isComplete ? (
          <View style={[styles.complete, elevation.sm]}>
            <View style={styles.completeHeader}>
              <Ionicons name="ribbon-outline" size={20} color={c.success} />
              <Text style={styles.completeTitle}>Requirement met</Text>
            </View>
            <Text style={styles.completeText}>
              You have completed your required OJT hours. Open Records to export a copy for your
              supervisor to sign.
            </Text>
          </View>
        ) : null}

        <View style={styles.grid}>
          <StatCard label="Days logged" value={String(summary.dayCount)} />
          <StatCard
            label="Average per day"
            value={formatHoursHuman(average)}
            hint={daily.length ? 'Across days logged' : undefined}
          />
          <StatCard
            label="Current streak"
            value={streak === 1 ? '1 day' : `${streak} days`}
            hint={streak > 0 ? 'Consecutive days logged' : 'Log today to start one'}
          />
          <StatCard
            label="Best day"
            value={daily.length ? formatHoursHuman(best) : '—'}
            hint={daily.length ? 'Your longest single day' : undefined}
          />
        </View>

        <View style={[styles.card, elevation.sm]}>
          <Text style={styles.cardTitle}>Activity calendar</Text>
          <ActivityCalendar days={daily} records={records} />
        </View>

        <View style={[styles.card, elevation.sm]}>
          <View style={styles.cardHeader}>
            <Text style={styles.cardTitle}>Recent days</Text>
            {daily.length > 10 ? (
              <Text style={styles.cardMeta}>Showing 10 of {daily.length}</Text>
            ) : null}
          </View>

          {daily.length === 0 ? (
            <Text style={styles.empty}>No days logged yet.</Text>
          ) : (
            daily.slice(0, 10).map((day, i) => (
              <View
                key={day.date}
                style={[styles.row, i > 0 && styles.rowDivided]}
                accessibilityLabel={`${formatDateWithWeekday(day.date)}, ${formatHoursHuman(day.total_hours)}`}
              >
                <Text style={styles.rowDate}>{formatDateWithWeekday(day.date)}</Text>
                <Text style={styles.rowHours}>{formatHoursHuman(day.total_hours)}</Text>
              </View>
            ))
          )}
        </View>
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
      gap: spacing.lg,
      paddingBottom: spacing.xxxl,
    },

    card: {
      backgroundColor: c.surface,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      padding: spacing.lg,
      gap: spacing.md,
    },
    cardHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.md,
    },
    cardTitle: {
      flex: 1,
      fontSize: fontSize.md,
      fontWeight: fontWeight.semibold,
      color: c.text,
    },
    cardMeta: {
      ...NUMERIC,
      fontSize: fontSize.xs,
      // `textMuted`, not `textSubtle` — see the `textSubtle` note in UI-3.
      color: c.textMuted,
    },

    kicker: {
      fontSize: fontSize.xs,
      fontWeight: fontWeight.semibold,
      color: c.textMuted,
      letterSpacing: 0.6,
      textTransform: 'uppercase',
    },
    progressLead: {
      flexDirection: 'row',
      alignItems: 'flex-end',
      justifyContent: 'space-between',
      gap: spacing.md,
    },
    percentDisplay: {
      ...NUMERIC,
      fontSize: fontSize.display,
      fontWeight: fontWeight.bold,
      color: c.text,
      lineHeight: scaledLine(fontSize.display, 1.05),
    },
    percentDone: { color: c.success },
    progressCount: { alignItems: 'flex-end', gap: 2, paddingBottom: spacing.xs },
    progressCompleted: {
      ...NUMERIC,
      fontSize: fontSize.lg,
      fontWeight: fontWeight.bold,
      color: c.primary,
    },
    progressOf: { fontSize: fontSize.sm, color: c.textMuted },

    ledger: {
      fontSize: fontSize.sm,
      color: c.textMuted,
      lineHeight: scaledLine(fontSize.sm, 1.45),
    },

    complete: {
      backgroundColor: c.successSoft,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.success,
      padding: spacing.lg,
      gap: spacing.md,
    },
    completeHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
    },
    completeTitle: {
      fontSize: fontSize.md,
      fontWeight: fontWeight.bold,
      color: c.success,
    },
    completeText: {
      fontSize: fontSize.md,
      color: c.text,
      lineHeight: scaledLine(fontSize.md, 1.5),
    },

    grid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md },

    row: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      paddingVertical: spacing.sm,
      gap: spacing.md,
    },
    rowDivided: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: c.border,
    },
    rowDate: {
      flex: 1,
      fontSize: fontSize.sm,
      color: c.text,
    },
    rowHours: {
      ...NUMERIC,
      fontSize: fontSize.sm,
      fontWeight: fontWeight.bold,
      color: c.primary,
    },
    empty: {
      fontSize: fontSize.sm,
      color: c.textMuted,
    },
  });
