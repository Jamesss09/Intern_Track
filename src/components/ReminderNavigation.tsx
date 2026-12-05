import { useEffect } from 'react';
import { router, useRootNavigationState, useSegments } from 'expo-router';
import * as Notifications from 'expo-notifications';
import { useApp } from '@/hooks/useApp';
import { DAILY_REMINDER_ID } from '@/services/reminderService';

export function ReminderNavigation() {
  const { status } = useApp();
  const navigation = useRootNavigationState();
  const [route] = useSegments();
  const response = Notifications.useLastNotificationResponse();

  useEffect(() => {
    Notifications.setNotificationHandler({
      handleNotification: async (notification) => {
        const reminder = notification.request.identifier === DAILY_REMINDER_ID;
        return {
          shouldShowBanner: reminder,
          shouldShowList: reminder,
          shouldPlaySound: reminder,
          shouldSetBadge: false,
        };
      },
    });
    return () => Notifications.setNotificationHandler(null);
  }, []);

  useEffect(() => {
    if (!navigation?.key || status !== 'authenticated' || !route || route === '(auth)') return;
    if (
      response?.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER ||
      response.notification.request.identifier !== DAILY_REMINDER_ID
    ) return;

    // Wait for the initial sign-in redirect to settle so Back returns to the app.
    Notifications.clearLastNotificationResponse();
    if (route !== 'add-record') router.push('/add-record');
  }, [navigation?.key, response, route, status]);

  return null;
}
