import { PermissionStatus } from 'expo';
import { Platform } from 'react-native';
import { AndroidImportance } from 'expo-notifications';
import * as Notifications from 'expo-notifications';
import {
  cancelDailyReminder,
  clearPendingReminder,
  DAILY_REMINDER_ID,
  getDailyReminderTime,
  getReminderPermission,
  readPendingReminder,
  requestReminderPermission,
  scheduleDailyReminder,
  savePendingReminder,
  sendTestReminder,
  TEST_REMINDER_ID,
} from './reminderService';

jest.mock('react-native', () => ({ Platform: { OS: 'android', Version: 35 } }));
jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
jest.mock('expo', () => ({
  PermissionStatus: { UNDETERMINED: 'undetermined', GRANTED: 'granted' },
}));
jest.mock('expo-notifications', () => ({
  AndroidImportance: { NONE: 2, DEFAULT: 5 },
  IosAuthorizationStatus: { PROVISIONAL: 3 },
  SchedulableTriggerInputTypes: { DAILY: 'daily' },
  getAllScheduledNotificationsAsync: jest.fn(),
  getNotificationChannelsAsync: jest.fn(),
  setNotificationChannelAsync: jest.fn(),
  getPermissionsAsync: jest.fn(),
  requestPermissionsAsync: jest.fn(),
  scheduleNotificationAsync: jest.fn(),
  cancelScheduledNotificationAsync: jest.fn(),
}));

const getPermissions = jest.mocked(Notifications.getPermissionsAsync);
const requestPermission = jest.mocked(Notifications.requestPermissionsAsync);
const getChannels = jest.mocked(Notifications.getNotificationChannelsAsync);
const createChannel = jest.mocked(Notifications.setNotificationChannelAsync);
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
  getChannels.mockResolvedValue([]);
  createChannel.mockResolvedValue(null);
  listScheduled.mockResolvedValue([]);
});

afterEach(() => jest.restoreAllMocks());

it('starts off and reads settings without asking for permission', async () => {
  await expect(getDailyReminderTime()).resolves.toBeNull();
  await expect(getReminderPermission()).resolves.toBe(false);
  expect(requestPermission).not.toHaveBeenCalled();
  expect(schedule).not.toHaveBeenCalled();
});

it('creates the Android channel before asking for permission on enable', async () => {
  requestPermission.mockResolvedValueOnce(granted);
  await expect(requestReminderPermission()).resolves.toBe(true);

  expect(createChannel).toHaveBeenCalledWith('ojt-reminders', expect.objectContaining({ name: 'OJT reminders' }));
  expect(createChannel.mock.invocationCallOrder[0]).toBeLessThan(requestPermission.mock.invocationCallOrder[0]);
});

it('detects a channel blocked in Android settings even when the app has permission', async () => {
  getPermissions.mockResolvedValue(granted);
  const channel = { id: 'ojt-reminders', importance: AndroidImportance.NONE } as Notifications.NotificationChannel;
  getChannels.mockResolvedValue([channel]);
  createChannel.mockResolvedValue(channel);
  await expect(getReminderPermission()).resolves.toBe(false);
  await expect(requestReminderPermission()).resolves.toBe(false);
  expect(requestPermission).not.toHaveBeenCalled();
});

it('can enable a reminder even when Android cannot list the existing schedule', async () => {
  listScheduled.mockRejectedValueOnce(new Error('Failed to fetch scheduled notifications'));
  requestPermission.mockResolvedValueOnce(granted);

  await expect(getDailyReminderTime()).rejects.toThrow('Failed to fetch scheduled notifications');
  await expect(requestReminderPermission()).resolves.toBe(true);
  await scheduleDailyReminder('18:00');
  expect(schedule).toHaveBeenCalledWith(expect.objectContaining({ identifier: DAILY_REMINDER_ID }));
});

it('keeps an explicit enable request available after the user leaves to grant permission', async () => {
  await expect(readPendingReminder()).resolves.toBeNull();
  await savePendingReminder('19:25');
  await expect(readPendingReminder()).resolves.toBe('19:25');
  await clearPendingReminder();
  await expect(readPendingReminder()).resolves.toBeNull();
});

it.each([24, 26, 30])('does not request runtime notification permission on Android API %s', async (version) => {
  jest.replaceProperty(Platform, 'Version', version);
  await expect(requestReminderPermission()).resolves.toBe(false);
  expect(requestPermission).not.toHaveBeenCalled();
  expect(createChannel).toHaveBeenCalledTimes(version >= 26 ? 1 : 0);

  getPermissions.mockResolvedValue(granted);
  await expect(requestReminderPermission()).resolves.toBe(true);
  await sendTestReminder();
  expect(schedule).toHaveBeenCalledWith(expect.objectContaining({
    identifier: TEST_REMINDER_ID,
    trigger: version >= 26 ? { channelId: 'ojt-reminders' } : null,
  }));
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
  await expect(getDailyReminderTime()).resolves.toBe('19:25');
  await cancelDailyReminder();
  expect(cancel).toHaveBeenCalledWith(DAILY_REMINDER_ID);
  await expect(getDailyReminderTime()).resolves.toBeNull();
});
