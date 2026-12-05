import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { AccessibilityInfo, Animated, Platform, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '@/hooks/useTheme';
import { useReduceMotion } from '@/hooks/useReduceMotion';
import { fontSize, fontWeight, radius, spacing } from '@/constants/theme';

const ToastContext = createContext<(message: string) => void>(() => undefined);

export const useToast = () => useContext(ToastContext);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<{ message: string } | null>(null);
  const showToast = useCallback((message: string) => {
    setToast({ message });
    if (Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(message);
  }, []);
  const reduceMotion = useReduceMotion();
  const [progress] = useState(() => new Animated.Value(0));
  const { colors, elevation } = useTheme();
  const { top } = useSafeAreaInsets();

  useEffect(() => {
    if (!toast) return;
    if (reduceMotion) {
      const timer = setTimeout(() => setToast(null), 3000);
      return () => clearTimeout(timer);
    }
    progress.setValue(0);
    const animation = Animated.sequence([
      Animated.timing(progress, { toValue: 1, duration: 160, useNativeDriver: true, isInteraction: false }),
      Animated.delay(2800),
      Animated.timing(progress, { toValue: 0, duration: 140, useNativeDriver: true, isInteraction: false }),
    ]);
    animation.start(({ finished }) => { if (finished) setToast(null); });
    return () => animation.stop();
  }, [progress, reduceMotion, toast]);

  return (
    <ToastContext.Provider value={showToast}>
      <View style={styles.root}>
        {children}
        {toast ? (
          <Animated.View
            pointerEvents="none"
            accessibilityLiveRegion="polite"
            style={[
              styles.toast,
              elevation.md,
              { top: top + spacing.md, backgroundColor: colors.brandDark },
              !reduceMotion && {
                opacity: progress,
                transform: [{ translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [-8, 0] }) }],
              },
            ]}
          >
            <Ionicons name="checkmark-circle-outline" size={20} color={colors.onBrand} />
            <Text style={[styles.message, { color: colors.onBrand }]}>{toast.message}</Text>
          </Animated.View>
        ) : null}
      </View>
    </ToastContext.Provider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  toast: {
    position: 'absolute',
    alignSelf: 'center',
    maxWidth: '90%',
    zIndex: 20,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderRadius: radius.lg,
  },
  message: { flexShrink: 1, fontSize: fontSize.sm, fontWeight: fontWeight.semibold },
});
