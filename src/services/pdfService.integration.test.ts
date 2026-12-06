import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodePDFRawStream, PDFArray, PDFDocument, PDFRawStream } from 'pdf-lib';
import * as Print from 'expo-print';
import { Asset } from 'expo-asset';
import { Directory, File } from 'expo-file-system';
import * as queries from '@/database/queries';
import { createTestDatabase } from '@/test/sqliteTestDatabase';
import { createRecordPdfGenerator, previewPdf, printPdf, savePdf, TmcMonthEmptyError } from './pdfService';

jest.mock('react-native', () => ({ Platform: { OS: 'android' } }));
jest.mock('expo-print', () => ({
  printAsync: jest.fn(),
  printToFileAsync: jest.fn(),
}));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));
jest.mock('expo-file-system', () => ({
  File: jest.fn(),
  Directory: Object.assign(jest.fn(), { pickDirectoryAsync: jest.fn() }),
  Paths: { cache: 'file:///cache' },
}));
jest.mock('../../assets/OJT-Daily-Time-Record-Template.pdf', () => 1);

const month = { format: 'tmc', monthIso: '2027-11-30' } as const;
const assetBytes = new Uint8Array(
  readFileSync(join(__dirname, '..', '..', 'assets', 'OJT-Daily-Time-Record-Template.pdf')),
);
const hex = (text: string) => Buffer.from(text, 'ascii').toString('hex').toUpperCase();

const pageDrawing = async (base64: string) => {
  const pdf = await PDFDocument.load(base64);
  expect(pdf.getPageCount()).toBe(1);
  const contents = pdf.getPage(0).node.Contents();
  if (!contents) throw new Error('The generated form has no page contents.');
  const streams = contents instanceof PDFArray ? contents.asArray() : [contents];
  return streams.map((stream) => {
    const raw = pdf.context.lookup(stream);
    if (!(raw instanceof PDFRawStream)) throw new Error('Expected an encoded PDF page stream.');
    return Buffer.from(decodePDFRawStream(raw).decode()).toString('latin1');
  }).join('\n');
};

let database: ReturnType<typeof createTestDatabase>;
let userId: number;
let placementId: number;
let recordId: number;

beforeEach(async () => {
  database = createTestDatabase();
  const { db } = database;
  userId = await queries.insertUser(db, {
    full_name: 'Student Tester',
    email: 'student@example.com',
    password_hash: '',
  });
  placementId = await queries.insertInternship(db, {
    user_id: userId,
    company_name: 'Test Office',
    position: 'Intern',
    required_hours: 480,
    start_date: '2026-09-01',
  });
  recordId = await queries.insertTimeRecord(db, {
    internship_id: placementId,
    date: '2027-11-05',
    time_in: '08:00',
    time_out: '12:25',
    am_time_in: '08:00',
    am_time_out: '12:25',
    pm_time_in: null,
    pm_time_out: null,
    break_minutes: 0,
    total_hours: 4.42,
    total_minutes: 265,
    notes: 'Original day',
  });
  jest.mocked(Asset.fromModule).mockReturnValue({
    downloadAsync: jest.fn().mockResolvedValue(undefined),
    localUri: 'file:///official.pdf',
  } as unknown as Asset);
  jest.mocked(File).mockReturnValue({ bytes: jest.fn().mockResolvedValue(assetBytes) } as unknown as File);
});

afterEach(() => database.close());

it('reuses unchanged PDF bytes for printing and regenerates after offline edits', async () => {
  const { db } = database;
  const generate = createRecordPdfGenerator();
  const original = await generate(db, userId, placementId, month);
  expect(original.recordCount).toBe(1);
  expect(original.totalMinutes).toBe(265);
  const firstDrawing = await pageDrawing(original.base64);
  expect(firstDrawing).toContain(`<${hex('November')}> Tj`);
  expect(firstDrawing).not.toContain(hex('November 2027'));
  expect(firstDrawing).toContain(`<${hex('4:25')}> Tj`);
  expect(firstDrawing).not.toContain(`<${hex('4.42')}> Tj`);
  expect(firstDrawing).not.toContain(hex('Ongoing'));
  expect(firstDrawing).toContain(hex('Original day'));

  const unchanged = await generate(db, userId, placementId, month);
  expect(unchanged).toBe(original);
  await printPdf(unchanged);
  expect(Print.printAsync).toHaveBeenCalledWith({ uri: `data:application/pdf;base64,${original.base64}` });

  await db.runAsync('UPDATE time_records SET notes = ?, total_minutes = ?, total_hours = ? WHERE id = ?',
    'Edited day', 180, 3, recordId);
  const withEditedDay = await generate(db, userId, placementId, month);
  expect(withEditedDay.totalMinutes).toBe(180);
  expect(await pageDrawing(withEditedDay.base64)).toContain(hex('Edited day'));

  await db.runAsync('UPDATE users SET full_name = ? WHERE id = ?', 'Updated Student', userId);
  const withEditedProfile = await generate(db, userId, placementId, month);
  expect(await pageDrawing(withEditedProfile.base64)).toContain(hex('Updated Student'));

  await db.runAsync('UPDATE internships SET company_name = ?, end_date = ? WHERE id = ?',
    'Updated Office', '2027-12-31', placementId);
  const withEditedPlacement = await generate(db, userId, placementId, month);
  const updatedDrawing = await pageDrawing(withEditedPlacement.base64);
  expect(updatedDrawing).toContain(hex('Updated Office'));
  expect(updatedDrawing).toContain(`<${hex('November')}> Tj`);
  expect(updatedDrawing).not.toContain(hex('31 December 2027'));
});

