import { useCallback, useMemo, useRef, useState } from 'react';
import { AppState, Linking, Platform, StyleSheet, Switch, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { applicationId } from 'expo-application';
import { Button } from '@/components/FormField';
import { TimePickerField } from '@/components/TimePickerField';
import { useTheme } from '@/hooks/useTheme';
import * as reminders from '@/services/reminderService';
import { fontSize, fontWeight, spacing } from '@/constants/theme';

const DEFAULT_TIME = '18:00';

export function ReminderSettings() {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const [scheduledTime, setScheduledTime] = useState<string | null | undefined>(undefined);
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const [nextReminder, setNextReminder] = useState<Date | null>(null);
  const [preferredTime, setPreferredTime] = useState(DEFAULT_TIME);
  const [pendingTime, setPendingTime] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const working = useRef(false);

  const enableReminder = useCallback(async (time: string) => {
    await reminders.scheduleDailyReminder(time);
    setScheduledTime(time);
    await reminders.clearPendingReminder();
    setPendingTime(null);
    setNextReminder(await reminders.getNextReminderDate(time).catch(() => null));
  }, []);

  const update = useCallback(async (operation: () => Promise<void>, errorMessage: string) => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError(null);
    setStatus(null);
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
    const [schedule, permission, pending] = await Promise.allSettled([
      reminders.getDailyReminderTime(),
      reminders.getReminderPermission(),
      reminders.readPendingReminder(),
    ]);
    if (pending.status === 'fulfilled') setPendingTime(pending.value);
    if (schedule.status === 'fulfilled') {
      setScheduledTime(schedule.value);
      setNextReminder(schedule.value ? await reminders.getNextReminderDate(schedule.value).catch(() => null) : null);
    } else {
      setError('Could not check the saved reminder. Try again, or set a reminder below.');
    }
    if (permission.status === 'fulfilled') {
      setAllowed(permission.value);
      if (permission.value && pending.status === 'fulfilled' && pending.value) {
        await enableReminder(pending.value);
        setError(null);
      }
    } else {
      setAllowed(null);
      if (schedule.status === 'fulfilled') {
        setError('Could not check notification permissions. Try again or open device settings.');
      }
    }
  }, 'Could not check or restore the reminder. Try again.'), [enableReminder, update]);

  useFocusEffect(useCallback(() => {
    void refresh();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refresh();
    });
    return () => subscription.remove();
  }, [refresh]));

  const time = pendingTime ?? scheduledTime ?? preferredTime;
  const blocked = allowed === false && (!!scheduledTime || !!pendingTime);

  const toggle = (enabled: boolean) => update(async () => {
    if (!enabled) {
      await reminders.cancelDailyReminder();
      await reminders.clearPendingReminder();
      setPreferredTime(time);
      setPendingTime(null);
      setScheduledTime(null);
      setNextReminder(null);
      return;
    }

    await reminders.savePendingReminder(time);
    setPendingTime(time);
    const permission = await reminders.requestReminderPermission();
    setAllowed(permission);
    if (!permission) return;
    await enableReminder(time);
  }, enabled
    ? 'Could not schedule a reminder on this device. Try turning it on again.'
    : 'Could not turn off the reminder. Try again.');

  const changeTime = (nextTime: string | null) => {
    if (!nextTime || nextTime === time) return;
    if (pendingTime) {
      void update(async () => {
        await reminders.savePendingReminder(nextTime);
        setPendingTime(nextTime);
      }, 'Could not change the reminder time. Try again.');
      return;
    }
    if (!scheduledTime) {
      setPreferredTime(nextTime);
      return;
    }
    void update(async () => {
      await reminders.scheduleDailyReminder(nextTime);
      setScheduledTime(nextTime);
      setNextReminder(await reminders.getNextReminderDate(nextTime).catch(() => null));
    }, 'Could not change the reminder time. Try again.');
  };

  const openNotificationSettings = async () => {
    if (Platform.OS === 'android' && Number(Platform.Version) >= 26 && applicationId) {
      try {
        await Linking.sendIntent('android.settings.APP_NOTIFICATION_SETTINGS', [
          { key: 'android.provider.extra.APP_PACKAGE', value: applicationId },
        ]);
        return;
      } catch {
        // Some Android variants only expose the app's general settings.
      }
    }
    await Linking.openSettings();
  };

  return (
    <>
      <View style={styles.row}>
        <View style={styles.copy}>
          <Text style={styles.label}>Remind me to log my OJT hours</Text>
          <Text style={styles.muted}>A daily notification on this device, even offline.</Text>
        </View>
        {scheduledTime !== undefined ? (
          <Switch
            accessibilityLabel="Remind me to log my OJT hours"
            value={!!scheduledTime && allowed !== false}
            disabled={busy}
            onValueChange={(enabled) => void toggle(enabled)}
            trackColor={{ false: colors.border, true: colors.primary }}
          />
        ) : null}
      </View>
      <TimePickerField label="Reminder time" value={time} onChange={changeTime} disabled={busy} />
      {scheduledTime === undefined ? (
        <Button label="Turn on reminder" disabled={busy} onPress={() => void toggle(true)} />
      ) : null}
      {scheduledTime && allowed === true ? (
        <>
          {nextReminder ? (
            <Text style={styles.muted}>
              Next reminder: {nextReminder.toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}
            </Text>
          ) : null}
          <Button
            label="Send test notification"
            variant="secondary"
            disabled={busy}
            onPress={() => void update(async () => {
              if (!(await reminders.getReminderPermission())) {
                setAllowed(false);
                return;
              }
              await reminders.sendTestReminder();
              setStatus('Test sent. Check your notifications.');
            }, 'Could not send a test notification. Try again.')}
          />
        </>
      ) : null}
      {blocked || (allowed === null && error) ? (
        <>
          {blocked ? (
            <Text style={styles.muted} accessibilityLiveRegion="polite">
              Notifications are off in device settings. Allow InternTrack and its OJT reminders, then return here.
            </Text>
          ) : null}
          <Button
            label="Open notification settings"
            variant="secondary"
            onPress={() => void openNotificationSettings().catch(() => setError('Open your device settings to allow notifications.'))}
          />
          {pendingTime || scheduledTime ? (
            <Button label="Turn off reminder" variant="ghost" disabled={busy} onPress={() => void toggle(false)} />
          ) : null}
        </>
      ) : null}
      {error ? (
        <>
          <Text style={styles.muted} accessibilityLiveRegion="polite">{error}</Text>
          <Button label="Try again" variant="secondary" disabled={busy} onPress={() => void refresh()} />
          {scheduledTime === undefined ? (
            <Button label="Turn off any scheduled reminder" variant="ghost" disabled={busy} onPress={() => void toggle(false)} />
          ) : null}
        </>
      ) : null}
      {status ? <Text style={styles.muted} accessibilityLiveRegion="polite">{status}</Text> : null}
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
