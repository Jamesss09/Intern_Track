import { useMemo, useState } from 'react';
import {
  Alert,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import { Link } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import Constants from 'expo-constants';
import { useApp } from '@/hooks/useApp';
import { useTheme } from '@/hooks/useTheme';
import { Button } from '@/components/FormField';
import { ListRow } from '@/components/ListRow';
import { ScreenHeader } from '@/components/ScreenHeader';
import { ReminderSettings } from '@/components/ReminderSettings';
import * as backupService from '@/services/backupService';
import { formatShortDate } from '@/utils/dateFormatter';
import { formatHours } from '@/utils/progressCalculator';
import { contentWidth, fontSize, fontWeight, radius, scaledLine, spacing } from '@/constants/theme';

/**
 * Developer credit. Kept as a constant rather than read from `app.json` so it
 * renders identically in Expo Go and in a standalone build, where the embedded
 * config can differ.
 */
const DEVELOPER_NAME = 'James Carl Enquig';

/**
 * `expoConfig` is `ExpoConfig & { hostUri } | null` on `NativeConstants` in SDK
 * 57, and `version` is optional within it, so this is a double-nullable read
 * with a real fallback rather than a defensive cast.
 */
const APP_VERSION = Constants.expoConfig?.version ?? 'Unknown';

/**
 * Everything that is not the student's identity or their own hours.
 *
 * Profile keeps who you are and what you have logged. This keeps the settings
 * that apply to the app: appearance, the placement itself, security, the data
 * on the device, and who built it. Splitting them means neither screen is a
 * scroll of unrelated cards.
 */
export default function SettingsScreen() {
  const { user, internship, deleteAccount, sync, syncNow, refreshSummary } = useApp();
  const { colors: c, elevation, mode, preference, setPreference } = useTheme();
  const styles = useMemo(() => createStyles(c), [c]);
  const [backupBusy, setBackupBusy] = useState<'export' | 'restore' | null>(null);

  const confirmDelete = () => {
    Alert.alert(
      'Delete your InternTrack account?',
      'This permanently deletes your account, OJT details, and logged days from this device and your online account. Save a PDF from Records first if you need a copy.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete permanently', style: 'destructive', onPress: () => void deleteAccount() },
      ],
    );
  };

  const backupMessage = (error: unknown): string =>
    error instanceof Error ? error.message : 'Something went wrong. Please try again.';

  const saveBackup = async () => {
    if (!user) return;
    setBackupBusy('export');
    try {
      const result = await backupService.saveBackupFile(user.id);
      if (result.status === 'cancelled') return;
      Alert.alert(
        'Backup saved',
        `${result.fileName}\n\n${result.recordCount} ${
          result.recordCount === 1 ? 'day' : 'days'
        } saved. Keep the file somewhere you can reach after reinstalling.`,
      );
    } catch (error) {
      Alert.alert('Backup not saved', backupMessage(error));
    } finally {
      setBackupBusy(null);
    }
  };

  const restorePickedBackup = async (backup: backupService.ParsedBackup) => {
    if (!user) return;
    try {
      const result = await backupService.restoreBackup(user.id, backup);
      await refreshSummary();
      const details = [
        `${result.recordsAdded} ${result.recordsAdded === 1 ? 'day' : 'days'} added`,
        `${result.internshipsAdded} ${
          result.internshipsAdded === 1 ? 'placement' : 'placements'
        } added`,
      ];
      if (result.recordsSkipped > 0) {
        details.push(
          `${result.recordsSkipped} already on this device and left alone`,
        );
      }
      if (result.recordsUnmatched > 0) {
        details.push(
          `${result.recordsUnmatched} could not be matched to a placement`,
        );
      }
      const added = result.recordsAdded > 0 || result.internshipsAdded > 0;
      Alert.alert(
        added ? 'Backup restored' : 'Nothing new to restore',
        added
          ? `${details.join('\n')}\n\nRestored days will upload automatically.`
          : 'Everything in this backup is already on this device.',
      );
    } catch (error) {
      Alert.alert('Backup not restored', backupMessage(error));
    } finally {
      setBackupBusy(null);
    }
  };

  const chooseBackup = async () => {
    if (!user) return;
    setBackupBusy('restore');
    try {
      const picked = await backupService.pickBackupFile();
      if (picked.status === 'cancelled') {
        setBackupBusy(null);
        return;
      }

      const exported = new Intl.DateTimeFormat('en-GB', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      }).format(new Date(picked.backup.exportedAt));
      Alert.alert(
        'Restore this backup?',
        `${picked.fileName}\n\n${picked.backup.records.length} ${
          picked.backup.records.length === 1 ? 'day' : 'days'
        } saved on ${exported}. Days already on this device are skipped; nothing is deleted.`,
        [
          {
            text: 'Cancel',
            style: 'cancel',
            onPress: () => setBackupBusy(null),
          },
          {
            text: 'Restore',
            onPress: () => void restorePickedBackup(picked.backup),
          },
        ],
        {
          cancelable: true,
          onDismiss: () => setBackupBusy(null),
        },
      );
    } catch (error) {
      setBackupBusy(null);
      Alert.alert('Backup not restored', backupMessage(error));
    }
  };

  const isDark = mode === 'dark';

  /**
   * `lastSyncedAt` is a timestamp, not an ISO date. `formatShortDate` parses
   * `YYYY-MM-DD` by splitting on `-`, so a full timestamp would produce an
   * invalid day. `Intl` handles the instant directly.
   */
  const lastSync = sync.lastSyncedAt
    ? `${new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' }).format(
        new Date(sync.lastSyncedAt),
      )}, ${new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' }).format(
        new Date(sync.lastSyncedAt),
      )}`
    : 'Not yet';

  // `pending` counts every outbox row, profile and avatar included. A student
  // deciding whether it is safe to uninstall needs the day count on its own, so
  // the two are shown separately instead of one combined "changes" number.
  const otherChanges = Math.max(0, sync.pending - sync.pendingRecords);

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
                value={`${formatHours(internship.required_hours)} hrs`}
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
                  label="Edit OJT Details"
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
                <Button label="Add OJT Details" onPress={() => {}} fullWidth />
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
          <Text style={styles.cardTitle}>Cloud backup</Text>
          <Text style={styles.muted}>
            Days upload automatically while you are signed in. Use Sync now only when a change is
            still waiting.
          </Text>
          <View style={styles.backupRow}>
            <Text style={styles.backupLabel}>Last sync</Text>
            <Text style={styles.backupValue}>{lastSync}</Text>
          </View>
          <View style={styles.backupRow}>
            <Text style={styles.backupLabel}>Days not backed up</Text>
            <Text style={styles.backupValue}>
              {sync.pendingRecords === 0
                ? 'None'
                : `${sync.pendingRecords} ${sync.pendingRecords === 1 ? 'day' : 'days'}`}
            </Text>
          </View>
          {otherChanges > 0 ? (
            <View style={styles.backupRow}>
              <Text style={styles.backupLabel}>Other changes</Text>
              <Text style={styles.backupValue}>
                {otherChanges} {otherChanges === 1 ? 'change' : 'changes'}
              </Text>
            </View>
          ) : null}
          {sync.error ? (
            <View style={styles.errorBox}>
              <Text style={styles.errorLabel}>Last error</Text>
              <Text style={styles.errorText}>{sync.error}</Text>
            </View>
          ) : null}
          {sync.sessionExpired ? (
            <Text style={styles.muted}>
              Your session expired. Sign out from Profile, then sign in again to back up your
              changes.
            </Text>
          ) : null}
          <Button
            label={sync.status === 'syncing' ? 'Backing up...' : 'Sync now'}
            onPress={() => void syncNow()}
            variant="secondary"
            loading={sync.status === 'syncing'}
            disabled={sync.status === 'syncing' || sync.sessionExpired}
            fullWidth
          />
        </View>

        <View style={[styles.card, elevation.sm]}>
          <Text style={styles.cardTitle}>Backup file</Text>
          <Text style={styles.muted}>
            Save your OJT details and days as a JSON file you can keep outside the app. Restoring
            only adds missing days; it never deletes or overwrites a newer entry.
          </Text>
          <Button
            label={backupBusy === 'export' ? 'Saving...' : 'Save backup file'}
            onPress={() => void saveBackup()}
            variant="secondary"
            loading={backupBusy === 'export'}
            disabled={backupBusy !== null || !user}
            fullWidth
          />
          <Button
            label={backupBusy === 'restore' ? 'Restoring...' : 'Restore from backup'}
            onPress={() => void chooseBackup()}
            variant="secondary"
            loading={backupBusy === 'restore'}
            disabled={backupBusy !== null || !user}
            fullWidth
          />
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
          <Button label="Delete Account" onPress={confirmDelete} variant="danger" fullWidth />
        </View>

        <View style={[styles.card, elevation.sm]}>
          <Text style={styles.cardTitle}>About</Text>
          <ListRow icon="information-circle-outline" label="App" value="InternTrack" />
          <ListRow icon="person-outline" label="Developer" value={DEVELOPER_NAME} />
          <ListRow icon="pricetag-outline" label="Version" value={APP_VERSION} />
          <Text style={styles.muted}>
            Log your OJT hours and save school forms, even offline.
          </Text>
        </View>
      </ScrollView>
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

    backupRow: {
      flexDirection: 'row',
      alignItems: 'baseline',
      justifyContent: 'space-between',
      gap: spacing.md,
    },
    backupLabel: { flex: 1, fontSize: fontSize.sm, color: c.textMuted },
    backupValue: {
      fontSize: fontSize.sm,
      fontWeight: fontWeight.medium,
      color: c.text,
      flexShrink: 1,
      textAlign: 'right',
    },
    errorBox: {
      padding: spacing.md,
      gap: spacing.xs,
      borderRadius: radius.md,
      backgroundColor: c.dangerSoft,
    },
    errorLabel: {
      fontSize: fontSize.xs,
      fontWeight: fontWeight.semibold,
      color: c.danger,
    },
    errorText: {
      fontSize: fontSize.sm,
      color: c.danger,
      lineHeight: scaledLine(fontSize.sm, 1.45),
    },
  });
