import { PermissionStatus } from 'expo';
import { AndroidImportance } from 'expo-notifications';
import * as Notifications from 'expo-notifications';
import {
  cancelDailyReminder,
  DAILY_REMINDER_ID,
  getDailyReminder,
  requestReminderPermission,
  scheduleDailyReminder,
} from './reminderService';

jest.mock('react-native', () => ({ Platform: { OS: 'android' } }));
jest.mock('expo', () => ({
  PermissionStatus: { UNDETERMINED: 'undetermined', GRANTED: 'granted' },
}));
jest.mock('expo-notifications', () => ({
  AndroidImportance: { NONE: 2, DEFAULT: 5 },
  IosAuthorizationStatus: { PROVISIONAL: 3 },
  SchedulableTriggerInputTypes: { DAILY: 'daily' },
  getAllScheduledNotificationsAsync: jest.fn(),
  getNotificationChannelAsync: jest.fn(),
  setNotificationChannelAsync: jest.fn(),
  getPermissionsAsync: jest.fn(),
  requestPermissionsAsync: jest.fn(),
  scheduleNotificationAsync: jest.fn(),
  cancelScheduledNotificationAsync: jest.fn(),
}));

const getPermissions = jest.mocked(Notifications.getPermissionsAsync);
const requestPermission = jest.mocked(Notifications.requestPermissionsAsync);
const getChannel = jest.mocked(Notifications.getNotificationChannelAsync);
const listScheduled = jest.mocked(Notifications.getAllScheduledNotificationsAsync);
const schedule = jest.mocked(Notifications.scheduleNotificationAsync);

const denied = {
  granted: false,
  canAskAgain: true,
  status: PermissionStatus.UNDETERMINED,
  expires: 'never',
} as const satisfies Notifications.NotificationPermissionsStatus;

const granted = {
  ...denied,
  granted: true,
  status: PermissionStatus.GRANTED,
} as const satisfies Notifications.NotificationPermissionsStatus;

beforeEach(() => {
  getPermissions.mockResolvedValue(denied);
  getChannel.mockResolvedValue(null);
  listScheduled.mockResolvedValue([]);
});

it('starts off and reads settings without asking for permission', async () => {
  await expect(getDailyReminder()).resolves.toEqual({ scheduledTime: null, allowed: false });
  expect(requestPermission).not.toHaveBeenCalled();
  expect(schedule).not.toHaveBeenCalled();
});

it('creates the Android channel before asking for permission on enable', async () => {
  requestPermission.mockResolvedValueOnce(granted);
  await expect(requestReminderPermission()).resolves.toBe(true);

  const createChannel = jest.mocked(Notifications.setNotificationChannelAsync);
  expect(createChannel).toHaveBeenCalledWith('ojt-reminders', expect.objectContaining({ name: 'OJT reminders' }));
  expect(createChannel.mock.invocationCallOrder[0]).toBeLessThan(requestPermission.mock.invocationCallOrder[0]);
});

it('detects a channel blocked in Android settings even when the app has permission', async () => {
  getPermissions.mockResolvedValue(granted);
  getChannel.mockResolvedValue({ importance: AndroidImportance.NONE } as Notifications.NotificationChannel);
  await expect(requestReminderPermission()).resolves.toBe(false);
  expect(requestPermission).not.toHaveBeenCalled();
});

it('uses one daily request when the time changes, recovers the scheduled time, and cancels only that request', async () => {
  const pending = new Map<string, Notifications.NotificationRequest>();
  schedule.mockImplementation(async (request) => {
    const stored = request as Notifications.NotificationRequest;
    pending.set(stored.identifier, stored);
    return stored.identifier;
  });
  listScheduled.mockImplementation(async () => [...pending.values()]);
  const cancel = jest.mocked(Notifications.cancelScheduledNotificationAsync);
  cancel.mockImplementation(async (identifier) => { pending.delete(identifier); });
  getPermissions.mockResolvedValue(granted);

  await scheduleDailyReminder('18:00');
  await scheduleDailyReminder('19:25');
  expect([...pending.keys()]).toEqual([DAILY_REMINDER_ID]);
  expect(schedule).toHaveBeenLastCalledWith(expect.objectContaining({
    identifier: DAILY_REMINDER_ID,
    trigger: { type: 'daily', hour: 19, minute: 25, channelId: 'ojt-reminders' },
  }));
  await expect(getDailyReminder()).resolves.toEqual({ scheduledTime: '19:25', allowed: true });
  await cancelDailyReminder();
  expect(cancel).toHaveBeenCalledWith(DAILY_REMINDER_ID);
  await expect(getDailyReminder()).resolves.toEqual({ scheduledTime: null, allowed: true });
});
