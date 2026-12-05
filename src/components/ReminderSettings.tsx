import { useCallback, useMemo, useRef, useState } from 'react';
import { AppState, Linking, StyleSheet, Switch, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { Button } from '@/components/FormField';
import { TimePickerField } from '@/components/TimePickerField';
import { useTheme } from '@/hooks/useTheme';
import * as reminders from '@/services/reminderService';
import { fontSize, fontWeight, spacing } from '@/constants/theme';

const DEFAULT_TIME = '18:00';

export function ReminderSettings() {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const [setting, setSetting] = useState<Awaited<ReturnType<typeof reminders.getDailyReminder>> | null>(null);
  const [preferredTime, setPreferredTime] = useState(DEFAULT_TIME);
  const [triedToEnable, setTriedToEnable] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const working = useRef(false);

  const update = useCallback(async (operation: () => Promise<void>, errorMessage: string) => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError(null);
    try {
      await operation();
    } catch {
      setError(errorMessage);
    } finally {
      working.current = false;
      setBusy(false);
    }
  }, []);

  const refresh = useCallback(() => update(async () => {
    setSetting(await reminders.getDailyReminder());
  }, 'Could not load reminders.'), [update]);

  useFocusEffect(useCallback(() => {
    void refresh();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refresh();
    });
    return () => subscription.remove();
  }, [refresh]));

  const scheduledTime = setting?.scheduledTime ?? null;
  const time = scheduledTime ?? preferredTime;
  const blocked = setting && !setting.allowed && (scheduledTime !== null || triedToEnable);

  const toggle = (enabled: boolean) => update(async () => {
    if (!enabled) {
      await reminders.cancelDailyReminder();
      setPreferredTime(time);
      setTriedToEnable(false);
      setSetting((current) => current && { ...current, scheduledTime: null });
      return;
    }

    setTriedToEnable(true);
    const allowed = await reminders.requestReminderPermission();
    if (allowed) await reminders.scheduleDailyReminder(time);
    setSetting({ scheduledTime: allowed ? time : null, allowed });
  }, enabled ? 'Could not turn on the reminder. Try again.' : 'Could not turn off the reminder. Try again.');

  const changeTime = (nextTime: string | null) => {
    if (!nextTime || nextTime === time) return;
    if (!scheduledTime) {
      setPreferredTime(nextTime);
      return;
    }
    void update(async () => {
      await reminders.scheduleDailyReminder(nextTime);
      setSetting((current) => current && { ...current, scheduledTime: nextTime });
    }, 'Could not change the reminder time. Try again.');
  };

  return (
    <>
      <View style={styles.row}>
        <View style={styles.copy}>
          <Text style={styles.label}>Remind me to log my OJT hours</Text>
          <Text style={styles.muted}>A daily notification on this device, even offline.</Text>
        </View>
        <Switch
          accessibilityLabel="Remind me to log my OJT hours"
          value={scheduledTime !== null}
          disabled={busy || !setting}
          onValueChange={(enabled) => void toggle(enabled)}
          trackColor={{ false: colors.border, true: colors.primary }}
        />
      </View>
      <TimePickerField label="Reminder time" value={time} onChange={changeTime} disabled={busy || !setting} />
      {blocked ? (
        <>
          <Text style={styles.muted} accessibilityLiveRegion="polite">
            Notifications are blocked. Allow them in your device settings.
          </Text>
          <Button
            label="Open device settings"
            variant="secondary"
            onPress={() => void Linking.openSettings().catch(() => setError('Open your device settings to allow notifications.'))}
          />
        </>
      ) : null}
      {error ? (
        <>
          <Text style={styles.muted} accessibilityLiveRegion="polite">{error}</Text>
          {!setting ? <Button label="Try again" variant="secondary" onPress={() => void refresh()} /> : null}
        </>
      ) : null}
    </>
  );
}

const createStyles = (colors: ReturnType<typeof useTheme>['colors']) =>
  StyleSheet.create({
    row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
    copy: { flex: 1, gap: spacing.xs },
    label: { color: colors.text, fontSize: fontSize.md, fontWeight: fontWeight.semibold },
    muted: { color: colors.textMuted, fontSize: fontSize.sm },
  });
