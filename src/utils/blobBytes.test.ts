import { readBlobBytes } from './blobBytes';

const fakeBlob = (): Blob => {
  const blob = { size: 3, type: 'image/jpeg', slice: () => blob };
  return blob as unknown as Blob;
};

describe('readBlobBytes', () => {
  const originalFileReader = globalThis.FileReader;

  afterEach(() => {
    globalThis.FileReader = originalFileReader;
  });

  it('uses the built-in arrayBuffer when the runtime provides one', async () => {
    const blob = new Blob([new Uint8Array([1, 2, 3])]);
    const bytes = await readBlobBytes(blob);

    expect(new Uint8Array(bytes)).toEqual(new Uint8Array([1, 2, 3]));
  });

  it('falls back to FileReader when the Blob has no arrayBuffer', async () => {
    const expected = new Uint8Array([4, 5, 6]).buffer;

    class FakeFileReader {
      result: ArrayBuffer | null = null;
      error: null = null;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;

      readAsArrayBuffer() {
        this.result = expected;
        queueMicrotask(() => this.onload?.());
      }
    }

    globalThis.FileReader = FakeFileReader as unknown as typeof FileReader;

    await expect(readBlobBytes(fakeBlob())).resolves.toBe(expected);
  });

  it('rejects clearly when neither path exists', async () => {
    globalThis.FileReader = undefined as unknown as typeof FileReader;

    await expect(readBlobBytes(fakeBlob())).rejects.toThrow(/cannot read/i);
  });
});
