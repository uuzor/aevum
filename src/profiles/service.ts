import type { Database } from '../db/client.ts'
import { isUniqueViolation } from '../db/errors.ts'
import {
  findProfile,
  findProfileByUsername,
  updateProfile,
  upsertProfile,
} from '../db/repositories/profiles.ts'
import type { ProfileRow } from '../db/types.ts'
import { AppError } from '../http/errors.ts'
import {
  AVATAR_URL_MAX_LENGTH,
  USERNAME_PATTERN,
  isAcceptableAvatarUrl,
  isReservedUsername,
  normalizeUsername,
} from './values.ts'

export interface ProfileView {
  address: string
  username: string | null
  avatarUrl: string | null
  kind: 'human' | 'agent'
  createdAt: string
  updatedAt: string
}

export interface ProfileUpdateInput {
  /** `null` releases the name; `undefined` leaves it alone. */
  username?: string | null
  avatarUrl?: string | null
}

export interface ProfileServiceDeps {
  db: Database
}

export interface ProfileService {
  me(address: string): Promise<ProfileView>
  byUsername(username: string): Promise<ProfileView>
  update(address: string, input: ProfileUpdateInput): Promise<ProfileView>
}

export function createProfileService(deps: ProfileServiceDeps): ProfileService {
  const { db } = deps

  return {
    async me(address) {
      const row = await findProfile(db, address)
      return toView(row ?? (await upsertProfile(db, address)))
    },

    async byUsername(raw) {
      const username = normalizeUsername(raw)
      // A name outside the charset cannot exist, so it is not worth a query.
      if (!USERNAME_PATTERN.test(username)) throw notFound()
      const row = await findProfileByUsername(db, username)
      if (row === null) throw notFound()
      return toView(row)
    },

    async update(address, input) {
      const patch: { username?: string | null; avatarUrl?: string | null } = {}

      if (input.username !== undefined) {
        if (input.username === null) {
          patch.username = null
        } else {
          const username = normalizeUsername(input.username)
          if (!USERNAME_PATTERN.test(username)) {
            throw new AppError(
              400,
              'VALIDATION_FAILED',
              'username must be 3-20 characters of a-z, 0-9 or _',
              { field: 'username' },
            )
          }
          if (isReservedUsername(username)) {
            throw new AppError(409, 'USERNAME_UNAVAILABLE', 'that username is reserved', {
              reason: 'reserved',
            })
          }
          patch.username = username
        }
      }

      if (input.avatarUrl !== undefined) {
        if (input.avatarUrl === null) {
          patch.avatarUrl = null
        } else {
          const url = input.avatarUrl.trim()
          if (!isAcceptableAvatarUrl(url)) {
            throw new AppError(
              400,
              'VALIDATION_FAILED',
              `avatarUrl must be an https: URL of at most ${AVATAR_URL_MAX_LENGTH} characters`,
              { field: 'avatarUrl' },
            )
          }
          patch.avatarUrl = url
        }
      }

      try {
        const row = await updateProfile(db, address, patch)
        if (row === null) throw notFound()
        return toView(row)
      } catch (error) {
        // Two callers can pass the pre-check; the unique constraint decides.
        if (isUniqueViolation(error, 'profiles_username_key')) {
          throw new AppError(409, 'USERNAME_UNAVAILABLE', 'that username is taken', {
            reason: 'taken',
          })
        }
        throw error
      }
    },
  }
}

function notFound(): AppError {
  return new AppError(404, 'PROFILE_NOT_FOUND', 'no profile with that username')
}

function toView(row: ProfileRow): ProfileView {
  return {
    address: row.address,
    username: row.username,
    avatarUrl: row.avatar_url,
    kind: row.kind,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  }
}
