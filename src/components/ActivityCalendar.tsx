import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { BottomSheet } from '@/components/BottomSheet';
import { Button } from '@/components/FormField';
import { useTheme } from '@/hooks/useTheme';
import type { DailyTotal } from '@/services/timeRecordService';
import type { TimeRecord } from '@/types';
import {
  buildMonthWeeks, formatDateWithWeekday, formatTimeRange, monthLabel, shiftMonthIso, startOfMonthIso,
  todayIso,
} from '@/utils/dateFormatter';
import { formatDuration } from '@/utils/timeCalculator';
import { fontSize, fontWeight, NUMERIC, radius, spacing } from '@/constants/theme';

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const sessionLabel = (start: string | null, end: string | null): string =>
  start && end ? formatTimeRange(start, end) : 'No session';

const DetailRow = ({
  icon, label, value, colors,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  value: string;
  colors: ReturnType<typeof useTheme>['colors'];
}) => (
  <View style={styles.detailRow}>
    <View style={styles.detailIcon}>
      <Ionicons name={icon} size={16} color={colors.textMuted} />
    </View>
    <Text style={[styles.detailLabel, { color: colors.textMuted }]}>{label}</Text>
    <Text style={[styles.detailValue, { color: colors.text }]}>{value}</Text>
  </View>
);

export function ActivityCalendar({
  days, records, placementStart,
}: {
  days: DailyTotal[];
  records: TimeRecord[];
  placementStart: string;
}) {
  const { colors: c } = useTheme();
  const today = todayIso();
  const currentMonth = startOfMonthIso(today);
  const [month, setMonth] = useState(currentMonth);
  const [selected, selectDay] = useState(today);
  const [detailsDate, setDetailsDate] = useState<string | null>(null);
  const minutesByDay = useMemo(() => new Map(days.map((day) => [day.date, day.total_minutes])), [days]);
  const recordsByDay = useMemo(() => {
    const map = new Map<string, TimeRecord[]>();
    for (const record of records) {
      const list = map.get(record.date);
      if (list) list.push(record);
      else map.set(record.date, [record]);
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.time_in.localeCompare(b.time_in));
    }
    return map;
  }, [records]);
  const weeks = useMemo(() => buildMonthWeeks(month), [month]);
  const firstMonth = [currentMonth, startOfMonthIso(placementStart), startOfMonthIso(days.at(-1)?.date ?? today)].sort()[0];
  const lastMonth = [currentMonth, startOfMonthIso(days[0]?.date ?? today)].sort()[1];
  const previous = shiftMonthIso(month, -1);
  const next = shiftMonthIso(month, 1);
  const detailsRecords = detailsDate ? recordsByDay.get(detailsDate) ?? [] : [];
  const detailsMinutes = detailsDate ? minutesByDay.get(detailsDate) ?? 0 : 0;

  const changeMonth = (value: string) => {
    setMonth(value);
    selectDay(value === currentMonth ? today : days.find((day) => day.date.startsWith(value.slice(0, 7)))?.date ?? value);
  };

  const openDay = (date: string) => {
    selectDay(date);
    setDetailsDate(date);
  };

  const fills = [c.surfaceAlt, c.primarySoft, c.primarySoft, c.primary];

  return (
    <View style={styles.calendar}>
      <View style={styles.header}>
        <Pressable accessibilityRole="button" accessibilityLabel="Previous activity month"
          disabled={previous < firstMonth} onPress={() => changeMonth(previous)} style={styles.arrow}>
          <Ionicons name="chevron-back" size={19} color={previous < firstMonth ? c.textSubtle : c.primary} />
        </Pressable>
        <Text accessibilityRole="header" style={[styles.month, { color: c.text }]}>{monthLabel(month)}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Next activity month"
          disabled={next > lastMonth} onPress={() => changeMonth(next)} style={styles.arrow}>
          <Ionicons name="chevron-forward" size={19} color={next > lastMonth ? c.textSubtle : c.primary} />
        </Pressable>
      </View>
      <View style={styles.row} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        {WEEKDAYS.map((day) => (
          <Text key={day} style={[styles.weekday, { color: c.textMuted }]}>{day}</Text>
        ))}
      </View>
      {weeks.map((week, row) => (
        <View style={styles.row} key={row}>
          {week.map((date, column) => {
            if (!date) return <View key={`blank-${row}-${column}`} style={[styles.cell, styles.blank]} />;
            const minutes = minutesByDay.get(date) ?? 0;
            const level = minutes === 0 ? 0 : minutes < 120 ? 1 : minutes < 360 ? 2 : 3;
            const label = minutes ? `${formatDuration(minutes)} hours logged` : 'No hours logged';
            return (
              <Pressable key={date} onPress={() => openDay(date)}
                accessibilityRole="button"
                accessibilityHint="Opens the details for this day"
                accessibilityLabel={`${formatDateWithWeekday(date)}, ${label}`}
                accessibilityState={{ selected: date === selected }}
                style={[styles.cell, {
                  backgroundColor: fills[level],
                  borderColor: date === selected ? c.text : level === 2 ? c.primary : 'transparent',
                }]}
              >
                <Text style={[styles.day, { color: level === 3 ? c.onPrimary : c.text }]}>{Number(date.slice(-2))}</Text>
              </Pressable>
            );
          })}
        </View>
      ))}
      <Text style={[styles.legend, { color: c.textMuted }]}>Stronger color means more hours. Tap a day to see its details.</Text>

      <BottomSheet
        visible={detailsDate !== null}
        onClose={() => setDetailsDate(null)}
        title={detailsDate ? formatDateWithWeekday(detailsDate) : undefined}
      >
        {detailsDate ? (
          <View style={styles.details}>
            {detailsRecords.length === 0 ? (
              <View style={styles.emptyDay}>
                <View style={[styles.emptyIcon, { backgroundColor: c.surfaceAlt }]}>
                  <Ionicons name="calendar-clear-outline" size={28} color={c.textMuted} />
                </View>
                <Text style={[styles.emptyTitle, { color: c.text }]}>No hours logged</Text>
                <Text style={[styles.emptyText, { color: c.textMuted }]}>Nothing was recorded on this day.</Text>
              </View>
            ) : (
              <>
                <View style={[styles.total, { backgroundColor: c.primarySoft }]}>
                  <Text style={[styles.totalValue, { color: c.primaryOnSoft }]}>{formatDuration(detailsMinutes)}</Text>
                  <Text style={[styles.totalLabel, { color: c.primaryOnSoft }]}>hours logged</Text>
                </View>

                <View style={styles.sessions}>
                  {detailsRecords.map((record, index) => (
                    <View
                      key={record.id}
                      style={[
                        styles.session,
                        index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.border },
                      ]}
                    >
                      {detailsRecords.length > 1 ? (
                        <Text style={[styles.sessionTitle, { color: c.textMuted }]}>Session {index + 1}</Text>
                      ) : null}
                      <DetailRow icon="sunny-outline" label="Morning" colors={c}
                        value={sessionLabel(record.am_time_in, record.am_time_out)} />
                      <DetailRow icon="moon-outline" label="Afternoon" colors={c}
                        value={sessionLabel(record.pm_time_in, record.pm_time_out)} />
                      {record.break_minutes > 0 ? (
                        <DetailRow icon="pause-circle-outline" label="Break" colors={c}
                          value={`${record.break_minutes} min`} />
                      ) : null}
                      {record.notes ? (
                        <View style={styles.notes}>
                          <Text style={[styles.notesLabel, { color: c.textMuted }]}>Daily activity</Text>
                          <Text style={[styles.notesText, { color: c.text }]}>{record.notes}</Text>
                        </View>
                      ) : null}
                    </View>
                  ))}
                </View>
              </>
            )}

            <Button label="Close" onPress={() => setDetailsDate(null)} variant="secondary" fullWidth />
          </View>
        ) : null}
      </BottomSheet>
    </View>
  );
}

