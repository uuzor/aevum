export const USERNAME_PATTERN = /^[a-z0-9_]{3,20}$/
export const AVATAR_URL_MAX_LENGTH = 512

/**
 * A username is how someone asks to be paid (§4.2), so a name that reads as
 * staff or as the product is an impersonation route, not just a style choice.
 */
export const RESERVED_USERNAMES: ReadonlySet<string> = new Set([
  'admin',
  'administrator',
  'aether',
  'aether_rails',
  'aetherrails',
  'aevum',
  'anonymous',
  'api',
  'billing',
  'contact',
  'dev',
  'guest',
  'help',
  'info',
  'mail',
  'mod',
  'moderator',
  'null',
  'official',
  'ops',
  'payments',
  'root',
  'security',
  'staff',
  'support',
  'system',
  'team',
  'test',
  'undefined',
  'www',
])

/** Case is folded so `Alice` and `alice` cannot become two accounts. */
export function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase()
}

export function isReservedUsername(username: string): boolean {
  return RESERVED_USERNAMES.has(username)
}

/**
 * Only the scheme is enforced. The URL is stored and handed back, never
 * fetched, so there is no request to forge — but it must not be a `javascript:`
 * or `data:` value that a browser would happily execute.
 */
export function isAcceptableAvatarUrl(raw: string): boolean {
  if (raw.length === 0 || raw.length > AVATAR_URL_MAX_LENGTH) return false
  try {
    return new URL(raw).protocol === 'https:'
  } catch {
    return false
  }
}
