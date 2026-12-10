#!/usr/bin/env node
/**
 * Assert that a fresh `expo prebuild` produced a release-safe Android manifest
 * and R8 rules. The checked-in `android/` folder is a stale artifact and is not
 * a reliable source of truth; this runs after prebuild in CI.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const manifestPath = path.join(root, 'android', 'app', 'src', 'main', 'AndroidManifest.xml');
const rulesPath = path.join(root, 'android', 'app', 'proguard-rules.pro');

const read = (file) => {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    console.error(`Missing generated file: ${path.relative(root, file)}`);
    process.exit(1);
  }
};

const manifest = read(manifestPath);
const rules = read(rulesPath);
const problems = [];

if (!/android:allowBackup="false"/.test(manifest)) {
  problems.push('AndroidManifest.xml does not set android:allowBackup="false".');
}

/**
 * `blockedPermissions` is applied as `tools:node="remove"`, so the *name* still
 * appears in the generated manifest. That line is the block working: Android's
 * manifest merger drops any library permission with the same name. A permission
 * without the marker is the failure.
 */
const declaredPermission = (name) => {
  const line = manifest
    .split('\n')
    .find((entry) => entry.includes(`android.permission.${name}`));
  return !!line && !line.includes('tools:node="remove"');
};

if (declaredPermission('SYSTEM_ALERT_WINDOW')) {
  problems.push('AndroidManifest.xml still declares SYSTEM_ALERT_WINDOW.');
}

if (declaredPermission('READ_EXTERNAL_STORAGE') || declaredPermission('WRITE_EXTERNAL_STORAGE')) {
  problems.push('AndroidManifest.xml still requests legacy storage permissions.');
}

if (!manifest.includes('android.permission.POST_NOTIFICATIONS')) {
  problems.push('AndroidManifest.xml is missing POST_NOTIFICATIONS for reminders.');
}

if (!/-keep class androidx\.work\.impl\.WorkDatabase_Impl \{ \*; \}/.test(rules)) {
  problems.push('proguard-rules.pro is missing the WorkManager keep rule.');
}

if (problems.length > 0) {
  console.error('Android configuration check failed:');
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}

console.log('Android configuration OK: backup disabled, permissions minimal, R8 keep rule present.');
