import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { BottomSheet } from '@/components/BottomSheet';
import { Button } from '@/components/FormField';
import { useTheme } from '@/hooks/useTheme';
import {
  buildMonthCells,
  formatDateLong,
  monthLabel,
  shiftMonthIso,
  startOfMonthIso,
  todayIso,
} from '@/utils/dateFormatter';
import { cappedFontSize, fontSize, fontWeight, HIT_SIZE, radius, scaledLine, spacing } from '@/constants/theme';

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

interface DateFieldProps {
  label: string;
  /** ISO `YYYY-MM-DD`, or empty for an optional date that is not set. */
  value: string;
  onChange: (iso: string) => void;
  error?: string;
  hint?: string;
  /** Earliest selectable ISO date, inclusive. */
  min?: string;
  /** Latest selectable ISO date, inclusive. */
  max?: string;
  /** Adds a Clear action for an optional date. */
  clearable?: boolean;
  /** Called when the field is opened, e.g. to dismiss a stale server error. */
  onOpen?: () => void;
}

/**
 * A labelled date field backed by an in-app month grid.
 *
 * The internship dates used to be `TextInput`s with `YYYY-MM-DD` placeholders.
 * That is a format quiz, not a date field, and a typo only surfaced after Save.
 * The grid is pure JS for the same reason as `CalendarPicker`: the native
 * date picker would take the app out of Expo Go.
 */
export const DateField = ({
  label,
  value,
  onChange,
  error,
  hint,
  min,
  max,
  clearable = false,
  onOpen,
}: DateFieldProps) => {
  const { colors: c } = useTheme();
  const styles = useMemo(() => createStyles(c), [c]);
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState(() => value || min || todayIso());

  const today = todayIso();
  const earliestMonth = min ? startOfMonthIso(min) : null;
  const latestMonth = max ? startOfMonthIso(max) : null;
  const cells = useMemo(() => buildMonthCells(month), [month]);

  const openPicker = () => {
    setMonth(value || min || today);
    setOpen(true);
    onOpen?.();
  };

  const select = (iso: string) => {
    onChange(iso);
    setOpen(false);
  };

  const disabled = (iso: string) =>
    (!!min && iso < min) || (!!max && iso > max);

  const previous = shiftMonthIso(month, -1);
  const next = shiftMonthIso(month, 1);
  const canGoBack = !earliestMonth || startOfMonthIso(previous) >= earliestMonth;
  const canGoForward = !latestMonth || startOfMonthIso(next) <= latestMonth;

  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>

      <Pressable
        onPress={openPicker}
        style={({ pressed }) => [
          styles.inputRow,
          !!error && styles.inputError,
          pressed && styles.inputPressed,
        ]}
        accessibilityRole="button"
        accessibilityLabel={`${label}, ${value ? formatDateLong(value) : 'not set'}`}
        accessibilityHint="Opens a calendar to choose the date"
        aria-invalid={!!error}
      >
        <Ionicons name="calendar-outline" size={18} color={c.textSubtle} />
        <Text style={[styles.value, !value && styles.valueEmpty]}>
          {value ? formatDateLong(value) : 'Choose a date'}
        </Text>
        <Ionicons name="chevron-down" size={16} color={c.textMuted} />
      </Pressable>

      {error ? (
        <Text style={styles.error} accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}
      {!error && hint ? <Text style={styles.hint}>{hint}</Text> : null}

      <BottomSheet visible={open} onClose={() => setOpen(false)} title={label}>
        <View style={styles.picker}>
          <View style={styles.yearRow}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Previous month"
              accessibilityState={{ disabled: !canGoBack }}
              disabled={!canGoBack}
              onPress={() => setMonth(previous)}
              style={[styles.arrow, !canGoBack && styles.arrowDisabled]}
            >
              <Ionicons name="chevron-back" size={20} color={canGoBack ? c.primary : c.textSubtle} />
            </Pressable>
            <Text style={styles.month} accessibilityRole="header">
              {monthLabel(month)}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Next month"
              accessibilityState={{ disabled: !canGoForward }}
              disabled={!canGoForward}
              onPress={() => setMonth(next)}
              style={[styles.arrow, !canGoForward && styles.arrowDisabled]}
            >
              <Ionicons name="chevron-forward" size={20} color={canGoForward ? c.primary : c.textSubtle} />
            </Pressable>
          </View>

          <View style={styles.grid}>
            {WEEKDAYS.map((weekday) => (
              <Text key={weekday} style={styles.weekday} allowFontScaling={false} numberOfLines={1}>
                {weekday}
              </Text>
            ))}
            {cells.map((iso, index) => {
              if (iso === null) {
                return <View key={`pad-${index}`} style={styles.cell} />;
              }
              const isDisabled = disabled(iso);
              const isSelected = iso === value;
              return (
                <View key={iso} style={styles.cell}>
                  <Pressable
                    onPress={() => select(iso)}
                    disabled={isDisabled}
                    accessibilityRole="button"
                    accessibilityLabel={formatDateLong(iso)}
                    accessibilityState={{ selected: isSelected, disabled: isDisabled }}
                    style={[
                      styles.dayButton,
                      isSelected && styles.daySelected,
                      isDisabled && styles.dayDisabled,
                    ]}
                  >
                    <Text
                      allowFontScaling={false}
                      numberOfLines={1}
                      style={[
                        styles.day,
                        isSelected && styles.daySelectedText,
                        isDisabled && styles.dayDisabledText,
                      ]}
                    >
                      {Number(iso.slice(8, 10))}
                    </Text>
                  </Pressable>
                </View>
              );
            })}
          </View>

          <View style={styles.actions}>
            {clearable && value ? (
              <View style={styles.action}>
                <Button
                  label="Clear"
                  onPress={() => {
                    onChange('');
                    setOpen(false);
                  }}
                  variant="ghost"
                  fullWidth
                />
              </View>
            ) : null}
            <View style={styles.action}>
              <Button
                label="Cancel"
                onPress={() => setOpen(false)}
                variant="secondary"
                fullWidth
              />
            </View>
          </View>
        </View>
      </BottomSheet>
    </View>
  );
};

