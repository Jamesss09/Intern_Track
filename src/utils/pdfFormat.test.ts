import {
  RECORD_PDF_FORMAT_COPY,
  resolveRecordPdfMonth,
  resolveRecordPdfSelection,
  type RecordPdfFormat,
} from './pdfFormat';

describe('RECORD_PDF_FORMAT_COPY', () => {
  it.each([
    ['tmc', 'Official OJT Form'],
    ['detail', 'Detailed Log'],
  ] satisfies [RecordPdfFormat, string][])(
    'names the selected %s format in every action',
    (format, documentName) => {
      const copy = RECORD_PDF_FORMAT_COPY[format];

      expect(copy.selectorLabel).toBe(documentName);
      expect(copy.previewLabel).toContain(documentName);
      expect(copy.saveLabel).toContain(documentName);
      expect(copy.printLabel).toContain(documentName);
    },
  );

  it('keeps the two formats visibly distinct', () => {
    expect(RECORD_PDF_FORMAT_COPY.tmc).not.toEqual(RECORD_PDF_FORMAT_COPY.detail);
  });
});

describe('resolveRecordPdfSelection', () => {
  it('routes the official form with its selected month', () => {
    expect(resolveRecordPdfSelection('tmc', '2026-09-01')).toEqual({
      format: 'tmc',
      monthIso: '2026-09-01',
    });
  });

  it('routes the detailed log without a month', () => {
    expect(resolveRecordPdfSelection('detail', null)).toEqual({ format: 'detail' });
    expect(resolveRecordPdfSelection('detail', '2026-09-01')).toEqual({ format: 'detail' });
  });

  it('does not route an official form before a month is available', () => {
    expect(resolveRecordPdfSelection('tmc', null)).toBeNull();
  });
});

describe('resolveRecordPdfMonth', () => {
  it('opens the latest logged month when the current month has no records', () => {
    expect(resolveRecordPdfMonth('2026-10-01', '2026-12-05', ['2026-11-01', '2026-09-01'], null))
      .toEqual({ month: '2026-11-01', firstMonth: '2026-09-01', lastMonth: '2026-12-01' });
  });

  it('honors a chosen month and offers a sensible blank month for an empty placement', () => {
    expect(resolveRecordPdfMonth('2026-10-01', '2026-12-05', ['2026-11-01'], '2026-10-01').month)
      .toBe('2026-10-01');
    expect(resolveRecordPdfMonth('2027-01-24', '2026-12-05', [], null))
      .toEqual({ month: '2027-01-01', firstMonth: '2027-01-01', lastMonth: '2027-01-01' });
  });

  it('keeps December selected after a refresh removes its last record', () => {
    expect(resolveRecordPdfMonth('2027-10-01', '2027-11-30', ['2027-11-01'], '2027-12-17'))
      .toEqual({ month: '2027-12-01', firstMonth: '2027-10-01', lastMonth: '2027-12-01' });
  });
});
