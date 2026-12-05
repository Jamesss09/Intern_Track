import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Link, router, useIsFocused, useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { BottomSheet } from '@/components/BottomSheet';
import { Button } from '@/components/FormField';
import { EmptyState } from '@/components/EmptyState';
import { ListRow } from '@/components/ListRow';
import { ScreenHeader } from '@/components/ScreenHeader';
import { useApp } from '@/hooks/useApp';
import { useTheme } from '@/hooks/useTheme';
import { getDatabase } from '@/database/database';
import { listInternships } from '@/services/internshipService';
import * as pdfService from '@/services/pdfService';
import { listByInternship } from '@/services/timeRecordService';
import type { Internship, TimeRecord, User } from '@/types';
import { formatDateLong, formatMonthName, monthLabel, shiftMonthIso, todayIso } from '@/utils/dateFormatter';
import { formatHours, summarize } from '@/utils/progressCalculator';
import { formatDuration } from '@/utils/timeCalculator';
import { courseBlock } from '@/utils/tmcFormTemplate';
import {
  RECORD_PDF_FORMAT_COPY,
  resolveRecordPdfMonth,
  resolveRecordPdfSelection,
  type RecordPdfFormat,
} from '@/utils/pdfFormat';
import { contentWidth, fontSize, fontWeight, radius, spacing, HIT_SIZE } from '@/constants/theme';

type Action = 'generate' | 'save' | 'print';
type Load<T> = { data: T } | { error: true } | null;

const formats: RecordPdfFormat[] = ['tmc', 'detail'];
const dayLabel = (count: number) => `${count} ${count === 1 ? 'day' : 'days'}`;

export default function PrintRecordsScreen() {
  const { user, status, internship: activePlacement, sync } = useApp();
  const params = useLocalSearchParams<{ placementId?: string; month?: string }>();
  const requestedPlacementId = Number(params.placementId);
  const requestedMonth = typeof params.month === 'string' && /^\d{4}-(0[1-9]|1[0-2])-01$/.test(params.month)
    ? params.month
    : null;
  const focused = useIsFocused();
  const { colors, elevation } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const userId = user?.id;
  const activePlacementId = activePlacement?.id;
  const { lastSyncedAt } = sync;
  const [load, setLoad] = useState<Load<{ userId: number; placements: Internship[] }>>(null);
  const [retry, setRetry] = useState(0);
  const [placementId, setPlacementId] = useState<number | null>(null);
  const [placementPickerOpen, setPlacementPickerOpen] = useState(false);
  const [busy, setBusy] = useState<Action | null>(null);

  useEffect(() => {
    if (!focused || userId === undefined) return;
    let active = true;
    void listInternships(userId).then(
      (placements) => { if (active) setLoad({ data: { userId, placements } }); },
      () => { if (active) setLoad({ error: true }); },
    );
    return () => { active = false; };
  }, [focused, userId, activePlacementId, lastSyncedAt, retry]);

  const placements = load && 'data' in load && load.data.userId === userId
    ? load.data.placements
    : null;
  const loadFailed = load && 'error' in load;
  const placement = placements?.find((item) => item.id === (placementId ?? requestedPlacementId)) ?? placements?.[0];

  return (
    <View style={styles.flex}>
      <ScreenHeader title="Print / Save OJT" onBack={() => router.back()} />
      <ScrollView contentContainerStyle={styles.container}>
        {status === 'loading' || (user && !placements && !loadFailed) ? (
          <ActivityIndicator color={colors.primary} accessibilityLabel="Loading placements" />
        ) : !user ? (
          <EmptyState title="Sign in to export" message="Open your account to see the records saved on this device." />
        ) : loadFailed ? (
          <EmptyState
            title="Could not load placements"
            message="InternTrack couldn't read your saved OJT details."
            action={<Button label="Try again" onPress={() => { setLoad(null); setRetry((value) => value + 1); }} />}
          />
        ) : placement ? (
          <>
            <View style={[styles.card, elevation.sm]}>
              <ListRow
                icon="business-outline"
                label={placements && placements.length > 1 ? 'Choose OJT placement' : 'OJT placement'}
                value={placement.company_name}
                onPress={!busy && placements && placements.length > 1 ? () => setPlacementPickerOpen(true) : undefined}
              />
              <Text style={styles.muted}>
                {placement.is_active ? 'Current placement' : 'Past placement'} · {formatDateLong(placement.start_date)}
              </Text>
            </View>
            <PlacementExport
              key={placement.id}
              user={user}
              placement={placement}
              initialMonth={placementId === null && placement.id === requestedPlacementId ? requestedMonth : null}
              lastSyncedAt={lastSyncedAt}
              busy={busy}
              setBusy={setBusy}
            />
          </>
        ) : (
          <EmptyState
            title="No OJT placement yet"
            message="Add your OJT details before exporting attendance."
            action={
              <Link href="/internship-setup" asChild>
                <Button label="Add OJT Details" onPress={() => {}} />
              </Link>
            }
          />
        )}
      </ScrollView>
      <BottomSheet visible={placementPickerOpen} onClose={() => setPlacementPickerOpen(false)} title="OJT placements">
        {placements?.map((item) => (
          <ListRow
            key={item.id}
            icon={item.id === placement?.id ? 'checkmark-circle-outline' : 'business-outline'}
            label={item.company_name}
            value={`${item.is_active ? 'Current' : 'Past'} · ${formatDateLong(item.start_date)}`}
            onPress={() => {
              setPlacementId(item.id);
              setPlacementPickerOpen(false);
            }}
          />
        ))}
      </BottomSheet>
    </View>
  );
}