const styles = StyleSheet.create({
  calendar: { gap: spacing.sm },
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  arrow: { width: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  month: { flex: 1, textAlign: 'center', fontSize: fontSize.md, fontWeight: fontWeight.semibold },
  row: { flexDirection: 'row', gap: spacing.xs },
  weekday: { flex: 1, textAlign: 'center', fontSize: fontSize.xs },
  cell: {
    flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: radius.sm, borderWidth: 1,
  },
  blank: { borderColor: 'transparent' },
  day: { fontSize: fontSize.sm, fontWeight: fontWeight.medium },
  legend: { fontSize: fontSize.xs },

  details: { gap: spacing.md, paddingBottom: spacing.sm },
  emptyDay: { alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.xl },
  emptyIcon: {
    width: 64, height: 64, borderRadius: 32, alignItems: 'center', justifyContent: 'center',
    marginBottom: spacing.xs,
  },
  emptyTitle: { fontSize: fontSize.lg, fontWeight: fontWeight.bold, textAlign: 'center' },
  emptyText: { fontSize: fontSize.sm, textAlign: 'center', lineHeight: 20 },
  total: {
    borderRadius: radius.md, paddingVertical: spacing.md, paddingHorizontal: spacing.lg,
    alignItems: 'center',
  },
  totalValue: { ...NUMERIC, fontSize: fontSize.xxl, fontWeight: fontWeight.bold },
  totalLabel: { fontSize: fontSize.sm, fontWeight: fontWeight.medium },
  sessions: { gap: spacing.md },
  session: { gap: spacing.sm, paddingTop: spacing.sm },
  sessionTitle: { fontSize: fontSize.xs, fontWeight: fontWeight.semibold, textTransform: 'uppercase' },
  detailRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  detailIcon: { width: 24, alignItems: 'center' },
  detailLabel: { flex: 1, fontSize: fontSize.sm },
  detailValue: { ...NUMERIC, fontSize: fontSize.sm, fontWeight: fontWeight.semibold },
  notes: { gap: spacing.xs, marginTop: spacing.xs },
  notesLabel: { fontSize: fontSize.xs, fontWeight: fontWeight.semibold, textTransform: 'uppercase', letterSpacing: 0.5 },
  notesText: { fontSize: fontSize.sm, lineHeight: 20 },
});
