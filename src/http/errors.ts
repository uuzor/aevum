export class AppError extends Error {
  readonly status: number
  readonly code: string
  readonly details: unknown

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message)
    this.name = 'AppError'
    this.status = status
    this.code = code
    this.details = details
  }
}

export class ValidationError extends AppError {
  constructor(field: string, message: string) {
    super(400, 'VALIDATION_FAILED', message, { field })
    this.name = 'ValidationError'
  }
}