function PlacementExport({ user, placement, initialMonth, lastSyncedAt, busy, setBusy }: {
  user: User;
  placement: Internship;
  initialMonth: string | null;
  lastSyncedAt: string | null;
  busy: Action | null;
  setBusy: (action: Action | null) => void;
}) {
  const focused = useIsFocused();
  const { colors, elevation } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const { id: placementId } = placement;
  const [load, setLoad] = useState<Load<TimeRecord[]>>(null);
  const [retry, setRetry] = useState(0);
  const [format, setFormat] = useState<RecordPdfFormat>('tmc');
  const [chosenMonth, setChosenMonth] = useState(initialMonth);
  const [picker, setPicker] = useState<'months' | 'attendance' | null>(null);
  const exporting = useRef(false);
  const [generatePdf] = useState(pdfService.createRecordPdfGenerator);
  const [result, setResult] = useState<{
    records: TimeRecord[];
    documentKey: string;
    pages: number;
    count: number;
    minutes: number;
  } | null>(null);

  useEffect(() => {
    if (focused && format === 'tmc') pdfService.preloadOfficialTemplate();
  }, [focused, format]);

  useEffect(() => {
    if (!focused) return;
    let active = true;
    void listByInternship(placementId).then(
      (records) => {
        if (!active) return;
        setLoad({ data: records });
        setResult(null);
      },
      () => { if (active) setLoad({ error: true }); },
    );
    return () => { active = false; };
  }, [focused, placementId, lastSyncedAt, retry]);

  const records = load && 'data' in load ? load.data : null;
  const months = useMemo(() => {
    // listByInternship orders dates newest first, so the first month is the
    // most recent with attendance, even if it is before the placement dates.
    const grouped = new Map<string, TimeRecord[]>();
    for (const record of records ?? []) {
      const key = `${record.date.slice(0, 7)}-01`;
      const rows = grouped.get(key);
      if (rows) rows.push(record);
      else grouped.set(key, [record]);
    }
    return grouped;
  }, [records]);
  const monthKeys = [...months.keys()];
  const { month, firstMonth, lastMonth } = resolveRecordPdfMonth(
    placement.start_date,
    todayIso(),
    monthKeys,
    chosenMonth,
  );
  const included = format === 'tmc' ? months.get(month) ?? [] : records ?? [];
  const minutes = included.reduce((total, record) => total + record.total_minutes, 0);
  const days = new Set(included.map((record) => record.date)).size;
  const summary = summarize(placement.required_hours, minutes, days);
  const document = resolveRecordPdfSelection(format, month);
  const documentKey = format === 'tmc' ? month : format;
  const ready = result?.records === records && result.documentKey === documentKey ? result : null;
  const emptyMonth = format === 'tmc' && included.length === 0 && months.size > 0;
  const copy = RECORD_PDF_FORMAT_COPY[format];
  const previousMonth = shiftMonthIso(month, -1);
  const nextMonth = shiftMonthIso(month, 1);

  const selectMonth = (value: string) => {
    setChosenMonth(value);
    setResult(null);
    setPicker(null);
  };

  const exportDocument = async (action: Action) => {
    if (!records || !document || emptyMonth || busy || exporting.current) return;
    exporting.current = true;
    setBusy(action);
    try {
      const generated = await generatePdf(await getDatabase(), user.id, placementId, document);
      setResult({
        records,
        documentKey,
        pages: generated.numberOfPages,
        count: generated.recordCount,
        minutes: generated.totalMinutes,
      });

      if (action === 'print') {
        await pdfService.printPdf(generated);
      } else if (action === 'save') {
        const outcome = await pdfService.savePdf(generated.base64, generated.fileName);
        if (outcome.status === 'saved') {
          const { name, location } = outcome.file;
          Alert.alert('PDF saved', `${name}\n\n${location}`);
        }
      }
    } catch (error) {
      if (error instanceof pdfService.TmcMonthEmptyError) {
        setChosenMonth(month);
        setLoad(null);
        setRetry((value) => value + 1);
        Alert.alert('Attendance changed', error.message);
      } else {
        const title = { generate: 'Could not create the PDF', save: 'Could not save the PDF', print: 'Could not print' };
        Alert.alert(title[action], error instanceof Error ? error.message : 'Please try again.');
      }
    } finally {
      exporting.current = false;
      setBusy(null);
    }
  };

  if (!load) {
    return (
      <View style={styles.card}>
        <ActivityIndicator color={colors.primary} />
        <Text style={styles.muted} accessibilityLiveRegion="polite">Loading attendance from this device…</Text>
      </View>
    );
  }

  if ('error' in load) {
    return (
      <EmptyState
        title="Could not load attendance"
        message="InternTrack couldn't read this placement's records."
        action={
          <Button label="Try again" onPress={() => {
            setLoad(null);
            setRetry((value) => value + 1);
          }} />
        }
      />
    );
  }

  return (
    <>
      <View style={[styles.card, elevation.sm]}>
        <Text style={styles.cardTitle}>Document format</Text>
        <View style={styles.segment} accessibilityRole="radiogroup">
          {formats.map((option) => (
            <Pressable
              key={option}
              onPress={() => { setFormat(option); setResult(null); }}
              disabled={busy !== null}
              accessibilityRole="radio"
              accessibilityState={{ selected: option === format, disabled: busy !== null }}
              accessibilityHint={RECORD_PDF_FORMAT_COPY[option].selectorHint}
              style={[styles.segmentItem, option === format && styles.segmentItemActive]}
            >
              <Text style={[styles.segmentLabel, option === format && styles.segmentLabelActive]}>
                {RECORD_PDF_FORMAT_COPY[option].selectorLabel}
              </Text>
            </Pressable>
          ))}
        </View>
        <Text style={styles.muted}>{copy.selectorHint}.</Text>
        {format === 'tmc' ? (
          <>
            <View style={styles.monthRow}>
              <MonthArrow direction="previous" disabled={busy !== null || previousMonth < firstMonth}
                onPress={() => selectMonth(previousMonth)} />
              <Text style={styles.monthLabel}>{monthLabel(month)}</Text>
              <MonthArrow direction="next" disabled={busy !== null || nextMonth > lastMonth}
                onPress={() => selectMonth(nextMonth)} />
            </View>
            {months.size > 0 ? (
              <Button
                label="Choose a month with attendance"
                onPress={() => setPicker('months')}
                disabled={busy !== null}
                variant="secondary"
                fullWidth
              />
            ) : null}
          </>
        ) : null}
      </View>

      <View style={[styles.card, elevation.sm]}>
        <Text style={styles.cardTitle}>Included in this PDF</Text>
        <ListRow icon="person-outline" label="Student" value={user.full_name} />
        {format === 'tmc' ? (
          <>
            <ListRow icon="calendar-outline" label="Period printed on form" value={formatMonthName(month)} />
            <ListRow icon="school-outline" label="Course / Block" value={courseBlock(user) || 'Not set on your profile'} />
          </>
        ) : (
          <ListRow icon="briefcase-outline" label="Position" value={placement.position} />
        )}
        {included.length > 0 ? (
          <Button label={`View included dates (${days})`} onPress={() => setPicker('attendance')} variant="ghost" />
        ) : (
          <Text style={styles.muted}>
            {emptyMonth
              ? `Nothing was logged in ${monthLabel(month)}. Choose a month with attendance.`
              : 'No days have been logged for this placement. The PDF will have no attendance entries.'}
          </Text>
        )}
        <Text style={styles.muted}>
          To correct a PDF, update your records, profile, or OJT details, then save a new copy.
        </Text>
      </View>

      {ready ? (
        <View style={[styles.card, elevation.sm]} accessibilityLiveRegion="polite">
          <Text style={styles.cardTitle}>PDF ready</Text>
          <Text style={styles.muted}>
            {ready.pages} {ready.pages === 1 ? 'page' : 'pages'} · {dayLabel(ready.count)} ·{' '}
            {formatDuration(ready.minutes)} hrs
          </Text>
        </View>
      ) : null}

      <View style={styles.actions}>
        <View style={styles.summary} accessibilityLiveRegion="polite">
          <Text style={styles.cardTitle}>{format === 'tmc' ? monthLabel(month) : 'Entire placement'}</Text>
          <Text style={styles.muted}>
            {dayLabel(days)} logged · {format === 'tmc'
              ? `${formatDuration(minutes)} hrs total`
              : `${formatHours(summary.completed)} of ${formatHours(summary.required)} hrs`}
          </Text>
        </View>
        {busy ? (
          <Text style={styles.muted} accessibilityLiveRegion="polite">
            {busy === 'print' ? 'Preparing print preview…' : busy === 'save' ? 'Preparing to save…' : 'Creating PDF…'}
          </Text>
        ) : null}
        <Button label={copy.createLabel} onPress={() => void exportDocument('generate')} loading={busy === 'generate'}
          disabled={busy !== null || emptyMonth} fullWidth accessibilityHint="Creates a PDF from your saved attendance" />
        <Button label={copy.saveLabel} onPress={() => void exportDocument('save')} loading={busy === 'save'}
          disabled={busy !== null || emptyMonth} variant="secondary" fullWidth
          accessibilityHint={Platform.OS === 'android' ? 'Choose a folder for the PDF' : 'Save the PDF in the Files app'} />
        <Button label={copy.printLabel} onPress={() => void exportDocument('print')} loading={busy === 'print'}
          disabled={busy !== null || emptyMonth} variant="secondary" fullWidth
          accessibilityHint="Opens the system print dialog" />
        {Platform.OS === 'android' ? (
          <Text style={styles.muted}>To save offline, pick a folder on this device, such as Documents.</Text>
        ) : null}
      </View>

      <BottomSheet visible={picker !== null} onClose={() => setPicker(null)}
        title={picker === 'months' ? 'Months with attendance' : 'Included dates'}>
        {picker === 'months' ? monthKeys.map((key) => (
          <ListRow
            key={key}
            icon={key === month ? 'checkmark-circle-outline' : 'calendar-outline'}
            label={monthLabel(key)}
            value={dayLabel(new Set(months.get(key)?.map((record) => record.date)).size)}
            onPress={() => selectMonth(key)}
          />
        )) : picker === 'attendance' ? included.map((record) => (
          <ListRow key={record.id} icon="calendar-outline" label={formatDateLong(record.date)}
            value={`${formatDuration(record.total_minutes)} hrs`} />
        )) : null}
      </BottomSheet>
    </>
  );
}

