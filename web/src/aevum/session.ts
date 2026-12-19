/**
 * Where the bearer token lives.
 *
 * `sessionStorage`, not `localStorage`: the token is good for 15 minutes and
 * should not outlive the tab. A reload keeps it (so a refresh does not force a
 * wallet signature), closing the tab drops it.
 */
import type { SessionGrant } from './api/types'

export interface Session {
  token: string
  address: string
  sessionId: string
  /** Epoch milliseconds. */
  expiresAt: number
}

const STORAGE_KEY = 'aevum.session'
/** Refresh this long before expiry, so a request never races the deadline. */
const REFRESH_MARGIN_MS = 60_000

function parse(stored: string): Session | null {
  try {
    const raw = JSON.parse(stored) as Partial<Session>
    if (typeof raw.token !== 'string' || typeof raw.address !== 'string') return null
    if (typeof raw.expiresAt !== 'number' || raw.expiresAt <= Date.now()) return null
    return {
      token: raw.token,
      address: raw.address,
      sessionId: typeof raw.sessionId === 'string' ? raw.sessionId : '',
      expiresAt: raw.expiresAt,
    }
  } catch {
    return null
  }
}

class SessionStore {
  private current: Session | null = null
  private loaded = false
  private readonly listeners = new Set<() => void>()

  get(): Session | null {
    const session = this.read()
    // Expired is the same as absent, but clearing here would emit during render
    // when a component is the caller. Only real reads pay the cost of a write.
    if (session === null && this.current !== null) this.clear()
    return session
  }

  /**
   * Read-only: never mutates, so it is safe as a `useSyncExternalStore`
   * snapshot. An expired session reads as absent without being cleared.
   */
  private read(): Session | null {
    if (!this.loaded) {
      this.loaded = true
      const stored = typeof window === 'undefined' ? null : window.sessionStorage.getItem(STORAGE_KEY)
      this.current = stored === null ? null : parse(stored)
    }
    if (this.current !== null && this.current.expiresAt <= Date.now()) return null
    return this.current
  }

  set(grant: SessionGrant): Session {
    const session: Session = {
      token: grant.token,
      address: grant.address,
      sessionId: grant.sessionId,
      expiresAt: new Date(grant.expiresAt).getTime(),
    }
    this.current = session
    this.loaded = true
    if (typeof window !== 'undefined') {
      window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(session))
    }
    this.emit()
    return session
  }

  clear(): void {
    this.current = null
    this.loaded = true
    if (typeof window !== 'undefined') window.sessionStorage.removeItem(STORAGE_KEY)
    this.emit()
  }

  /** True when the token is still valid but close enough to expiry to replace. */
  needsRefresh(): boolean {
    const session = this.read()
    return session !== null && session.expiresAt - Date.now() < REFRESH_MARGIN_MS
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Stable between writes, so React can compare by identity. */
  snapshot = (): Session | null => this.read()

  private emit(): void {
    for (const listener of this.listeners) listener()
  }
}

export const sessionStore = new SessionStore()
