import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import type { Internship, TimeRecord, User } from '@/types';
import {
  fillOfficialTmcPdf,
  fitTextToWidth,
  OFFICIAL_PDF_LAYOUT,
} from './tmcPdfTemplate';
import { OFFICIAL_FORM_ROWS } from './tmcFormTemplate';

const user: User = {
  id: 1,
  full_name: 'Juan Dela Cruz',
  email: 'juan@example.com',
  password_hash: 'x',
  student_id: '2021-0142',
  course: 'BSIT',
  year_level: '3rd Year',
  block: '3A',
  avatar_path: null,
  created_at: '',
  updated_at: null,
  auth_user_id: null,
  cloud_version: 0,
  server_updated_at: null,
  local_updated_at: '',
  sync_status: 'local',
  sync_error: null,
};

const internship: Internship = {
  id: 1,
  user_id: 1,
  company_name: 'BDMPC',
  position: 'IT Intern',
  required_hours: 486,
  start_date: '2026-06-01',
  end_date: '2026-11-30',
  is_active: 1,
  created_at: '',
  remote_id: '33333333-3333-4333-8333-333333333333',
  cloud_version: 0,
  server_updated_at: null,
  local_updated_at: '',
  deleted_at: null,
  sync_status: 'local',
  sync_error: null,
};

const record: TimeRecord = {
  id: 1,
  internship_id: 1,
  date: '2026-09-01',
  time_in: '08:00',
  time_out: '17:00',
  am_time_in: '08:00',
  am_time_out: '12:00',
  pm_time_in: '13:00',
  pm_time_out: '17:00',
  break_minutes: 60,
  total_minutes: 480,
  total_hours: 8,
  notes: 'Configured office workstations.',
  created_at: '',
  remote_id: '55555555-5555-4555-8555-555555555555',
  cloud_version: 0,
  server_updated_at: null,
  local_updated_at: '',
  deleted_at: null,
  sync_status: 'local',
  sync_error: null,
};

const template = new Uint8Array(
  readFileSync(join(__dirname, '..', '..', 'assets', 'OJT-Daily-Time-Record-Template.pdf')),
);

describe('fillOfficialTmcPdf', () => {
  it('preserves the original first page and removes only its blank second page', async () => {
    const source = await PDFDocument.load(template);
    expect(source.getPageCount()).toBe(2);

    const output = await fillOfficialTmcPdf(template, {
      user,
      internship,
      records: [record],
      monthIso: '2026-09-01',
    });
    const filled = await PDFDocument.load(output);

    expect(filled.getPageCount()).toBe(1);
    expect(filled.getPage(0).getSize()).toEqual(source.getPage(0).getSize());
    expect(output).not.toEqual(template);
  });

  it('rejects a different PDF instead of writing onto incorrect coordinates', async () => {
    const wrong = await PDFDocument.create();
    wrong.addPage([100, 100]);

    await expect(
      fillOfficialTmcPdf(await wrong.save(), {
        user,
        internship,
        records: [],
        monthIso: '2026-09-01',
      }),
    ).rejects.toThrow('unexpected page size');
  });
});

describe('official PDF overlay geometry', () => {
  it('places all 31 overlays inside the source table', () => {
    const { top, height } = OFFICIAL_PDF_LAYOUT.rows;
    const tableBottom = top + OFFICIAL_FORM_ROWS * height;

    expect(tableBottom).toBeCloseTo(708.35, 2);
    expect(OFFICIAL_PDF_LAYOUT.rows.amIn.x).toBeGreaterThan(35.4);
    expect(
      OFFICIAL_PDF_LAYOUT.rows.experience.x +
        OFFICIAL_PDF_LAYOUT.rows.experience.width,
    ).toBeCloseTo(576.38, 2);
  });

  it('shrinks and truncates text to the requested cell width', async () => {
    const document = await PDFDocument.create();
    const font = document.embedStandardFont(StandardFonts.Helvetica);
    const fitted = fitTextToWidth(
      font,
      'A very long accomplishment note that cannot fit inside one fixed-height row',
      60,
      8,
      5,
    );

    expect(fitted.size).toBe(5);
    expect(fitted.text.endsWith('...')).toBe(true);
    expect(font.widthOfTextAtSize(fitted.text, fitted.size)).toBeLessThanOrEqual(60);
  });

  it('replaces unsupported symbols instead of aborting the export', async () => {
    const document = await PDFDocument.create();
    const font = document.embedStandardFont(StandardFonts.Helvetica);
    const fitted = fitTextToWidth(font, 'Installed router 🚀', 200, 8, 5);

    expect(fitted.text).toContain('?');
  });
});
