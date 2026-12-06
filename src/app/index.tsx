import { Redirect } from 'expo-router';
import { StartupScreen } from '@/components/StartupScreen';
import { useApp } from '@/hooks/useApp';

export default function Index() {
  const { status, error, retryStartup } = useApp();
  if (status === 'loading') return <StartupScreen retry={error ? retryStartup : undefined} />;
  return <Redirect href={status === 'authenticated' ? '/(tabs)' : '/(auth)/login'} />;
}
