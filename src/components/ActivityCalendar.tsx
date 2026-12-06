import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '@/hooks/useTheme';
import type { DailyTotal } from '@/services/timeRecordService';
import {
  buildMonthCells, formatDateWithWeekday, monthLabel, shiftMonthIso, startOfMonthIso, todayIso,
} from '@/utils/dateFormatter';
import { formatDuration } from '@/utils/timeCalculator';
import { fontSize, fontWeight, radius, spacing } from '@/constants/theme';

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export function ActivityCalendar({ days, placementStart }: { days: DailyTotal[]; placementStart: string }) {
  const { colors: c } = useTheme();
  const today = todayIso();
  const currentMonth = startOfMonthIso(today);
  const [month, setMonth] = useState(currentMonth);
  const [selected, selectDay] = useState(today);
  const minutesByDay = useMemo(() => new Map(days.map((day) => [day.date, day.total_minutes])), [days]);
  const cells = useMemo(() => buildMonthCells(month), [month]);
  const firstMonth = [currentMonth, startOfMonthIso(placementStart), startOfMonthIso(days.at(-1)?.date ?? today)].sort()[0];
  const lastMonth = [currentMonth, startOfMonthIso(days[0]?.date ?? today)].sort()[1];
  const previous = shiftMonthIso(month, -1);
  const next = shiftMonthIso(month, 1);
  const selectedMinutes = minutesByDay.get(selected) ?? 0;

  const changeMonth = (value: string) => {
    setMonth(value);
    selectDay(value === currentMonth ? today : days.find((day) => day.date.startsWith(value.slice(0, 7)))?.date ?? value);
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
      {Array.from({ length: cells.length / 7 }, (_, row) => (
        <View style={styles.row} key={row}>
          {cells.slice(row * 7, row * 7 + 7).map((date, column) => {
            if (!date) return <View key={`blank-${column}`} style={[styles.cell, styles.blank]} />;
            const minutes = minutesByDay.get(date) ?? 0;
            const level = minutes === 0 ? 0 : minutes < 120 ? 1 : minutes < 360 ? 2 : 3;
            const label = minutes ? `${formatDuration(minutes)} hours logged` : 'No hours logged';
            return (
              <Pressable key={date} onPress={() => selectDay(date)}
                accessibilityRole="button"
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
      <Text style={[styles.detail, { color: c.text }]} accessibilityLiveRegion="polite">
        {formatDateWithWeekday(selected)} · {selectedMinutes ? `${formatDuration(selectedMinutes)} hrs logged` : 'No hours logged'}
      </Text>
      <Text style={[styles.legend, { color: c.textMuted }]}>Stronger color means more hours. Tap a day to see its total.</Text>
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
  detail: { fontSize: fontSize.sm, fontWeight: fontWeight.semibold, marginTop: spacing.xs },
  legend: { fontSize: fontSize.xs },
});
