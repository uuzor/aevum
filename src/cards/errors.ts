export type CardErrorCode =
  | 'CARD_NOT_FOUND'
  | 'CARD_NOT_READY'
  | 'CARD_FROZEN'
  | 'CARD_REVOKED'
  | 'CARD_UNFUNDED'
  | 'CARD_STATE'
  | 'CARD_KEYS_UNAVAILABLE'
  | 'INVALID_LIMITS'
  | 'INVALID_CARD'
  | 'AGENT_NOT_FOUND'
  | 'AGENT_NOT_READY'
  | 'AGENT_REVOKED'
  | 'CHARGE_POLICY_REFUSED'
  | 'CHARGE_INSUFFICIENT_FUNDS'
  | 'CHARGE_UNAUTHORISED'
  | 'CHARGE_FAILED'

const STATUS: Record<CardErrorCode, number> = {
  CARD_NOT_FOUND: 404,
  // Half-built: the browser still has a step to finish.
  CARD_NOT_READY: 409,
  CARD_FROZEN: 423,
  CARD_REVOKED: 410,
  CARD_UNFUNDED: 409,
  CARD_STATE: 409,
  CARD_KEYS_UNAVAILABLE: 503,
  INVALID_LIMITS: 400,
  INVALID_CARD: 400,
  AGENT_NOT_FOUND: 404,
  AGENT_NOT_READY: 409,
  AGENT_REVOKED: 410,
  // The refusal the product exists for: the contract's policy said no, and
  // there is no path around it for anyone holding the agent's key.
  CHARGE_POLICY_REFUSED: 422,
  CHARGE_INSUFFICIENT_FUNDS: 402,
  CHARGE_UNAUTHORISED: 401,
  CHARGE_FAILED: 502,
}

export class CardError extends Error {
  readonly code: CardErrorCode
  readonly status: number

  constructor(code: CardErrorCode, message: string) {
    super(message)
    this.name = 'CardError'
    this.code = code
    this.status = STATUS[code]
  }
}

export function isCardError(error: unknown): error is CardError {
  return error instanceof CardError
}
