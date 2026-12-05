import { StyleSheet, View } from 'react-native';
import { useTheme } from '@/hooks/useTheme';
import { radius, spacing } from '@/constants/theme';

export function LoadingSkeleton({ label, cards = 2 }: { label: string; cards?: number }) {
  const { colors } = useTheme();
  return (
    <View style={styles.stack} accessible accessibilityRole="progressbar" accessibilityLabel={label} accessibilityState={{ busy: true }}>
      {Array.from({ length: cards }, (_, index) => (
        <View key={index} style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          <View style={[styles.line, styles.short, { backgroundColor: colors.border }]} />
          <View style={[styles.line, { backgroundColor: colors.surfaceAlt }]} />
          <View style={[styles.line, styles.medium, { backgroundColor: colors.surfaceAlt }]} />
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: spacing.md },
  card: { gap: spacing.sm, borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, padding: spacing.lg },
  line: { height: 12, borderRadius: radius.sm },
  short: { width: '42%', height: 16 },
  medium: { width: '68%' },
});
