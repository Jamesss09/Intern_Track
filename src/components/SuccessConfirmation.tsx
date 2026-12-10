import { useEffect, useMemo, useState } from 'react';
import { Animated, StyleSheet, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { BottomSheet } from '@/components/BottomSheet';
import { Button } from '@/components/FormField';
import { useReduceMotion } from '@/hooks/useReduceMotion';
import { useTheme } from '@/hooks/useTheme';
import { fontSize, fontWeight, radius, scaledLine, spacing } from '@/constants/theme';

export interface Confirmation {
  title: string;
  message?: string;
  detail?: string;
  /** Contextual mark; the shared success check is the default. */
  icon?: keyof typeof Ionicons.glyphMap;
  onDone?: () => void;
}

/**
 * The single success acknowledgment for deliberate actions: saving a profile,
 * logging a day, exporting a PDF, or sending an auth email.
 *
 * The content is deliberately more than a line of text. A saved PDF and a
 * confirmed email are moments where the student needs to know the action
 * actually finished, so the mark, the title and the detail read as one
 * deliberate confirmation rather than a toast that happened to stay open.
 */
export function SuccessConfirmation({ confirmation, onDone }: {
  confirmation: Confirmation | null;
  onDone: () => void;
}) {
  const { colors: c } = useTheme();
  const reduceMotion = useReduceMotion();
  const styles = useMemo(() => createStyles(c), [c]);
  const [scale] = useState(() => new Animated.Value(0));
  const [opacity] = useState(() => new Animated.Value(0));

  useEffect(() => {
    if (!confirmation) return;

    if (reduceMotion) {
      scale.setValue(1);
      opacity.setValue(1);
      return;
    }

    scale.setValue(0.72);
    opacity.setValue(0);
    Animated.parallel([
      Animated.spring(scale, {
        toValue: 1,
        damping: 14,
        stiffness: 180,
        mass: 0.8,
        useNativeDriver: true,
      }),
      Animated.timing(opacity, {
        toValue: 1,
        duration: 180,
        useNativeDriver: true,
      }),
    ]).start();
  }, [confirmation, opacity, reduceMotion, scale]);

  return (
    <BottomSheet visible={confirmation !== null} onClose={onDone}>
      {confirmation ? (
        <View style={styles.content}>
          <Animated.View
            style={[styles.badge, { opacity, transform: [{ scale }] }]}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
          >
            <Ionicons name={confirmation.icon ?? 'checkmark'} size={38} color={c.success} />
          </Animated.View>

          <Text style={styles.title} accessibilityRole="header" accessibilityLiveRegion="polite">
            {confirmation.title}
          </Text>

          {confirmation.detail ? (
            <View style={styles.detailCard}>
              <Text selectable style={styles.detail}>{confirmation.detail}</Text>
            </View>
          ) : null}

          {confirmation.message ? (
            <Text style={styles.message}>{confirmation.message}</Text>
          ) : null}

          <Button label="Done" onPress={onDone} fullWidth />
        </View>
      ) : null}
    </BottomSheet>
  );
}

const createStyles = (c: ReturnType<typeof useTheme>['colors']) =>
  StyleSheet.create({
    content: {
      alignItems: 'stretch',
      gap: spacing.md,
      paddingTop: spacing.xs,
      paddingBottom: spacing.sm,
    },
    badge: {
      alignSelf: 'center',
      width: 76,
      height: 76,
      borderRadius: 38,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: c.successSoft,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.success,
      marginTop: spacing.sm,
      marginBottom: spacing.xs,
    },
    title: {
      fontSize: fontSize.xl,
      fontWeight: fontWeight.bold,
      color: c.text,
      textAlign: 'center',
      paddingHorizontal: spacing.md,
    },
    detailCard: {
      backgroundColor: c.surfaceAlt,
      borderRadius: radius.md,
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.md,
    },
    detail: {
      fontSize: fontSize.sm,
      fontWeight: fontWeight.semibold,
      color: c.text,
      textAlign: 'center',
    },
    message: {
      fontSize: fontSize.sm,
      color: c.textMuted,
      textAlign: 'center',
      lineHeight: scaledLine(fontSize.sm, 1.5),
      paddingHorizontal: spacing.sm,
    },
  });
