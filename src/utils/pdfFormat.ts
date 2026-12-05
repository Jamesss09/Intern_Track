import { startOfMonthIso } from './dateFormatter';

/**
 * User-facing names for the two PDF documents.
 *
 * Kept outside the screen so Create, Save, and Print cannot drift into using
 * different terminology for the same selected document.
 */

export type RecordPdfFormat = 'tmc' | 'detail';

export interface RecordPdfFormatCopy {
  selectorLabel: string;
  selectorHint: string;
  previewLabel: string;
  saveLabel: string;
  printLabel: string;
}

export type RecordPdfSelection =
  | { format: 'tmc'; monthIso: string }
  | { format: 'detail' };

/**
 * Resolve the screen's visible choice into the document both Save and Print use.
 *
 * The official form is month-scoped and therefore unavailable until a month is
 * known. The detailed log covers the whole placement and needs no month.
 */
export const resolveRecordPdfSelection = (
  format: RecordPdfFormat,
  monthIso: string | null,
): RecordPdfSelection | null => {
  if (format === 'detail') return { format: 'detail' };
  return monthIso ? { format: 'tmc', monthIso } : null;
};

/** Open the most recent month with attendance unless a month was chosen explicitly. */
export const resolveRecordPdfMonth = (
  placementStart: string,
  today: string,
  loggedMonthsNewestFirst: readonly string[],
  chosenMonth: string | null,
): { month: string; firstMonth: string; lastMonth: string } => {
  const startMonth = startOfMonthIso(placementStart);
  const currentMonth = startOfMonthIso(today);
  const latestLogged = loggedMonthsNewestFirst[0];
  const earliestLogged = loggedMonthsNewestFirst.at(-1) ?? startMonth;
  const firstMonth = earliestLogged < startMonth ? earliestLogged : startMonth;
  const lastMonth = [startMonth, currentMonth, latestLogged ?? currentMonth].sort()[2];
  if (!chosenMonth) return { month: latestLogged ?? lastMonth, firstMonth, lastMonth };

  // An edit or a sync can remove the last record in the selected month.
  // Keep that selection visible so the user can decide where to export next.
  const month = startOfMonthIso(chosenMonth);
  return {
    month,
    firstMonth: month < firstMonth ? month : firstMonth,
    lastMonth: month > lastMonth ? month : lastMonth,
  };
};

export const RECORD_PDF_FORMAT_COPY: Record<RecordPdfFormat, RecordPdfFormatCopy> = {
  tmc: {
    selectorLabel: 'Official OJT Form',
    selectorHint: 'Matches the school form, one month per sheet, for the supervisor to sign',
    previewLabel: 'Preview Official OJT Form',
    saveLabel: 'Save Official OJT Form',
    printLabel: 'Print Official OJT Form',
  },
  detail: {
    selectorLabel: 'Detailed Log',
    selectorHint: 'Every logged day, including breaks, totals, and placement progress',
    previewLabel: 'Preview Detailed Log',
    saveLabel: 'Save Detailed Log',
    printLabel: 'Print Detailed Log',
  },
};
