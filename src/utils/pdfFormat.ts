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
  createLabel: string;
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

export const RECORD_PDF_FORMAT_COPY: Record<RecordPdfFormat, RecordPdfFormatCopy> = {
  tmc: {
    selectorLabel: 'Official OJT Form',
    selectorHint: 'Matches the school form, one month per sheet, for the supervisor to sign',
    createLabel: 'Create Official OJT Form',
    saveLabel: 'Save Official OJT Form',
    printLabel: 'Print Official OJT Form',
  },
  detail: {
    selectorLabel: 'Detailed Log',
    selectorHint: 'Every logged day, including breaks, totals, and placement progress',
    createLabel: 'Create Detailed Log',
    saveLabel: 'Save Detailed Log',
    printLabel: 'Print Detailed Log',
  },
};
