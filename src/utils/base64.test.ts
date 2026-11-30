/**
 * Base64 encoding, checked against a reference implementation.
 *
 * The expectations are `Buffer`'s, not hand-written strings, so this asserts
 * agreement with an independent encoder across every input length rather than
 * re-stating the same table the implementation was built from. A base64 bug
 * corrupts an image in a way that is invisible until someone prints it, and a
 * hand-written table would only catch the cases somebody thought of.
 *
 * `Buffer` is available because the suite runs in `testEnvironment: 'node'`.
 * The implementation deliberately does not use it — see `utils/base64.ts`.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join, normalize } from 'node:path';

import { toBase64, toDataUri } from '@/utils/base64';

const bytes = (...values: number[]) => new Uint8Array(values);

/** Every length 0-8, so all four padding cases and all three alignments. */
const EVERY_LENGTH_UP_TO_EIGHT = Array.from({ length: 9 }, (_, n) => n);

describe('toBase64', () => {
  it.each(EVERY_LENGTH_UP_TO_EIGHT)(
    'matches Buffer for a %i-byte input',
    (n) => {
      const input = Uint8Array.from({ length: n }, (_, i) => (i * 37 + 11) % 256);
      expect(toBase64(input)).toBe(Buffer.from(input).toString('base64'));
    },
  );

  it('matches Buffer for every byte value', () => {
    const input = Uint8Array.from({ length: 256 }, (_, i) => i);
    expect(toBase64(input)).toBe(Buffer.from(input).toString('base64'));
  });

  it.each([
    [[], ''],
    [[77], 'TQ=='],
    [[77, 97], 'TWE='],
    [[77, 97, 110], 'TWFu'],
    [[77, 97, 110, 105], 'TWFuaQ=='],
  ])('encodes %o as %o', (input, expected) => {
    expect(toBase64(bytes(...input))).toBe(expected);
  });

  it('encodes the PNG magic number, the first bytes of a real seal', () => {
    expect(toBase64(bytes(0x89, 0x50, 0x4e, 0x47))).toBe('iVBORw==');
  });

  it('encodes a 3-byte group with no padding at all', () => {
    expect(toBase64(bytes(0xff, 0xff, 0xff))).not.toContain('=');
  });

  it('pads to a multiple of 4, which is what an <img src> requires', () => {
    for (let n = 0; n <= 8; n += 1) {
      const input = Uint8Array.from({ length: n }, (_, i) => i);
      expect(toBase64(input).length % 4).toBe(0);
    }
  });

  it('emits only alphabet and padding characters', () => {
    const input = Uint8Array.from({ length: 300 }, (_, i) => (i * 91) % 256);
    expect(toBase64(input)).toMatch(/^[A-Za-z0-9+/]*={0,2}$/);
  });

  it('treats high bytes as unsigned rather than going negative', () => {
    // The classic bug: masking with 0xFF after a signed shift turns 0xFF into
    // 0, silently corrupting the image rather than throwing.
    expect(toBase64(bytes(0xff))).toBe(Buffer.from([0xff]).toString('base64'));
    expect(toBase64(bytes(0xff, 0xff, 0xff))).toBe(Buffer.from([0xff, 0xff, 0xff]).toString('base64'));
  });

  it('does not mutate its input', () => {
    const input = new Uint8Array([1, 2, 3, 4, 5]);
    const copy = new Uint8Array(input);
    toBase64(input);
    expect(input).toEqual(copy);
  });

  it('is safe on a zero-length input', () => {
    expect(toBase64(new Uint8Array(0))).toBe('');
  });

  it('handles input longer than one 24-bit group without dropping bytes', () => {
    // A short input alone would not catch an off-by-one in the loop stride.
    const input = Uint8Array.from({ length: 10_000 }, (_, i) => i % 256);
    expect(toBase64(input)).toBe(Buffer.from(input).toString('base64'));
  });
});

describe('toDataUri', () => {
  it('builds a padded data URI with the given MIME type', () => {
    expect(toDataUri('image/png', bytes(77, 97, 110))).toBe('data:image/png;base64,TWFu');
  });

  it('produces exactly what an <img src> needs', () => {
    const uri = toDataUri('image/png', Uint8Array.from({ length: 7 }, (_, i) => i));
    expect(uri.startsWith('data:image/png;base64,')).toBe(true);
    expect(uri.split(',')[1].length % 4).toBe(0);
  });
});

describe('the official OJT PDF asset', () => {
  const path = join(__dirname, '..', '..', 'assets', 'OJT-Daily-Time-Record-Template.pdf');
  const file = new Uint8Array(readFileSync(path));

  it('exists where pdfService requires it, with the exact case', () => {
    expect(path.endsWith(join('assets', 'OJT-Daily-Time-Record-Template.pdf'))).toBe(true);
    expect(file.byteLength).toBeGreaterThan(0);
  });

  it('is a real PDF', () => {
    expect(Buffer.from(file.slice(0, 5)).toString('ascii')).toBe('%PDF-');
  });

  it('survives the base64 round trip byte for byte', () => {
    expect(Buffer.from(toBase64(file), 'base64')).toEqual(Buffer.from(file));
  });

  it('is the file pdfService actually requires, resolved the way Metro resolves it', () => {
    const serviceDir = join(__dirname, '..', 'services');
    const source = readFileSync(join(serviceDir, 'pdfService.ts'), 'utf8');

    const required = source.match(
      /require\('([^']*OJT-Daily-Time-Record-Template\.pdf)'\)/,
    );
    expect(required).not.toBeNull();

    const resolved = normalize(join(serviceDir, required![1]));
    expect(existsSync(resolved)).toBe(true);
    expect(resolved).toBe(normalize(path));
  });
});
