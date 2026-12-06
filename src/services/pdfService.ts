import { Platform } from 'react-native';
import * as Print from 'expo-print';
import { Asset } from 'expo-asset';
import { Directory, File, Paths } from 'expo-file-system';
import type { SQLiteDatabase } from 'expo-sqlite';
import type { Internship, TimeRecord, User } from '@/types';
import * as queries from '@/database/queries';
import { toBase64 } from '@/utils/base64';
import { endOfMonthIso, monthLabel, startOfMonthIso } from '@/utils/dateFormatter';
import { buildRecordHtml } from '@/utils/htmlTemplate';
import type { RecordPdfSelection } from '@/utils/pdfFormat';
import { summarize } from '@/utils/progressCalculator';
import { fillOfficialTmcPdf } from '@/utils/tmcPdfTemplate';

export interface GeneratedRecord {
  base64: string;
  fileName: string;
  numberOfPages: number;
  recordCount: number;
  totalMinutes: number;
}

let officialTemplate: Promise<Uint8Array> | undefined;

const loadOfficialTemplate = (): Promise<Uint8Array> => {
  officialTemplate ??= (async () => {
    const asset = Asset.fromModule(require('../../assets/OJT-Daily-Time-Record-Template.pdf'));
    await asset.downloadAsync();
    if (!asset.localUri) {
      throw new Error('The official OJT PDF template is unavailable on this device.');
    }
    return new File(asset.localUri).bytes();
  })().catch((error: unknown) => {
    officialTemplate = undefined;
    throw error;
  });
  return officialTemplate;
};

export const preloadOfficialTemplate = (): void => {
  void loadOfficialTemplate().catch(() => undefined);
};

export class TmcMonthEmptyError extends Error {
  constructor(month: string, monthsWithRecords: string[]) {
    const available = monthsWithRecords.map((key) => monthLabel(`${key}-01`)).join(', ');
    super(`No attendance was logged in ${monthLabel(month)}. Your records are in ${available}.`);
    this.name = 'TmcMonthEmptyError';
  }
}

const renderRecord = async (
  user: User,
  internship: Internship,
  records: TimeRecord[],
  month: string | null,
  generatedOn: Date,
): Promise<GeneratedRecord> => {
  const totalMinutes = records.reduce((total, record) => total + record.total_minutes, 0);
  const stem = month ? `TMC Daily Time Record — ${monthLabel(month)}` : 'OJT Detailed Time Record';
  const fileName = internship.is_active ? stem : `${stem} - Past placement ${internship.id}`;
  const metadata = { fileName, totalMinutes, recordCount: records.length };

  if (month) {
    const bytes = await fillOfficialTmcPdf(await loadOfficialTemplate(), {
      user, internship, records, monthIso: month,
    });
    return { ...metadata, base64: toBase64(bytes), numberOfPages: 1 };
  }

  const html = buildRecordHtml({
    user: user.full_name ? user : { ...user, full_name: user.username || 'Name not set' },
    internship,
    records,
    summary: summarize(internship.required_hours, totalMinutes, records.length),
    generatedOn,
  });
  // Ask the native module for bytes; its temporary output is not always
  // readable through the app's file-system permissions.
  const { base64, numberOfPages } = await Print.printToFileAsync({ html, base64: true });
  if (!base64) throw new Error('The device produced an empty PDF. Try creating it again.');
  return { ...metadata, base64, numberOfPages };
};

/**
 * Keep one rendered PDF per open export screen. Each action re-reads SQLite,
 * so a PDF is reused only if all values that feed the renderer still match.
 */
