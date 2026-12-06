import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, Text, View } from 'react-native';
import { BottomSheet } from '@/components/BottomSheet';
import { Button } from '@/components/FormField';
import { useTheme } from '@/hooks/useTheme';
import { fontSize, fontWeight, spacing } from '@/constants/theme';

export interface Confirmation {
  title: string;
  message?: string;
  detail?: string;
  onDone?: () => void;
}

export function SuccessConfirmation({ confirmation, onDone }: {
  confirmation: Confirmation | null;
  onDone: () => void;
}) {
  const { colors } = useTheme();
  return (
    <BottomSheet visible={confirmation !== null} title={confirmation?.title} onClose={onDone}>
      {confirmation ? (
        <View style={styles.content}>
          <Ionicons name="checkmark-circle-outline" size={34} color={colors.success} />
          {confirmation.detail ? (
            <Text selectable style={[styles.detail, { color: colors.text }]}>{confirmation.detail}</Text>
          ) : null}
          {confirmation.message ? (
            <Text style={[styles.message, { color: colors.textMuted }]}>{confirmation.message}</Text>
          ) : null}
          <Button label="Done" onPress={onDone} fullWidth />
        </View>
      ) : null}
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  content: { gap: spacing.md, paddingBottom: spacing.sm },
  detail: { fontSize: fontSize.md, fontWeight: fontWeight.semibold },
  message: { fontSize: fontSize.sm, lineHeight: 20 },
});
