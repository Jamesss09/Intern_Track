import type { ReactNode } from 'react';
import { useMemo } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '@/hooks/useTheme';
import { useReduceMotion } from '@/hooks/useReduceMotion';
import { contentWidth, fontSize, fontWeight, radius, spacing } from '@/constants/theme';

interface BottomSheetProps {
  visible: boolean;
  onClose: () => void;
  title?: string;
  /**
   * Lifts the sheet above the keyboard. Required for any sheet that contains a
   * text input: Expo apps are edge-to-edge on Android, so the window no longer
   * resizes and a bottom-anchored sheet would sit behind the keyboard.
   */
  keyboardAware?: boolean;
  children: ReactNode;
}

/**
 * In-app sheets: the records filter, and confirmations.
 *
 * This exists for the cases the OS does not cover — chiefly choosing filter
 * criteria, and any branded row that previews something before the student
 * commits to it. Note that it is *not* the file share sheet: exporting is a pair
 * of real platform actions now, Save File and Print, on a screen of their own
 * rather than behind a sheet. See `pdfService`.
 *
 * A `Modal` rather than an absolutely-positioned overlay, so the Android back
 * button closes it — `onRequestClose` is mandatory on Android and a modal
 * without it makes the hardware back button exit the app instead.
 */
export const BottomSheet = ({
  visible,
  onClose,
  title,
  keyboardAware = false,
  children,
}: BottomSheetProps) => {
  const { colors: c, elevation } = useTheme();
  const reduceMotion = useReduceMotion();
  const insets = useSafeAreaInsets();
  const styles = useMemo(() => createStyles(c), [c]);

  const body = (
    <>
      {/* Tapping the scrim dismisses. It sits behind the sheet, so a press
          that starts on the sheet never reaches it. */}
      <Pressable
        style={styles.scrim}
        onPress={onClose}
        accessibilityRole="button"
        accessibilityLabel="Close"
      />

      <View
        style={[styles.sheet, elevation.lg, { paddingBottom: insets.bottom + spacing.lg }]}
        // Keeps VoiceOver inside the sheet instead of reading the screen behind
        // the scrim. Android's modal already blocks interaction, but the
        // accessibility tree is a separate concern.
        accessibilityViewIsModal
        importantForAccessibility="yes"
      >
        <View style={styles.grabber} />

        {title ? <Text style={styles.title}>{title}</Text> : null}

        <ScrollView
          style={styles.body}
          contentContainerStyle={styles.bodyContent}
          showsVerticalScrollIndicator={false}
          // Capped so a long filter list cannot grow past the screen; the
          // sheet is a picker, not a page.
          bounces={false}
          keyboardShouldPersistTaps={keyboardAware ? 'handled' : 'never'}
          keyboardDismissMode={keyboardAware ? 'on-drag' : 'none'}
        >
          {children}
        </ScrollView>
      </View>
    </>
  );

  return (
    <Modal
      visible={visible}
      transparent
      animationType={reduceMotion ? 'none' : 'slide'}
      onRequestClose={onClose}
      statusBarTranslucent
    >
      {keyboardAware ? (
        <KeyboardAvoidingView style={styles.backdrop} behavior="padding">
          {body}
        </KeyboardAvoidingView>
      ) : (
        <View style={styles.backdrop}>{body}</View>
      )}
    </Modal>
  );
};

const createStyles = (c: ReturnType<typeof useTheme>['colors']) =>
  StyleSheet.create({
    backdrop: { flex: 1, justifyContent: 'flex-end' },
    scrim: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      backgroundColor: 'rgba(10, 8, 20, 0.55)',
    },
    sheet: {
      // Capped and centred: a full-width sheet on a 1024 dp tablet is a
      // letterbox, not a sheet. `alignSelf` does the centring because the
      // backdrop is a column with `justifyContent: 'flex-end'`.
      ...contentWidth,
      backgroundColor: c.surface,
      borderTopLeftRadius: radius.xl,
      borderTopRightRadius: radius.xl,
      paddingTop: spacing.sm,
      maxHeight: '85%',
    },
    grabber: {
      alignSelf: 'center',
      width: 40,
      height: 4,
      borderRadius: 2,
      backgroundColor: c.borderStrong,
      marginBottom: spacing.md,
    },
    title: {
      fontSize: fontSize.lg,
      fontWeight: fontWeight.bold,
      color: c.text,
      paddingHorizontal: spacing.lg,
      paddingBottom: spacing.sm,
    },
    body: { flexGrow: 0 },
    bodyContent: { paddingHorizontal: spacing.lg, paddingBottom: spacing.md },
  });
