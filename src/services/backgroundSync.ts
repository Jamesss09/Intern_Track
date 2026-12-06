/**
 * Periodic cloud synchronization while the app is not open.
 *
 * `expo-background-task` schedules an inexact Android WorkManager / iOS BGTask
 * pass, with 15 minutes as the minimum the operating system will honor. The task
 * is defined at module scope because a background launch mounts no React tree,
 * then claimed and released through `syncInBackground`.
 *
 * This is a safety net, not the primary path: the foreground retry loop, network
 * listener, and post-save sync still do the immediate work. Android cancels
 * scheduled work when the user force-stops the app, and no API can override
 * that; the Settings screen and mutation results therefore never promise more
 * than "will retry".
 */

import { Platform } from 'react-native';
import * as BackgroundTask from 'expo-background-task';
import * as TaskManager from 'expo-task-manager';
import * as authService from '@/services/authService';
import { getSyncSnapshot, syncInBackground } from '@/services/syncService';

export const BACKGROUND_SYNC_TASK = 'interntrack-background-sync';
const MINIMUM_INTERVAL_MINUTES = 15;

if (Platform.OS !== 'web' && !TaskManager.isTaskDefined(BACKGROUND_SYNC_TASK)) {
  TaskManager.defineTask(BACKGROUND_SYNC_TASK, async () => {
    try {
      const user = await authService.restoreSession();
      if (!user) return BackgroundTask.BackgroundTaskResult.Success;

      await syncInBackground(user.id);
      // A pass can finish with an upload still waiting. Reporting `Failed`
      // lets the OS retry on its next window instead of waiting a full day.
      return getSyncSnapshot().status === 'error'
        ? BackgroundTask.BackgroundTaskResult.Failed
        : BackgroundTask.BackgroundTaskResult.Success;
    } catch {
      return BackgroundTask.BackgroundTaskResult.Failed;
    }
  });
}

/** Registers once per install; safe to call on every sign-in. */
export const registerBackgroundSync = async (): Promise<void> => {
  if (Platform.OS === 'web') return;
  try {
    const status = await BackgroundTask.getStatusAsync();
    if (status !== BackgroundTask.BackgroundTaskStatus.Available) return;
    if (await TaskManager.isTaskRegisteredAsync(BACKGROUND_SYNC_TASK)) return;
    await BackgroundTask.registerTaskAsync(BACKGROUND_SYNC_TASK, {
      minimumInterval: MINIMUM_INTERVAL_MINUTES,
    });
  } catch {
    // Expo Go, a restricted device, or a vendor battery manager can refuse
    // registration. Foreground synchronization still works without it.
  }
};

/** Stops wakes after sign-out; the next sign-in registers again. */
export const unregisterBackgroundSync = async (): Promise<void> => {
  if (Platform.OS === 'web') return;
  try {
    if (await TaskManager.isTaskRegisteredAsync(BACKGROUND_SYNC_TASK)) {
      await BackgroundTask.unregisterTaskAsync(BACKGROUND_SYNC_TASK);
    }
  } catch {
    // Nothing to unregister, or the scheduler is unavailable.
  }
};
