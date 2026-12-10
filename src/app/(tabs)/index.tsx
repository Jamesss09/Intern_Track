import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Link, router, useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useApp } from '@/hooks/useApp';
import { useTheme } from '@/hooks/useTheme';
import { Button } from '@/components/FormField';
import { Avatar } from '@/components/Avatar';
import { resolveAvatarUri } from '@/services/avatarService';
import { EmptyState } from '@/components/EmptyState';
import { ListRow } from '@/components/ListRow';
import { LoadingSkeleton } from '@/components/LoadingSkeleton';
import { ProgressBar } from '@/components/ProgressBar';
import * as timeRecordService from '@/services/timeRecordService';
import type { DailyTotal } from '@/services/timeRecordService';
import { formatHoursHuman } from '@/utils/progressCalculator';
import { formatDateWithWeekday, formatShortDate, formatTimeRange, todayIso } from '@/utils/dateFormatter';
import { firstNameOf } from '@/utils/nameFormatter';
import {
  contentWidth,
  fontSize,
  fontWeight,
  radius,
  scaledLine,
  spacing,
  NUMERIC,
} from '@/constants/theme';
import type { TimeRecord } from '@/types';

/** How many entries "Recent Activity" shows before deferring to the Records tab. */
const RECENT_LIMIT = 4;