const createStyles = (c: ReturnType<typeof useTheme>['colors']) =>
  StyleSheet.create({
    field: { gap: spacing.xs },
    label: {
      fontSize: fontSize.sm,
      fontWeight: fontWeight.semibold,
      color: c.textMuted,
    },
    inputRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      minHeight: HIT_SIZE,
      paddingHorizontal: spacing.md,
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: radius.md,
      backgroundColor: c.surface,
    },
    inputError: { borderColor: c.danger, backgroundColor: c.dangerSoft },
    inputPressed: { backgroundColor: c.surfaceAlt },
    value: { flex: 1, fontSize: fontSize.md, color: c.text },
    valueEmpty: { color: c.textMuted },
    error: { fontSize: fontSize.xs, color: c.danger, fontWeight: fontWeight.medium },
    hint: {
      fontSize: fontSize.xs,
      color: c.textMuted,
      lineHeight: scaledLine(fontSize.xs, 1.45),
    },

    picker: { gap: spacing.md, paddingBottom: spacing.sm },
    yearRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.md,
    },
    arrow: {
      width: HIT_SIZE,
      height: HIT_SIZE,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: radius.md,
    },
    arrowDisabled: { opacity: 0.4 },
    month: {
      flex: 1,
      textAlign: 'center',
      fontSize: fontSize.md,
      fontWeight: fontWeight.bold,
      color: c.text,
    },
    grid: { flexDirection: 'row', flexWrap: 'wrap' },
    weekday: {
      width: '14.2857%',
      textAlign: 'center',
      // Native scaling off + a manual cap; see `cappedFontSize`.
      fontSize: cappedFontSize(fontSize.xs),
      color: c.textMuted,
      paddingVertical: spacing.xs,
    },
    cell: { width: '14.2857%', padding: 2 },
    dayButton: {
      minHeight: HIT_SIZE,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: radius.sm,
    },
    daySelected: { backgroundColor: c.primary },
    dayDisabled: { opacity: 0.35 },
    day: { fontSize: cappedFontSize(fontSize.sm), color: c.text, fontWeight: fontWeight.medium },
    daySelectedText: { color: c.onPrimary, fontWeight: fontWeight.bold },
    dayDisabledText: { color: c.textSubtle },
    actions: { flexDirection: 'row', gap: spacing.md, marginTop: spacing.sm },
    action: { flex: 1 },
  });