export const createRecordPdfGenerator = () => {
  let cached: { inputs: string; rendering: Promise<GeneratedRecord> } | undefined;

  return async (
    db: SQLiteDatabase,
    userId: number,
    placementId: number,
    selection: RecordPdfSelection,
  ): Promise<GeneratedRecord> => {
    const month = selection.format === 'tmc' ? startOfMonthIso(selection.monthIso) : null;
    const [user, placement, records] = await Promise.all([
      queries.getUserById(db, userId),
      queries.getInternshipByIdForSync(db, placementId),
      month
        ? queries.listMonthRecords(db, placementId, month, endOfMonthIso(month))
        : queries.listTimeRecords(db, placementId),
    ]);
    if (!user || !placement || placement.user_id !== userId || placement.deleted_at) {
      throw new Error('This OJT placement is no longer available.');
    }
    if (month && !user.full_name.trim()) {
      throw new Error('Add your full name in Profile before exporting the official OJT form.');
    }
    if (month && records.length === 0) {
      const months = await queries.listMonthsWithRecords(db, placementId);
      if (months.length) throw new TmcMonthEmptyError(month, months.map((entry) => entry.month));
    }

    const generatedOn = new Date();
    const inputs = JSON.stringify([
      selection.format,
      month ?? generatedOn.toDateString(),
      user.id, user.full_name, user.username, user.student_id, user.course, user.year_level, user.block,
      placement.id, placement.company_name, placement.position, placement.required_hours,
      placement.start_date, placement.end_date, placement.is_active,
      records.map((record) => [
        record.date, record.time_in, record.time_out, record.am_time_in, record.am_time_out,
        record.pm_time_in, record.pm_time_out, record.break_minutes, record.total_minutes,
        record.total_hours, record.notes,
      ]),
    ]);
    if (cached?.inputs === inputs) return cached.rendering;

    const rendering = renderRecord(user, placement, records, month, generatedOn);
    cached = { inputs, rendering };
    try {
      return await rendering;
    } catch (error) {
      if (cached?.rendering === rendering) cached = undefined;
      throw error;
    }
  };
};

/** Print the same PDF bytes that Save writes to storage. */
export const printPdf = ({ base64 }: GeneratedRecord): Promise<void> =>
  Print.printAsync({ uri: `data:application/pdf;base64,${base64}` });

/** Open the exact generated PDF. Android without a PDF viewer can use print preview. */
export const previewPdf = async (generated: GeneratedRecord): Promise<void> => {
  const directory = new Directory(Paths.cache, 'ojt-previews');
  directory.create({ intermediates: true, idempotent: true });
  const file = new File(directory, `${safeFileStem(generated.fileName)}-${Date.now()}.pdf`);
  await file.write(generated.base64, { encoding: 'base64' });
  try {
    await file.preview({ mimeType: 'application/pdf' });
  } catch {
    if (Platform.OS !== 'android') {
      throw new Error('This device could not open the PDF preview. You can still save the form.');
    }
    try {
      await printPdf(generated);
    } catch {
      throw new Error('This device could not open the PDF preview. You can still save the form.');
    }
  }
};

export interface SavedFile {
  uri: string;
  name: string;
  location: string;
}

export type SaveResult = { status: 'saved'; file: SavedFile } | { status: 'cancelled' };

const isPickerCancelled = (error: unknown): boolean => {
  const code = (error as { code?: unknown } | null)?.code;
  const message = error instanceof Error ? error.message : String(error ?? '');
  return (typeof code === 'string' && code.toUpperCase().includes('CANCEL')) || /cancell?ed/i.test(message);
};

const safeFileStem = (raw: string): string =>
  raw.normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '') || 'OJT-Record';

/** Give repeat exports a revision number, keeping any signed or annotated copy. */
const nextExportName = (directory: Directory, stem: string): string => {
  try {
    const names = new Set(directory.list().map((entry) => entry.name.toLowerCase()));
    let name = `${stem}.pdf`;
    for (let revision = 2; names.has(name.toLowerCase()); revision += 1) {
      name = `${stem}-Revision-${revision}.pdf`;
    }
    return name;
  } catch {
    // Some folder providers allow creating a file but not listing the folder.
    return `${stem}-${Date.now()}.pdf`;
  }
};

export const savePdf = async (base64: string, desiredName: string): Promise<SaveResult> => {
  if (!base64) throw new Error('There is no PDF to save. Create the PDF again, then save.');

  const android = Platform.OS === 'android';
  let directory: Directory;
  if (android) {
    // Android's app-private documents folder is invisible in the Files app.
    try {
      directory = await Directory.pickDirectoryAsync();
    } catch (error) {
      if (isPickerCancelled(error)) return { status: 'cancelled' };
      throw error;
    }
  } else {
    directory = new Directory(Paths.document, 'exports');
    directory.create({ intermediates: true, idempotent: true });
  }

  const name = nextExportName(directory, safeFileStem(desiredName));
  const destination = directory.createFile(name, 'application/pdf');
  try {
    await destination.write(base64, { encoding: 'base64' });
  } catch (error) {
    try {
      destination.delete();
    } catch {
      // A folder provider can permit writing but disallow deletion.
    }
    throw error;
  }

  return {
    status: 'saved',
    file: {
      uri: destination.uri,
      name: destination.name || name,
      location: android
        ? `In ${directory.name.replace(/^primary:/, '') || 'Internal storage'}`
        : 'In Files under On My iPhone › InternTrack › exports',
    },
  };
};