export default function DashboardScreen() {
  const { user, internship, summary, refreshSummary, sync, syncNow } = useApp();
  // `user` is non-null for the whole of this screen: `(tabs)/_layout.tsx`
  // redirects to login for anything that is not authenticated, so every `?? ''`
  // below is a type-narrowing fallback rather than a state this screen renders.
  const { colors: c, elevation } = useTheme();
  const { top } = useSafeAreaInsets();
  const styles = useMemo(() => createStyles(c), [c]);

  const [activity, setActivity] = useState<{
    placementId: number; today: DailyTotal | null; todayRecord: TimeRecord | undefined; recent: TimeRecord[];
  } | null>(null);
  const [failedPlacementId, setFailedPlacementId] = useState<number | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const placementId = internship?.id;
  const current = activity?.placementId === placementId ? activity : null;
  const today = current?.today;
  const todayRecord = current?.todayRecord;
  const recent = current?.recent ?? [];
  const loadFailed = failedPlacementId === placementId;
  const restoring = sync.status === 'syncing' && sync.lastSyncedAt === null;
  const backingUp = sync.status === 'syncing' && !restoring;
  const otherChanges = Math.max(0, sync.pending - sync.pendingRecords);

  /**
   * `listByInternship` is already `ORDER BY date DESC, time_in DESC`, so the
   * newest entries are first and slicing is enough — no second query, and no
   * chance of the list and the summary disagreeing about which day is latest.
   */
  const load = useCallback(async () => {
    if (placementId === undefined) return;
    setFailedPlacementId(null);
    try {
      const [days, records] = await Promise.all([
        timeRecordService.getDailyTotals(placementId),
        timeRecordService.listByInternship(placementId),
        refreshSummary(),
      ]);
      const date = todayIso();
      setActivity({
        placementId,
        today: days.find((day) => day.date === date) ?? null,
        todayRecord: records.find((record) => record.date === date),
        recent: records.slice(0, RECENT_LIMIT),
      });
    } catch {
      setFailedPlacementId(placementId);
    }
  }, [placementId, refreshSummary]);

  // `useFocusEffect` rather than `useEffect`, so returning to this tab after
  // logging a day on the modal screen shows the new entry without a pull to
  // refresh.
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  /** A pull can change today's row while this tab is already focused. */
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

  const firstName = user?.username || firstNameOf(user?.full_name ?? '');

  return (
    <ScrollView
      contentContainerStyle={styles.container}
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={c.primary} />
      }
    >
      {/*
        Not `ScreenHeader`. A hero is a different shape from the standard band —
        a greeting at display size, the full name and placement under it, and an
        avatar — and the progress card below has to tuck *under* this one, which
        a fixed-height header component has no way to allow.
      */}
      <View style={[styles.hero, { paddingTop: top + spacing.lg }]}>
        <View style={styles.heroInner}>
          <View style={styles.heroText}>
            <Text style={styles.greeting} numberOfLines={1}>
              {firstName ? `Hi, ${firstName}!` : 'Welcome!'}
            </Text>
            {internship ? (
              <Text style={styles.placement} numberOfLines={1}>
                {internship.company_name}
              </Text>
            ) : null}
          </View>

          {/*
            Read-only here. The Dashboard is not the place to change a profile
            picture, and a second picker entry point on the first screen the
            student sees is a claim the app cannot back up. It only has to *show*
            the one the student set on Profile.
          */}
          <Avatar
            name={user?.username || user?.full_name || ''}
            size={56}
            uri={resolveAvatarUri(user?.avatar_path)}
          />
        </View>
      </View>

      {/*
        One wrapper for everything below the band, so the cap and the inset are
        declared once instead of on each of the three siblings. `contentWidth`
        and a horizontal `margin` cannot coexist — `width: '100%'` plus margins
        overflows the parent — which is why the inset is padding here.
      */}
      <View style={styles.section}>
      {internship && (restoring || backingUp || sync.pendingRecords > 0 || otherChanges > 0 || sync.status === 'error' || sync.sessionExpired) ? (
        <View style={[styles.syncBanner, elevation.sm]}>
          <Text style={styles.syncText}>
            {sync.sessionExpired
              ? 'Your session expired. Sign in again to back up your changes.'
              : restoring
                ? 'Restoring your saved days...'
                : backingUp
                  ? 'Backing up your changes...'
                  : sync.pendingRecords > 0
                    ? `${sync.pendingRecords} ${sync.pendingRecords === 1 ? 'logged day is' : 'logged days are'} not backed up yet.`
                    : otherChanges > 0
                      ? `${otherChanges} ${otherChanges === 1 ? 'other change is' : 'other changes are'} still backing up.`
                      : 'Some changes could not be backed up yet.'}
          </Text>
          {!restoring && !backingUp ? (
            <Text
              style={styles.syncAction}
              onPress={() => void syncNow()}
              accessibilityRole="button"
              accessibilityLabel="Sync now"
            >
              Sync now
            </Text>
          ) : null}
        </View>
      ) : null}
      {!internship ? (
        <View style={styles.body}>
          <EmptyState
            title="Set up your OJT first"
            message="Add your company, position and required hours, then start logging days."
            action={
              <Link href="/internship-setup" asChild>
                <Button label="Add OJT details" onPress={() => {}} />
              </Link>
            }
          />
        </View>
      ) : !current || !summary ? (
        <View style={styles.body}>
          {loadFailed ? (
            <EmptyState title="Could not load your hours" message="Try loading the dashboard again."
              action={<Button label="Try again" onPress={() => void onRefresh()} />} />
          ) : <LoadingSkeleton label="Loading dashboard" />}
        </View>
      ) : (
        <>
          <View style={[styles.card, styles.todayCard, elevation.sm]}>
            <View style={styles.todayLead}>
              <Text style={styles.cardKicker}>Today</Text>
              <Text style={styles.todayDate}>{formatDateWithWeekday(todayIso())}</Text>
              <Text style={styles.todayKey}>
                {today ? formatHoursHuman(today.total_hours) : '—'}
              </Text>
              <Text style={styles.muted}>
                {today ? 'logged today' : 'Nothing logged yet today'}
              </Text>
            </View>
            {restoring ? (
              <Button label="Restoring your days..." onPress={() => {}} disabled fullWidth />
            ) : (
              <Link href={todayRecord ? { pathname: '/add-record', params: { id: String(todayRecord.id) } } : '/add-record'} asChild>
                <Button label={todayRecord ? 'Edit Today’s Log' : 'Log a Day'} onPress={() => {}} fullWidth />
              </Link>
            )}
          </View>

          <View style={[styles.card, styles.mainCard, elevation.sm]}>
            <View style={styles.progressHeader}>
              <Text style={styles.cardKicker}>OJT hours</Text>
              <Text style={styles.percent}>{summary.percent.toFixed(0)}%</Text>
            </View>
            {/* The number a student opens the app to see is what is left. */}
            <View style={styles.balanceRow}>
              <Text style={[styles.balance, summary.isComplete && styles.balanceDone]}>
                {summary.isComplete ? 'Goal met' : formatHoursHuman(summary.remaining)}
              </Text>
              <Text style={styles.balanceLabel}>
                {summary.isComplete
                  ? 'All required hours completed'
                  : `left of ${formatHoursHuman(summary.required)}`}
              </Text>
            </View>
            <ProgressBar progress={summary.percent} height={10} showLabel={false} />
            <View style={styles.metrics}>
              {([
                ['Completed', summary.completed],
                ['Logged days', summary.dayCount],
              ] as const).map(([label, value]) => (
                <View key={label} style={styles.metric}>
                  <Text style={styles.metricValue}>
                    {label === 'Logged days' ? String(value) : formatHoursHuman(value)}
                  </Text>
                  <Text style={styles.muted}>{label}</Text>
                </View>
              ))}
            </View>
          </View>

          <View style={[styles.card, elevation.sm]}>
            <View style={styles.activityHeader}>
              <Text style={styles.cardTitle}>Recent Activity</Text>
            </View>

            {recent.length === 0 ? (
              <Text style={styles.activityEmpty}>
                Your logged days will appear here.
              </Text>
            ) : (
              recent.map((record, index) => (
                <View key={record.id}>
                  {index > 0 ? <View style={styles.hairline} /> : null}
                  <ListRow
                    icon="time-outline"
                    label={`${formatShortDate(record.date)} · ${formatTimeRange(
                      record.time_in,
                      record.time_out,
                    )}`}
                    value={formatHoursHuman(record.total_hours)}
                    onPress={() => router.push({ pathname: '/add-record', params: { id: String(record.id) } })}
                  />
                </View>
              ))
            )}
            {recent.length > 0 ? (
              <Link href="/records" asChild>
                <Button label="View all records" onPress={() => {}} variant="ghost" fullWidth />
              </Link>
            ) : null}
          </View>
        </>
      )}
      </View>
    </ScrollView>
  );
}

