import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AndroidImportance, IosAuthorizationStatus } from 'expo-notifications';
import * as Notifications from 'expo-notifications';

export const DAILY_REMINDER_ID = 'daily-ojt-reminder';
export const TEST_REMINDER_ID = 'test-ojt-reminder';
const CHANNEL_ID = 'ojt-reminders';
const REMINDER_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const PENDING_REMINDER = '@interntrack/reminder-pending';

export const readPendingReminder = async () => {
  const time = await AsyncStorage.getItem(PENDING_REMINDER);
  return time && REMINDER_TIME.test(time) ? time : null;
};
export const savePendingReminder = (time: string) => AsyncStorage.setItem(PENDING_REMINDER, time);
export const clearPendingReminder = () => AsyncStorage.removeItem(PENDING_REMINDER);

const usesAndroidChannels = () => Platform.OS === 'android' && Number(Platform.Version) >= 26;

const allowsNotifications = (permissions: Notifications.NotificationPermissionsStatus) =>
  permissions.granted || permissions.ios?.status === IosAuthorizationStatus.PROVISIONAL;

export const getDailyReminderTime = async () => {
  const requests = await Notifications.getAllScheduledNotificationsAsync();
  const time = requests.find(({ identifier }) => identifier === DAILY_REMINDER_ID)?.content.data?.time;
  return typeof time === 'string' && REMINDER_TIME.test(time) ? time : null;
};

const deliveryAllowed = async (permissions: Notifications.NotificationPermissionsStatus) => {
  if (!allowsNotifications(permissions)) return false;
  if (!usesAndroidChannels()) return true;
  const channels = await Notifications.getNotificationChannelsAsync();
  return channels?.find(({ id }) => id === CHANNEL_ID)?.importance !== AndroidImportance.NONE;
};

export const getReminderPermission = async () => deliveryAllowed(await Notifications.getPermissionsAsync());

export const requestReminderPermission = async () => {
  let channel: Notifications.NotificationChannel | null = null;
  if (usesAndroidChannels()) {
    // Android 13+ needs a channel before the permission prompt.
    channel = await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
      name: 'OJT reminders',
      importance: AndroidImportance.DEFAULT,
    });
  }

  let permissions = await Notifications.getPermissionsAsync();
  const hasRuntimePrompt = Platform.OS !== 'android' || Number(Platform.Version) >= 33;
  if (hasRuntimePrompt && !allowsNotifications(permissions) && permissions.canAskAgain) {
    permissions = await Notifications.requestPermissionsAsync({
      ios: { allowAlert: true, allowSound: true },
    });
  }
  return allowsNotifications(permissions) && channel?.importance !== AndroidImportance.NONE;
};

const dailyTrigger = (time: string): Notifications.DailyTriggerInput => {
  if (!REMINDER_TIME.test(time)) throw new Error('Choose a valid reminder time.');
  const [hour, minute] = time.split(':').map(Number);
  return {
    type: Notifications.SchedulableTriggerInputTypes.DAILY,
    channelId: usesAndroidChannels() ? CHANNEL_ID : undefined,
    hour,
    minute,
  };
};

export const getNextReminderDate = async (time: string) => {
  const next = await Notifications.getNextTriggerDateAsync(dailyTrigger(time));
  return next === null ? null : new Date(next);
};

export const scheduleDailyReminder = async (time: string) => {
  // The same identifier replaces the pending request when the time changes.
  await Notifications.scheduleNotificationAsync({
    identifier: DAILY_REMINDER_ID,
    content: { title: 'InternTrack', body: 'Time to log your OJT hours.', sound: 'default', data: { time } },
    trigger: dailyTrigger(time),
  });
};

export const cancelDailyReminder = () => Notifications.cancelScheduledNotificationAsync(DAILY_REMINDER_ID);

export const sendTestReminder = () =>
  Notifications.scheduleNotificationAsync({
    identifier: TEST_REMINDER_ID,
    content: { title: 'InternTrack reminder test', body: 'Tap to open Log a Day.', sound: 'default' },
    trigger: usesAndroidChannels() ? { channelId: CHANNEL_ID } : null,
  });
