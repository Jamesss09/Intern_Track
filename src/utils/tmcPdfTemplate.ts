/**
 * Writes attendance onto the college's original PDF page.
 *
 * The source PDF remains the background, so its banner, seal, typography,
 * borders, proportions, 31 rows, and signature areas are not approximated by
 * HTML. Coordinates below were measured from that PDF's own drawing commands.
 */

import {
  PDFDocument,
  StandardFonts,
  type PDFFont,
  type PDFPage,
  rgb,
} from 'pdf-lib';
import type { Internship, TimeRecord, User } from '@/types';
import { formatDateLong } from './dateFormatter';
import { buildDayRows, courseBlock, OFFICIAL_FORM_ROWS } from './tmcFormTemplate';

export interface OfficialTmcPdfData {
  user: User;
  internship: Internship;
  records: TimeRecord[];
  monthIso: string;
}

interface Cell {
  /** Left edge in PDF points. */
  x: number;
  /** Top edge in PDF points, using the source document's top-left coordinate system. */
  y: number;
  width: number;
  height: number;
}

/**
 * Geometry of the supplied template.
 *
 * Exported so tests can pin the overlay to the real table rather than merely
 * checking that a PDF was produced.
 */
export const OFFICIAL_PDF_LAYOUT = {
  expectedWidth: 612.2,
  expectedHeight: 941.2,
  info: {
    name: { x: 144.05, y: 165.03, width: 183.05, height: 18.02 },
    office: { x: 391.53, y: 165.03, width: 184.85, height: 18.02 },
    courseBlock: { x: 144.05, y: 183.45, width: 183.05, height: 18 },
    period: { x: 391.53, y: 183.45, width: 184.85, height: 18 },
  },
  rows: {
    top: 246.45,
    height: 14.9,
    amIn: { x: 78.43, width: 53.22 },
    amOut: { x: 132.05, width: 53 },
    pmIn: { x: 185.45, width: 53.22 },
    pmOut: { x: 239.08, width: 53.22 },
    total: { x: 292.7, width: 56.4 },
    experience: { x: 349.5, width: 226.88 },
  },
} as const;

const cleanText = (font: PDFFont, value: string): string => {
  const flattened = value.replace(/\s+/g, ' ').trim();
  let safe = '';

  for (const character of flattened) {
    try {
      // Standard Helvetica uses WinAnsi. Keep every character it can encode and
      // replace only unsupported symbols, so one emoji cannot abort an export.
      font.widthOfTextAtSize(character, 8);
      safe += character;
    } catch {
      safe += '?';
    }
  }

  return safe;
};

interface FittedText {
  text: string;
  size: number;
}

/** Shrink, then truncate, so text never crosses a cell border. */
export const fitTextToWidth = (
  font: PDFFont,
  raw: string,
  maxWidth: number,
  preferredSize: number,
  minimumSize: number,
): FittedText => {
  const text = cleanText(font, raw);
  if (!text) return { text: '', size: preferredSize };

  let size = preferredSize;
  while (size > minimumSize && font.widthOfTextAtSize(text, size) > maxWidth) {
    size = Math.max(minimumSize, size - 0.25);
  }

  if (font.widthOfTextAtSize(text, size) <= maxWidth) return { text, size };

  const suffix = '...';
  let end = text.length;
  while (end > 0 && font.widthOfTextAtSize(`${text.slice(0, end).trimEnd()}${suffix}`, size) > maxWidth) {
    end -= 1;
  }

  return {
    text: end > 0 ? `${text.slice(0, end).trimEnd()}${suffix}` : '',
    size,
  };
};

const drawInCell = (
  page: PDFPage,
  font: PDFFont,
  value: string | null,
  cell: Cell,
  options: {
    align?: 'left' | 'center';
    preferredSize?: number;
    minimumSize?: number;
    padding?: number;
  } = {},
): void => {
  if (!value) return;

  const {
    align = 'left',
    preferredSize = 8,
    minimumSize = 5.5,
    padding = 3,
  } = options;
  const fitted = fitTextToWidth(
    font,
    value,
    cell.width - 2 * padding,
    preferredSize,
    minimumSize,
  );
  if (!fitted.text) return;

  const textWidth = font.widthOfTextAtSize(fitted.text, fitted.size);
  const x =
    align === 'center'
      ? cell.x + (cell.width - textWidth) / 2
      : cell.x + padding;

  // pdf-lib measures y from the bottom; the template measurements above use
  // the top-left origin exposed by the PDF's drawing geometry.
  const y =
    page.getHeight() -
    cell.y -
    (cell.height + fitted.size) / 2 +
    1;

  page.drawText(fitted.text, {
    x,
    y,
    size: fitted.size,
    font,
    color: rgb(0, 0, 0),
  });
};

