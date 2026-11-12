export type AppErrorCode =
  | 'VALIDATION_ERROR'
  | 'NOT_FOUND'
  | 'PERMISSION_DENIED'
  | 'PATH_SECURITY_ERROR'
  | 'MEDIA_PROBE_FAILED'
  | 'UNSUPPORTED_FORMAT'
  | 'FFMPEG_NOT_AVAILABLE'
  | 'FFMPEG_EXECUTION_FAILED'
  | 'AI_EXECUTION_FAILED'
  | 'JOB_CANCELLED'
  | 'EXPORT_VERIFICATION_FAILED'
  | 'STORAGE_ERROR';

export interface AppError {
  readonly code: AppErrorCode;
  readonly message: string;
  readonly userMessage: string;
  readonly recoverable: boolean;
  readonly details?: Readonly<Record<string, unknown>>;
}

export type Result<T, E = AppError> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

/** Constructs a successful Result wrapper. */
export function ok<T>(value: T): Result<T, never> {
  return { ok: true, value };
}

/** Constructs a failed Result wrapper. */
export function err<E>(error: E): Result<never, E> {
  return { ok: false, error };
}

/** Creates a structured AppError with both developer and user-facing messages. */
export function createAppError(
  code: AppErrorCode,
  message: string,
  options?: {
    readonly userMessage?: string;
    readonly recoverable?: boolean;
    readonly details?: Readonly<Record<string, unknown>>;
  },
): AppError {
  return {
    code,
    message,
    userMessage: options?.userMessage ?? message,
    recoverable: options?.recoverable ?? true,
    ...(options?.details !== undefined ? { details: options.details } : {}),
  };
}

