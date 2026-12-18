import { env } from '../env'
import { sessionStore } from '../session'
import { ApiClient } from './client'
import { createApi } from './endpoints'

/**
 * The app's single API instance. The token is read per request, so signing in
 * or out does not require rebuilding anything.
 */
export const api = createApi(
  new ApiClient({
    baseUrl: env.apiUrl,
    getToken: () => sessionStore.get()?.token ?? null,
  }),
)

export { ApiClient, ApiError, UnauthorizedError, newIdempotencyKey } from './client'
export type { Api } from './endpoints'
export * from './types'