const placementPeriod = (internship: Internship): string =>
  internship.end_date
    ? `${formatDateLong(internship.start_date)} - ${formatDateLong(internship.end_date)}`
    : `${formatDateLong(internship.start_date)} - Ongoing`;

/**
 * Return a one-page filled copy of the original official form.
 *
 * The supplied source contains a second blank page. Only generated copies drop
 * that page; the source asset is never edited.
 */
export const fillOfficialTmcPdf = async (
  templateBytes: Uint8Array,
  data: OfficialTmcPdfData,
): Promise<Uint8Array> => {
  const document = await PDFDocument.load(templateBytes);
  if (document.getPageCount() < 1) {
    throw new Error('The official OJT PDF template has no page.');
  }

  while (document.getPageCount() > 1) {
    document.removePage(document.getPageCount() - 1);
  }

  const page = document.getPage(0);
  const { width, height } = page.getSize();
  const { expectedWidth, expectedHeight } = OFFICIAL_PDF_LAYOUT;
  if (Math.abs(width - expectedWidth) > 0.5 || Math.abs(height - expectedHeight) > 0.5) {
    throw new Error('The official OJT PDF template has an unexpected page size.');
  }

  const font = document.embedStandardFont(StandardFonts.Helvetica);

  drawInCell(page, font, data.user.full_name, OFFICIAL_PDF_LAYOUT.info.name, {
    preferredSize: 8.5,
  });
  drawInCell(page, font, data.internship.company_name, OFFICIAL_PDF_LAYOUT.info.office, {
    preferredSize: 8.5,
  });
  drawInCell(page, font, courseBlock(data.user), OFFICIAL_PDF_LAYOUT.info.courseBlock, {
    preferredSize: 8.5,
  });
  drawInCell(page, font, placementPeriod(data.internship), OFFICIAL_PDF_LAYOUT.info.period, {
    preferredSize: 8,
    minimumSize: 5,
  });

  const rows = buildDayRows(data.monthIso, data.records);
  for (let index = 0; index < OFFICIAL_FORM_ROWS; index += 1) {
    const row = rows[index];
    const y = OFFICIAL_PDF_LAYOUT.rows.top + index * OFFICIAL_PDF_LAYOUT.rows.height;
    const cell = (column: { x: number; width: number }): Cell => ({
      x: column.x,
      y,
      width: column.width,
      height: OFFICIAL_PDF_LAYOUT.rows.height,
    });

    drawInCell(page, font, row.amIn, cell(OFFICIAL_PDF_LAYOUT.rows.amIn), {
      align: 'center',
      preferredSize: 7,
      minimumSize: 6,
      padding: 1,
    });
    drawInCell(page, font, row.amOut, cell(OFFICIAL_PDF_LAYOUT.rows.amOut), {
      align: 'center',
      preferredSize: 7,
      minimumSize: 6,
      padding: 1,
    });
    drawInCell(page, font, row.pmIn, cell(OFFICIAL_PDF_LAYOUT.rows.pmIn), {
      align: 'center',
      preferredSize: 7,
      minimumSize: 6,
      padding: 1,
    });
    drawInCell(page, font, row.pmOut, cell(OFFICIAL_PDF_LAYOUT.rows.pmOut), {
      align: 'center',
      preferredSize: 7,
      minimumSize: 6,
      padding: 1,
    });
    drawInCell(page, font, row.totalHours, cell(OFFICIAL_PDF_LAYOUT.rows.total), {
      align: 'center',
      preferredSize: 7,
      minimumSize: 6,
      padding: 1,
    });
    drawInCell(page, font, row.experience, cell(OFFICIAL_PDF_LAYOUT.rows.experience), {
      preferredSize: 6.5,
      minimumSize: 5,
      padding: 3,
    });
  }

  document.setTitle('Official OJT Daily Time Record');
  document.setCreator('InternTrack');
  document.setProducer('InternTrack');

  return document.save();
};
