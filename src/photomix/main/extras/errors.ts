/** Why an extras call failed. `message` is ready to show; `code` is for deciding what to do. */
export type ExtrasErrorCode =
  | 'unknown-pack'
  | 'not-installed'
  | 'needs-webgpu'
  | 'cancelled'
  | 'download-failed'
  | 'checksum'
  | 'storage-full'
  | 'no-storage'
  | 'no-subject'
  | 'nothing-marked'
  | 'failed';

export class ExtrasError extends Error {
  readonly code: ExtrasErrorCode;
  constructor(code: ExtrasErrorCode, message: string) {
    super(message);
    this.name = 'ExtrasError';
    this.code = code;
  }
}

/** Errors cross the worker boundary as plain data. */
export function errorToData(e: unknown): { code: ExtrasErrorCode; message: string } {
  if (e instanceof ExtrasError) return { code: e.code, message: e.message };
  return { code: 'failed', message: e instanceof Error ? e.message : String(e) };
}
