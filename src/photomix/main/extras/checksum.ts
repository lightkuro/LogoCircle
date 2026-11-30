/** SHA-256 checks. Uses Web Crypto, which the page, workers and Node all have. */

export async function sha256Hex(data: Uint8Array | ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data as BufferSource);
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) hex += bytes[i].toString(16).padStart(2, '0');
  return hex;
}

export type Mismatch = 'size' | 'checksum';

/** Null when `data` is exactly the pinned bytes; otherwise what is wrong with it. */
export async function checkBytes(data: Uint8Array, expected: { bytes: number; sha256: string }): Promise<Mismatch | null> {
  if (data.byteLength !== expected.bytes) return 'size';
  return (await sha256Hex(data)) === expected.sha256.toLowerCase() ? null : 'checksum';
}
