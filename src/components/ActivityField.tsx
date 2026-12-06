import { useMemo, useState } from 'react';
import { Keyboard, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { BottomSheet } from '@/components/BottomSheet';
import { Button, FormField } from '@/components/FormField';
import { useTheme } from '@/hooks/useTheme';
import {
  fontSize,
  fontWeight,
  HIT_SIZE,
  radius,
  scaledLine,
  spacing,
} from '@/constants/theme';

interface ActivityFieldProps {
  value: string;
  onChange: (value: string) => void;
  /** The form's submit label, so the sheet explains when the text is saved. */
  saveLabel: string;
}

/**
 * The day's free-text activity, edited in its own sheet.
 *
 * The inline notes field used to sit at the bottom of the Log a Day scroll
 * view, where the Android keyboard covered it. Moving the editor into a
 * keyboard-aware sheet keeps the text area, its caret, and the Done button in
 * view while typing, and leaves the form card as a readable preview.
 *
 * The value still travels through the existing `notes` field and database
 * column, so sync and the PDF's Daily Experience column need no migration.
 */
export function ActivityField({ value, onChange, saveLabel }: ActivityFieldProps) {
  const { colors: c } = useTheme();
  const styles = useMemo(() => createStyles(c), [c]);
  const [visible, setVisible] = useState(false);
  const [draft, setDraft] = useState(value);

  const hasValue = value.trim().length > 0;

  const open = () => {
    setDraft(value);
    setVisible(true);
  };

  const close = () => {
    Keyboard.dismiss();
    setVisible(false);
  };

  const done = () => {
    onChange(draft.trim());
    Keyboard.dismiss();
    setVisible(false);
  };

  return (
    <>
      <View style={styles.field}>
        <Text style={styles.label}>Daily activity (optional)</Text>

        <Pressable
          onPress={open}
          accessibilityRole="button"
          accessibilityLabel={hasValue ? `Daily activity: ${value.trim()}` : 'Add activity'}
          accessibilityHint={
            hasValue
              ? 'Opens a sheet where you can change what you worked on'
              : 'Opens a sheet where you can describe what you worked on'
          }
          style={({ pressed }) => [
            styles.card,
            pressed && styles.cardPressed,
          ]}
        >
          <View style={[styles.icon, { backgroundColor: hasValue ? c.primarySoft : c.surfaceAlt }]}>
            <Ionicons
              name={hasValue ? 'create-outline' : 'add'}
              size={20}
              color={hasValue ? c.primaryOnSoft : c.textMuted}
            />
          </View>

          <View style={styles.copy}>
            {hasValue ? (
              <Text style={styles.value} numberOfLines={2}>{value.trim()}</Text>
            ) : (
              <Text style={styles.add}>Add activity</Text>
            )}
            <Text style={styles.hint}>
              {hasValue ? 'Tap to edit' : 'What did you work on that day?'}
            </Text>
          </View>

          <Ionicons name="chevron-forward" size={18} color={c.textMuted} />
        </Pressable>
      </View>

      <BottomSheet
        visible={visible}
        onClose={close}
        title="Daily activity"
        keyboardAware
      >
        <View style={styles.sheet}>
          <FormField
            label="What did you work on?"
            value={draft}
            onChangeText={setDraft}
            multiline
            numberOfLines={5}
            style={styles.input}
            placeholder="For example: Built the enrollment form and tested it with sample records."
            hint={`This activity is saved when you tap ${saveLabel}.`}
            autoCapitalize="sentences"
            textAlignVertical="top"
          />

          <Button
            label="Done"
            onPress={done}
            fullWidth
            accessibilityHint={`Applies this activity to the day. Tap ${saveLabel} to save the whole day.`}
          />
          <Button label="Cancel" onPress={close} variant="secondary" fullWidth />
        </View>
      </BottomSheet>
    </>
  );
}

const createStyles = (c: ReturnType<typeof useTheme>['colors']) =>
  StyleSheet.create({
    field: { gap: spacing.xs },
    label: {
      fontSize: fontSize.sm,
      fontWeight: fontWeight.semibold,
      color: c.textMuted,
    },
    card: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.md,
      minHeight: HIT_SIZE,
      padding: spacing.md,
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: radius.md,
      backgroundColor: c.surface,
    },
    cardPressed: {
      backgroundColor: c.primarySoft,
      borderColor: c.primaryOutline,
    },
    icon: {
      width: 40,
      height: 40,
      borderRadius: 20,
      alignItems: 'center',
      justifyContent: 'center',
    },
    copy: { flex: 1, gap: spacing.xxs },
    value: {
      fontSize: fontSize.sm,
      color: c.text,
      lineHeight: scaledLine(fontSize.sm, 1.45),
    },
    add: {
      fontSize: fontSize.md,
      fontWeight: fontWeight.semibold,
      color: c.primary,
    },
    hint: {
      fontSize: fontSize.xs,
      color: c.textMuted,
    },
    sheet: { gap: spacing.md, paddingBottom: spacing.sm },
    input: {
      minHeight: 128,
      maxHeight: 220,
      textAlignVertical: 'top',
    },
  });
