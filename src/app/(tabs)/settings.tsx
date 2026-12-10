import { useMemo, useState } from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import { Link } from 'expo-router';
import Ionicons from '@expo/vector-icons/Ionicons';
import * as Application from 'expo-application';
import Constants from 'expo-constants';
import { useApp } from '@/hooks/useApp';
import { useTheme } from '@/hooks/useTheme';
import { BottomSheet } from '@/components/BottomSheet';
import { Button, FormField } from '@/components/FormField';
import { ListRow } from '@/components/ListRow';
import { ScreenHeader } from '@/components/ScreenHeader';
import { ReminderSettings } from '@/components/ReminderSettings';
import { formatShortDate } from '@/utils/dateFormatter';
import { formatHoursHuman } from '@/utils/progressCalculator';
import { contentWidth, fontSize, fontWeight, radius, scaledLine, spacing } from '@/constants/theme';

/**
 * Developer credit. Kept as a constant rather than read from `app.json` so it
 * renders identically in Expo Go and in a standalone build, where the embedded
 * config can differ.
 */
const DEVELOPER_NAME = 'James Carl Enquig';

/**
 * The visible version string.
 *
 * `expoConfig.version` is the same in every preview build until the version is
 * bumped, so it cannot distinguish build 16 from build 17 on a tester's phone.
 * The native build number can, and that is what a support report needs. Both
 * native fields are null in Expo Go, where the embedded config is the only
 * source.
 */
const APP_VERSION =
  Application.nativeApplicationVersion ?? Constants.expoConfig?.version ?? 'Unknown';
const APP_BUILD = Application.nativeBuildVersion;
const APP_VERSION_LABEL = APP_BUILD ? `${APP_VERSION} (${APP_BUILD})` : APP_VERSION;

/**
 * Everything that is not the student's identity or their own hours.
 *
 * Profile keeps who you are and what you have logged. This keeps the settings
 * that apply to the app: appearance, the placement itself, security, the data
 * on the device, and who built it. Splitting them means neither screen is a
 * scroll of unrelated cards.
 */
