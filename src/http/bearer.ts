import { AppError } from './errors.ts'

export function requireBearer(header: string | undefined): string {
  if (header === undefined) {
    throw new AppError(401, 'UNAUTHORIZED', 'missing Authorization header')
  }

  const [scheme, ...rest] = header.split(' ')
  if (scheme === undefined || scheme.toLowerCase() !== 'bearer') {
    throw new AppError(401, 'UNAUTHORIZED', 'expected a Bearer token')
  }

  const token = rest.join(' ').trim()
  if (token === '') throw new AppError(401, 'UNAUTHORIZED', 'empty bearer token')
  return token
}