it('does not print a blank form for the wrong month or reuse it for the detailed log', async () => {
  const { db } = database;
  const generate = createRecordPdfGenerator();
  const official = await generate(db, userId, placementId, month);
  await expect(generate(db, userId, placementId, { ...month, monthIso: '2027-10-01' }))
    .rejects.toThrow(TmcMonthEmptyError);

  jest.mocked(Print.printToFileAsync).mockResolvedValue({ base64: 'cGRm', numberOfPages: 1, uri: '' });
  const detailed = await generate(db, userId, placementId, { format: 'detail' });
  expect(detailed).not.toBe(official);
  expect(await generate(db, userId, placementId, { format: 'detail' })).toBe(detailed);
  expect(Print.printToFileAsync).toHaveBeenCalledTimes(1);
  expect(Print.printToFileAsync).toHaveBeenCalledWith(expect.objectContaining({
    html: expect.stringContaining('<td class="right">4:25</td>'),
  }));
});

it('requires a full name for the official form instead of putting a username on it', async () => {
  const { db } = database;
  const generate = createRecordPdfGenerator();
  await db.runAsync('UPDATE users SET full_name = ?, username = ? WHERE id = ?', '', 'StudentHandle', userId);
  await expect(generate(db, userId, placementId, month)).rejects.toThrow('Add your full name in Profile');
  await db.runAsync('UPDATE users SET full_name = ? WHERE id = ?', 'Student Legal Name', userId);
  const pdf = await generate(db, userId, placementId, month);
  const drawing = await pageDrawing(pdf.base64);
  expect(drawing).toContain(hex('Student Legal Name'));
  expect(drawing).not.toContain(hex('StudentHandle'));
});

it('opens the generated official PDF locally and falls back to Android print preview without a PDF viewer', async () => {
  const generate = createRecordPdfGenerator();
  const official = await generate(database.db, userId, placementId, month);
  const write = jest.fn().mockResolvedValue(undefined);
  const preview = jest.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('No PDF viewer'));
  jest.mocked(Directory).mockImplementation(() => ({ create: jest.fn() }) as unknown as Directory);
  jest.mocked(File).mockReturnValue({ write, preview } as unknown as File);

  await previewPdf(official);
  expect(write).toHaveBeenCalledWith(official.base64, { encoding: 'base64' });
  expect(preview).toHaveBeenCalledWith({ mimeType: 'application/pdf' });
  expect(Print.printAsync).not.toHaveBeenCalled();

  await previewPdf(official);
  expect(Print.printAsync).toHaveBeenCalledWith({ uri: `data:application/pdf;base64,${official.base64}` });
});

it('saves and prints the selected December form after generating November', async () => {
  const { db } = database;
  const decemberId = await queries.insertTimeRecord(db, {
    internship_id: placementId,
    date: '2027-12-01',
    time_in: '09:00',
    time_out: '13:30',
    am_time_in: '09:00',
    am_time_out: '13:30',
    pm_time_in: null,
    pm_time_out: null,
    break_minutes: 0,
    total_hours: 4.5,
    total_minutes: 270,
    notes: 'December attendance',
  });
  const generate = createRecordPdfGenerator();
  const november = await generate(db, userId, placementId, month);
  const selection = { format: 'tmc', monthIso: '2027-12-01' } as const;
  const december = await generate(db, userId, placementId, selection);
  expect(december.base64).not.toBe(november.base64);
  expect(december.recordCount).toBe(1);
  expect(december.totalMinutes).toBe(270);

  const drawing = await pageDrawing(december.base64);
  expect(drawing).toContain(`<${hex('December')}> Tj`);
  expect(drawing).toContain(hex('December attendance'));
  expect(drawing).not.toContain(`<${hex('November')}> Tj`);
  expect(drawing).not.toContain(hex('Original day'));

  const destination = { uri: 'content://documents/december', write: jest.fn().mockResolvedValue(undefined) };
  const createFile = jest.fn().mockReturnValue(destination);
  jest.mocked(Directory.pickDirectoryAsync).mockResolvedValue({
    name: 'Documents',
    list: () => [],
    createFile,
  } as unknown as Directory);
  await expect(savePdf(december.base64, december.fileName)).resolves.toMatchObject({
    status: 'saved',
    file: { name: 'TMC-Daily-Time-Record-December-2027.pdf' },
  });
  expect(destination.write).toHaveBeenCalledWith(december.base64, { encoding: 'base64' });
  await printPdf(december);
  expect(Print.printAsync).toHaveBeenCalledWith({ uri: `data:application/pdf;base64,${december.base64}` });

  await db.runAsync('UPDATE time_records SET notes = ? WHERE id = ?', 'Edited December attendance', decemberId);
  const edited = await generate(db, userId, placementId, selection);
  const editedDrawing = await pageDrawing(edited.base64);
  expect(editedDrawing).toContain(`<${hex('December')}> Tj`);
  expect(editedDrawing).toContain(hex('Edited December attendance'));
});

it('saves a revision without deleting or overwriting an earlier export', async () => {
  const original = { name: 'OJT-Form.pdf', delete: jest.fn() };
  const destination = { uri: 'content://documents/revision', write: jest.fn().mockResolvedValue(undefined) };
  const createFile = jest.fn().mockReturnValue(destination);
  jest.mocked(Directory.pickDirectoryAsync).mockResolvedValue({
    name: 'Documents',
    list: () => [original],
    createFile,
  } as unknown as Directory);

  await expect(savePdf('cGRm', 'OJT Form')).resolves.toMatchObject({
    status: 'saved',
    file: { name: 'OJT-Form-Revision-2.pdf' },
  });
  expect(createFile).toHaveBeenCalledWith('OJT-Form-Revision-2.pdf', 'application/pdf');
  expect(destination.write).toHaveBeenCalledWith('cGRm', { encoding: 'base64' });
  expect(original.delete).not.toHaveBeenCalled();
});
