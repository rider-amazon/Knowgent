import type { ErrorCode } from './contracts.ts';

export class ApplicationError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string) { super(message); this.code = code; }
}
