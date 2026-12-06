import { ActivityIndicator, Image, StyleSheet, Text, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { Button } from '@/components/FormField';
import { useTheme } from '@/hooks/useTheme';
import { fontSize, fontWeight, radius, spacing } from '@/constants/theme';
import splashIcon from '../../assets/splash-icon.png';

export function StartupScreen({ retry }: { retry?: () => void }) {
  const { colors: c, mode } = useTheme();
  return (
    <View style={[styles.screen, { backgroundColor: c.bg }]}>
      <StatusBar style={mode === 'dark' ? 'light' : 'dark'} />
      <View style={[styles.mark, { backgroundColor: c.surface, borderColor: c.border }]}>
        <Image source={splashIcon} style={styles.logo} resizeMode="contain" accessible={false} />
      </View>
      <Text accessibilityRole="header" style={[styles.title, { color: c.text }]}>
        Intern<Text style={{ color: c.primary }}>Track</Text>
      </Text>
      {retry ? (
        <>
          <Text style={[styles.message, { color: c.textMuted }]}>Could not open your saved data.</Text>
          <Button label="Try again" onPress={retry} />
        </>
      ) : (
        <View style={styles.loading} accessibilityLiveRegion="polite">
          <ActivityIndicator size="small" color={c.primary} />
          <Text style={[styles.message, { color: c.textMuted }]}>Getting your logbook ready…</Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xl, gap: spacing.lg },
  mark: {
    width: 96, height: 96, alignItems: 'center', justifyContent: 'center',
    borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.xl,
  },
  logo: { width: 64, height: 64 },
  title: { fontSize: fontSize.display, fontWeight: fontWeight.bold, textAlign: 'center' },
  loading: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  message: { fontSize: fontSize.sm, flexShrink: 1, textAlign: 'center' },
});
