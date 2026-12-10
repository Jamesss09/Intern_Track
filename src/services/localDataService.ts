/**
 * Remove the files an account owns on this device.
 *
 * `delete_own_account` cascades database rows and the storage object, but a
 * signed-in student's avatar and exported PDFs are ordinary files. Leaving them
 * behind after a "permanent" deletion contradicts the confirmation the settings
 * screen shows, and the exported forms contain the student's name, school ID,
 * company, and daily notes.
 *
 * Exports chosen through the system file picker are outside the app container
 * and cannot be deleted here; the confirmation copy tells the user they may
 * still exist in the location they chose.
 */

import { Directory, File, Paths } from 'expo-file-system';

const avatarDirectory = (): Directory => new Directory(Paths.document, 'avatars');
const exportDirectory = (): Directory => new Directory(Paths.document, 'exports');
const previewDirectory = (): Directory => new Directory(Paths.cache, 'ojt-previews');

const deleteFile = (file: File): void => {
  try {
    if (file.exists) file.delete();
  } catch {
    // Best effort. A file locked by another app must not keep the account
    // signed in after the cloud deletion already succeeded.
  }
};

const deleteDirectory = (directory: Directory): void => {
  try {
    if (directory.exists) directory.delete();
  } catch {
    // See deleteFile.
  }
};

export const purgeLocalAccountFiles = async (
  userId: number,
  avatarPath: string | null,
): Promise<void> => {
  // The fixed name is what `avatarService` writes, so it is removed even when
  // the row's reference was already null (an interrupted earlier delete).
  const names = new Set([`avatar-${userId}.jpg`]);
  if (avatarPath) names.add(avatarPath);
  for (const name of names) deleteFile(new File(avatarDirectory(), name));

  deleteDirectory(exportDirectory());
  deleteDirectory(previewDirectory());
};