function MonthArrow({ direction, disabled, onPress }: {
  direction: 'previous' | 'next';
  disabled: boolean;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const previous = direction === 'previous';
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={previous ? 'Previous month' : 'Next month'}
      accessibilityState={{ disabled }}
      style={styles.monthArrow}
    >
      <Ionicons name={previous ? 'chevron-back' : 'chevron-forward'} size={20}
        color={disabled ? colors.textSubtle : colors.primary} />
    </Pressable>
  );
}

const createStyles = (c: ReturnType<typeof useTheme>['colors']) =>
  StyleSheet.create({
    flex: { flex: 1, backgroundColor: c.bg },
    container: { ...contentWidth, padding: spacing.lg, gap: spacing.lg, paddingBottom: spacing.xxxl },
    card: {
      backgroundColor: c.surface,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      padding: spacing.lg,
      gap: spacing.sm,
    },
    cardTitle: { fontSize: fontSize.md, fontWeight: fontWeight.bold, color: c.text },
    muted: { fontSize: fontSize.sm, color: c.textMuted },
    segment: {
      flexDirection: 'row',
      gap: spacing.xs,
      backgroundColor: c.surfaceAlt,
      borderRadius: radius.md,
      padding: spacing.xs,
    },
    segmentItem: {
      flex: 1,
      minHeight: HIT_SIZE,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: radius.sm,
      paddingHorizontal: spacing.sm,
    },
    segmentItemActive: { backgroundColor: c.primary },
    segmentLabel: { fontSize: fontSize.sm, fontWeight: fontWeight.medium, color: c.textMuted, textAlign: 'center' },
    segmentLabelActive: { color: c.onPrimary, fontWeight: fontWeight.bold },
    monthRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
    monthArrow: {
      width: HIT_SIZE,
      height: HIT_SIZE,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: radius.md,
      backgroundColor: c.surfaceAlt,
    },
    monthLabel: { flex: 1, textAlign: 'center', fontSize: fontSize.md, fontWeight: fontWeight.bold, color: c.text },
    actions: { gap: spacing.md },
    summary: { gap: spacing.xs },
  });
