import { Platform } from 'react-native';
import { AndroidImportance, IosAuthorizationStatus } from 'expo-notifications';
import * as Notifications from 'expo-notifications';

export const DAILY_REMINDER_ID = 'daily-ojt-reminder';
const CHANNEL_ID = 'ojt-reminders';
const REMINDER_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

const allowsNotifications = (permissions: Notifications.NotificationPermissionsStatus) =>
  permissions.granted || permissions.ios?.status === IosAuthorizationStatus.PROVISIONAL;

const channelAllowsNotifications = async () => {
  if (Platform.OS !== 'android') return true;
  const channel = await Notifications.getNotificationChannelAsync(CHANNEL_ID);
  return channel?.importance !== AndroidImportance.NONE;
};

export const getDailyReminder = async () => {
  const [requests, permissions, channelAllowed] = await Promise.all([
    Notifications.getAllScheduledNotificationsAsync(),
    Notifications.getPermissionsAsync(),
    channelAllowsNotifications(),
  ]);
  const time = requests.find(({ identifier }) => identifier === DAILY_REMINDER_ID)?.content.data?.time;
  return {
    scheduledTime: typeof time === 'string' && REMINDER_TIME.test(time) ? time : null,
    allowed: allowsNotifications(permissions) && channelAllowed,
  };
};

export const requestReminderPermission = async () => {
  if (Platform.OS === 'android') {
    // Android 13+ needs a channel before the permission prompt.
    await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
      name: 'OJT reminders',
      importance: AndroidImportance.DEFAULT,
    });
  }

  let permissions = await Notifications.getPermissionsAsync();
  if (!allowsNotifications(permissions) && permissions.canAskAgain) {
    permissions = await Notifications.requestPermissionsAsync({
      ios: { allowAlert: true, allowSound: true },
    });
  }
  return allowsNotifications(permissions) && await channelAllowsNotifications();
};

export const scheduleDailyReminder = async (time: string) => {
  if (!REMINDER_TIME.test(time)) throw new Error('Choose a valid reminder time.');
  const [hour, minute] = time.split(':').map(Number);
  // The same identifier replaces the pending request when the time changes.
  await Notifications.scheduleNotificationAsync({
    identifier: DAILY_REMINDER_ID,
    content: { title: 'InternTrack', body: 'Time to log your OJT hours.', sound: 'default', data: { time } },
    trigger: {
      type: Notifications.SchedulableTriggerInputTypes.DAILY,
      channelId: CHANNEL_ID,
      hour,
      minute,
    },
  });
};

export const cancelDailyReminder = () => Notifications.cancelScheduledNotificationAsync(DAILY_REMINDER_ID);