const createStyles = (c: ReturnType<typeof useTheme>['colors']) =>
  StyleSheet.create({
    /**
     * No `gap` and no horizontal padding: the hero is full-bleed and the cards
     * are inset by `section` below.
     *
     * Deliberately not width-capped. The navy has to stay a band edge to edge
     * or it stops reading as one, and it would no longer line up with the
     * `ScreenHeader` band above it. `heroInner` centres the column *inside*
     * the band; `section` caps everything under it to the same column.
     */
    container: { paddingBottom: spacing.xxxl },
    /** The width cap for the whole screen: one declaration, three children. */
    section: { ...contentWidth, paddingHorizontal: spacing.lg },
    body: { paddingVertical: spacing.lg },

    hero: {
      backgroundColor: c.bg,
      paddingBottom: spacing.xl,
    },
    heroInner: {
      ...contentWidth,
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.md,
      paddingHorizontal: spacing.lg,
    },
    heroText: { flex: 1, gap: 2 },
    /**
     * The display line, and the one that carries the user's name now.
     *
     * It was `sm` when it read only "Hello," with the name beside it at display
     * size; the name moved into this line, so the weight moved with it. Sizing
     * matters more than usual here — this is the only place the app greets the
     * user by name, and it is the first thing on the first screen.
     *
     * `numberOfLines={1}` on the element. A long name at display size will
     * truncate with an ellipsis, which is better than wrapping into a third hero
     * line and pushing the progress card down the screen.
     */
    greeting: {
      fontSize: fontSize.display,
      fontWeight: fontWeight.bold,
      color: c.text,
      lineHeight: scaledLine(fontSize.display, 1.1),
    },
    placement: {
      fontSize: fontSize.sm,
      color: c.textMuted,
    },

    card: {
      backgroundColor: c.surface,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      padding: spacing.lg,
    },
    mainCard: {
      marginBottom: spacing.lg,
      gap: spacing.md,
      borderRadius: radius.xl,
      padding: spacing.xl,
    },
    todayCard: {
      marginBottom: spacing.lg,
      gap: spacing.lg,
      borderRadius: radius.xl,
      padding: spacing.xl,
      borderLeftWidth: 3,
      borderLeftColor: c.accent,
    },
    todayLead: { gap: spacing.xs },
    cardKicker: {
      fontSize: fontSize.xs,
      fontWeight: fontWeight.semibold,
      color: c.textMuted,
      letterSpacing: 0.6,
      textTransform: 'uppercase',
    },
    todayDate: { fontSize: fontSize.sm, color: c.textMuted },
    todayKey: {
      ...NUMERIC,
      fontSize: fontSize.display,
      fontWeight: fontWeight.bold,
      color: c.text,
      lineHeight: scaledLine(fontSize.display, 1.1),
    },
    cardTitle: {
      flex: 1,
      fontSize: fontSize.md,
      fontWeight: fontWeight.semibold,
      color: c.text,
    },
    progressHeader: {
      flexDirection: 'row',
      alignItems: 'baseline',
      justifyContent: 'space-between',
      gap: spacing.md,
    },
    percent: {
      ...NUMERIC,
      fontSize: fontSize.lg,
      fontWeight: fontWeight.bold,
      color: c.primary,
    },
    balanceRow: { gap: spacing.xs },
    balance: {
      ...NUMERIC,
      fontSize: fontSize.display,
      fontWeight: fontWeight.bold,
      color: c.text,
      lineHeight: scaledLine(fontSize.display, 1.1),
    },
    balanceDone: { fontSize: fontSize.xxl, color: c.success },
    balanceLabel: { fontSize: fontSize.sm, color: c.textMuted },

    muted: { fontSize: fontSize.sm, color: c.textMuted, flexShrink: 1 },
    metrics: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
    metric: { flexBasis: 68, flexGrow: 1, gap: spacing.xs },
    metricValue: {
      ...NUMERIC,
      fontSize: fontSize.lg,
      color: c.text,
      fontWeight: fontWeight.bold,
    },

    activityHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      marginBottom: spacing.xs,
    },
    hairline: {
      height: StyleSheet.hairlineWidth,
      backgroundColor: c.border,
    },
    activityEmpty: {
      fontSize: fontSize.sm,
      color: c.textMuted,
      lineHeight: scaledLine(fontSize.sm, 1.45),
      paddingVertical: spacing.sm,
    },

    /**
     * The backup state belongs at the top of the body, not in a toast: it stays
     * visible for as long as the condition is true, including after a restart.
     */
    syncBanner: {
      marginTop: spacing.lg,
      marginBottom: spacing.lg,
      padding: spacing.md,
      gap: spacing.xs,
      borderRadius: radius.md,
      backgroundColor: c.warningSoft,
    },
    syncText: {
      fontSize: fontSize.sm,
      color: c.warning,
      lineHeight: scaledLine(fontSize.sm, 1.45),
    },
    syncAction: {
      fontSize: fontSize.sm,
      fontWeight: fontWeight.semibold,
      color: c.warning,
    },
  });
