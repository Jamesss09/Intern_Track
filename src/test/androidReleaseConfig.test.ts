import fs from 'node:fs';
import path from 'node:path';
import { withBuildProperties } from 'expo-build-properties';
import type { ExportedConfig } from 'expo/config-plugins';
import appConfig from '../../app.json';
import easConfig from '../../eas.json';
import packageJson from '../../package.json';

const KEEP_WORK_DATABASE = '-keep class androidx.work.impl.WorkDatabase_Impl { *; }';
const platformRoot = path.join(process.cwd(), '__android_config_fixture__');
const rulesFile = path.join(platformRoot, 'app', 'proguard-rules.pro');
const rawConfig = { name: appConfig.expo.name, slug: appConfig.expo.slug };
type BuildPropertiesOptions = Parameters<typeof withBuildProperties>[1];

const configuredProperties = (): BuildPropertiesOptions => {
  const entry = appConfig.expo.plugins.find(
    (plugin) => Array.isArray(plugin) && plugin[0] === 'expo-build-properties',
  );
  if (!entry || typeof entry === 'string') {
    throw new Error('The startup fix requires the expo-build-properties plugin.');
  }
  return entry[1] as BuildPropertiesOptions;
};

const configuredMods = (): ExportedConfig =>
  withBuildProperties(
    { ...rawConfig },
    configuredProperties(),
  ) as ExportedConfig;

const modRequest = {
  projectRoot: process.cwd(),
  platformProjectRoot: platformRoot,
  platform: 'android' as const,
  introspect: false,
};

afterEach(() => jest.restoreAllMocks());

describe('Android release startup configuration', () => {
  it('keeps the reflected WorkManager database without disabling background sync or R8', () => {
    const android = configuredProperties().android;
    expect(android?.extraProguardRules).toContain(KEEP_WORK_DATABASE);
    expect(android?.enableMinifyInReleaseBuilds).not.toBe(false);
    expect(appConfig.expo.plugins).toContain('expo-background-task');
    expect(appConfig.expo.android.package).toBe('com.interntrack.app');
    expect(appConfig.expo.version).toBe(packageJson.version);
  });

  it('actually writes the keep rule through the Expo plugin, preserving existing rules', async () => {
    // Execute the real prebuild mod against an in-memory file, not a manually
    // edited android/ directory. An APK inspection is still required: Jest
    // cannot establish that R8 retained the constructor in the compiled DEX.
    let contents = '# Existing application rules\n-keep class example.Existing { *; }\n';
    const read = jest.spyOn(fs.promises, 'readFile').mockImplementation(async () => contents);
    const write = jest.spyOn(fs.promises, 'writeFile').mockImplementation(async (_, data) => {
      contents = String(data);
    });

    const apply = async () => {
      const config = configuredMods();
      const mod = config.mods?.android?.dangerous;
      if (!mod) throw new Error('No Android prebuild rule was registered.');
      await mod({
        ...config,
        modRawConfig: rawConfig,
        modResults: {},
        modRequest: { ...modRequest, modName: 'dangerous' },
      });
    };

    await apply();
    const firstResult = contents;
    await apply();

    expect(read).toHaveBeenCalledWith(rulesFile, 'utf8');
    expect(write).toHaveBeenCalled();
    expect(contents).toContain('-keep class example.Existing { *; }');
    expect(contents).toContain(KEEP_WORK_DATABASE);
    expect(contents.split(KEEP_WORK_DATABASE)).toHaveLength(2);
    expect(contents).toBe(firstResult);
  });

  it('disables Android backups and blocks permissions the app never uses', () => {
    const { android } = appConfig.expo;
    expect(android.allowBackup).toBe(false);
    // Android 13+ will not deliver a notification without this declared.
    expect(android.permissions).toContain('android.permission.POST_NOTIFICATIONS');
    expect(android.blockedPermissions).toEqual(expect.arrayContaining([
      'android.permission.READ_EXTERNAL_STORAGE',
      'android.permission.WRITE_EXTERNAL_STORAGE',
      'android.permission.SYSTEM_ALERT_WINDOW',
    ]));

    const fileSystem = appConfig.expo.plugins.find(
      (plugin) => Array.isArray(plugin) && plugin[0] === 'expo-file-system',
    );
    if (!Array.isArray(fileSystem)) throw new Error('expo-file-system plugin missing');
    expect(fileSystem[1]).toMatchObject({
      enableFileSharing: false,
      supportsOpeningDocumentsInPlace: false,
    });
  });

  it('ships a notification icon and lets EAS produce an app bundle', () => {
    const notifications = appConfig.expo.plugins.find(
      (plugin) => Array.isArray(plugin) && plugin[0] === 'expo-notifications',
    );
    if (!Array.isArray(notifications)) throw new Error('expo-notifications plugin missing');
    expect(notifications[1]).toMatchObject({
      icon: './assets/android-icon-monochrome.png',
      color: '#6B3FC4',
    });
    expect(easConfig.build.production.android?.buildType).toBe('app-bundle');
  });

  it('preserves minimum Android SDK 24 in the generated Gradle properties', async () => {
    const config = configuredMods();
    const mod = config.mods?.android?.gradleProperties;
    if (!mod) throw new Error('No Android Gradle properties mod was registered.');
    const result = await mod({
      ...config,
      modRawConfig: rawConfig,
      modResults: [],
      modRequest: { ...modRequest, modName: 'gradleProperties' },
    });
    expect(result.modResults).toContainEqual({
      type: 'property',
      key: 'android.minSdkVersion',
      value: '24',
    });
  });
});