export default function SettingsScreen() {
  const { internship, deleteAccount, sync } = useApp();
  const { colors: c, elevation, mode, preference, setPreference } = useTheme();
  const styles = useMemo(() => createStyles(c), [c]);

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const confirmDelete = () => {
    // Password re-entry, not just OK/Cancel: an unlocked phone is otherwise
    // enough to erase a whole term of logs in two taps.
    setDeletePassword('');
    setDeleteError(null);
    setDeleteOpen(true);
  };

  const submitDelete = async () => {
    if (!deletePassword) {
      setDeleteError('Enter your password to confirm.');
      return;
    }
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      await deleteAccount(deletePassword);
      setDeleteOpen(false);
    } catch (reason) {
      setDeleteError(
        reason instanceof Error ? reason.message : 'Could not delete your account.',
      );
    } finally {
      setDeleteBusy(false);
    }
  };

  const isDark = mode === 'dark';

  return (
    <View style={styles.flex}>
      <ScreenHeader title="Settings" />

      <ScrollView contentContainerStyle={styles.container}>
        {/* 1 — Appearance */}
        <View style={[styles.card, elevation.sm]}>
          <Text style={styles.cardTitle}>Appearance</Text>
          <View style={styles.themeRow}>
            <View style={styles.themeText}>
              <Text style={styles.themeLabel}>Dark mode</Text>
              <Text style={styles.muted}>
                {preference === 'system' ? 'Following your device setting' : `Always ${isDark ? 'dark' : 'light'}`}
              </Text>
            </View>
            <Switch
              value={isDark}
              onValueChange={(next) => setPreference(next ? 'dark' : 'light')}
              trackColor={{ false: c.border, true: c.primary }}
              thumbColor={isDark ? c.onPrimary : c.surface}
              accessibilityLabel="Dark mode"
              accessibilityHint="Switch between the dark and light appearance"
            />
          </View>
          {preference !== 'system' ? (
            <Pressable
              onPress={() => setPreference('system')}
              style={styles.resetLink}
              accessibilityRole="button"
              accessibilityLabel="Follow device setting"
            >
              <Ionicons name="phone-portrait-outline" size={15} color={c.primary} />
              <Text style={styles.resetText}>Follow device setting</Text>
            </Pressable>
          ) : null}
        </View>

        {Platform.OS === 'android' || Platform.OS === 'ios' ? (
          <View style={[styles.card, elevation.sm]}>
            <Text style={styles.cardTitle}>Reminders</Text>
            <ReminderSettings />
          </View>
        ) : null}

        <View style={[styles.card, elevation.sm]}>
          <Text style={styles.cardTitle}>OJT details</Text>
          {internship ? (
            <View style={styles.rows}>
              <ListRow icon="business-outline" label="Company" value={internship.company_name} />
              <ListRow icon="briefcase-outline" label="Position" value={internship.position} />
              <ListRow
                icon="time-outline"
                label="Required hours"
                value={formatHoursHuman(internship.required_hours)}
              />
              <ListRow
                icon="calendar-outline"
                label="Period"
                // Short form, because `ListRow` caps its value at one line and
                // "28 September 2026 - 15 January 2027" would be clipped.
                value={`${formatShortDate(internship.start_date)} – ${
                  internship.end_date ? formatShortDate(internship.end_date) : 'Ongoing'
                }`}
              />
              <Link href="/internship-setup" asChild>
                <Button
                  label="Edit OJT details"
                  onPress={() => {}}
                  variant="secondary"
                  fullWidth
                />
              </Link>
            </View>
          ) : (
            <View style={styles.rows}>
              <Text style={styles.muted}>No placement set up yet.</Text>
              <Link href="/internship-setup" asChild>
                <Button label="Add OJT details" onPress={() => {}} fullWidth />
              </Link>
            </View>
          )}
        </View>

        <View style={[styles.card, elevation.sm]}>
          <Text style={styles.cardTitle}>Security</Text>
          <Link href="/change-password" asChild>
            <ListRow
              icon="lock-closed-outline"
              label="Change password"
              onPress={() => {}}
            />
          </Link>
        </View>

        <View style={[styles.card, elevation.sm]}>
          <Text style={styles.cardTitle}>Account</Text>
          {sync.conflicts > 0 ? (
            <>
              <Text style={styles.muted}>
                Some changes have two versions. Choose which version to keep.
              </Text>
              <Link href="/sync-conflicts" asChild>
                <Button
                  label="Review changes"
                  onPress={() => {}}
                  variant="secondary"
                  fullWidth
                />
              </Link>
            </>
          ) : null}
          {/*
            Delete Account keeps `danger` and Sign Out — now on Profile — stays
            `secondary`. Painting both red would flatten the difference between
            ending a session and erasing every logged hour.
          */}
          <Button label="Delete account" onPress={confirmDelete} variant="danger" fullWidth />
        </View>

        <View style={[styles.card, elevation.sm]}>
          <Text style={styles.cardTitle}>About</Text>
          <ListRow icon="information-circle-outline" label="App" value="InternTrack" />
          <ListRow icon="person-outline" label="Developer" value={DEVELOPER_NAME} />
          <ListRow icon="pricetag-outline" label="Version" value={APP_VERSION_LABEL} />
          <Text style={styles.muted}>
            Log your OJT hours and save school forms, even offline.
          </Text>
        </View>
      </ScrollView>

      <BottomSheet
        visible={deleteOpen}
        onClose={() => {
          if (!deleteBusy) setDeleteOpen(false);
        }}
        title="Delete your account?"
        keyboardAware
      >
        <View style={styles.sheet}>
          <Text style={styles.muted}>
            This permanently deletes your account, OJT details, and logged days from this
            device and your online account. Save a PDF from Records first if you need a copy.
          </Text>
          <FormField
            label="Password"
            placeholder="Enter your password"
            secureTextEntry
            autoCapitalize="none"
            autoComplete="current-password"
            value={deletePassword}
            onChangeText={(text) => {
              setDeletePassword(text);
              setDeleteError(null);
            }}
            error={deleteError ?? undefined}
            editable={!deleteBusy}
          />
          <Button
            label="Delete permanently"
            onPress={() => void submitDelete()}
            variant="danger"
            loading={deleteBusy}
            fullWidth
          />
          <Button
            label="Cancel"
            onPress={() => setDeleteOpen(false)}
            variant="secondary"
            disabled={deleteBusy}
            fullWidth
          />
        </View>
      </BottomSheet>
    </View>
  );
}

const createStyles = (c: ReturnType<typeof useTheme>['colors']) =>
  StyleSheet.create({
    flex: { flex: 1, backgroundColor: c.bg },
    container: {
      ...contentWidth,
      padding: spacing.lg,
      gap: spacing.lg,
      paddingBottom: spacing.xxxl,
    },
    card: {
      backgroundColor: c.surface,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      padding: spacing.lg,
      gap: spacing.md,
    },
    cardTitle: {
      fontSize: fontSize.md,
      fontWeight: fontWeight.semibold,
      color: c.text,
    },

    rows: { gap: spacing.xs },

    muted: {
      fontSize: fontSize.sm,
      color: c.textMuted,
      lineHeight: scaledLine(fontSize.sm, 1.5),
    },

    themeRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.lg,
    },
    themeText: { flex: 1, gap: 2 },
    themeLabel: {
      fontSize: fontSize.md,
      fontWeight: fontWeight.semibold,
      color: c.text,
    },
    resetLink: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
      alignSelf: 'flex-start',
      paddingVertical: spacing.xs,
    },
    resetText: {
      fontSize: fontSize.sm,
      fontWeight: fontWeight.medium,
      color: c.primary,
    },
    sheet: { gap: spacing.md, paddingBottom: spacing.sm },
  });
