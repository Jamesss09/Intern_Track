import { useEffect, useRef, useState } from 'react';
import { Animated, Easing, Platform, StyleSheet } from 'react-native';
import { useTheme } from '@/hooks/useTheme';

export function ThemeRipple({ reduceMotion }: { reduceMotion: boolean }) {
  const { colors, mode } = useTheme();
  const previousMode = useRef(mode);
  const [progress] = useState(() => new Animated.Value(1));

  useEffect(() => {
    const changed = previousMode.current !== mode;
    previousMode.current = mode;
    if (!changed || reduceMotion) {
      progress.setValue(1);
      return;
    }

    progress.setValue(0);
    const ripple = Animated.timing(progress, {
      toValue: 1,
      duration: 360,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: Platform.OS !== 'web',
      isInteraction: false,
    });
    ripple.start();
    return () => ripple.stop();
  }, [mode, progress, reduceMotion]);

  if (reduceMotion) return null;
  return (
    <Animated.View
      pointerEvents="none"
      style={[styles.ripple, {
        backgroundColor: colors.primary,
        opacity: progress.interpolate({ inputRange: [0, 0.15, 1], outputRange: [0, 0.22, 0] }),
        transform: [{ scale: progress.interpolate({ inputRange: [0, 1], outputRange: [0.15, 2] }) }],
      }]}
    />
  );
}

const styles = StyleSheet.create({
  ripple: { position: 'absolute', top: 40, right: -65, width: 310, height: 310, borderRadius: 155, zIndex: 20 },
});
