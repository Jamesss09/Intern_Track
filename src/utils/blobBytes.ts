/**
 * Read a downloaded file as bytes **without** assuming `Blob.arrayBuffer()`.
 *
 * Supabase Storage's `download()` hands back a React Native `Blob`. RN 0.88's
 * Blob implements only `slice`, `close`, and the `size`/`type` getters — there
 * is no `arrayBuffer`, `text`, `bytes`, or `stream`. Calling it fails with
 * "undefined is not a function", which on the profile pull aborted the whole
 * synchronization before any time record was read. → [[Sync]]
 *
 * `FileReader` **is** installed by React Native and reads the same native blob
 * into an ArrayBuffer, so it is the portable path. The direct call is still
 * preferred wherever it exists (web, Node, tests) because it avoids the extra
 * reader allocation and the callback boundary.
 */

type BlobWithArrayBuffer = Blob & { arrayBuffer?: () => Promise<ArrayBuffer> };

export const readBlobBytes = async (blob: Blob): Promise<ArrayBuffer> => {
  const direct = (blob as BlobWithArrayBuffer).arrayBuffer;
  if (typeof direct === 'function') {
    return direct.call(blob);
  }

  if (typeof FileReader === 'undefined') {
    throw new Error('This device cannot read the downloaded file.');
  }

  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();

    reader.onerror = () => {
      reject(reader.error ?? new Error('The downloaded file could not be read.'));
    };

    reader.onload = () => {
      const result = reader.result;
      if (result instanceof ArrayBuffer) {
        resolve(result);
        return;
      }

      // `readAsArrayBuffer` cannot produce a string, but a cross-realm or
      // partially implemented FileReader can still hand back something else.
      // Failing here beats writing a bad avatar to disk.
      reject(new Error('The downloaded file was not binary data.'));
    };

    reader.readAsArrayBuffer(blob);
  });
};
