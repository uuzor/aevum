export type AccountKey = "main" | "savings";

export type TxKind = "send" | "receive" | "deposit" | "move-in" | "move-out";

export type TxStatus = "done" | "pending";

export type PartyKind = "person" | "merchant" | "agent";

export interface Contact {
  id: string;
  name: string;
  address: string;
  handle?: string;
  /** Used for the deterministic avatar gradient. */
  hue: number;
  kind?: PartyKind;
}

export interface Txn {
  id: string;
  kind: TxKind;
  /** Set for person/merchant transfers; unset for deposits and account moves. */
  contactId?: string;
  note?: string;
  /** Always positive. Direction comes from `kind`. */
  amount: number;
  /** Display bucket (Today / Yesterday / Dec 7), derived from `timestamp` for live rows. */
  when: string;
  time: string;
  status: TxStatus;
  /** Unix seconds, when the row came from a block. Locally added contacts have none. */
  timestamp?: number;
  /** Set when the row came from (or settled on) a real chain. */
  hash?: string;
}

export interface Balances {
  /** Live ERC-20 balance. Undefined until the read lands (or when not live). */
  main?: number;
  /** SessionVault balance. Undefined when the vault is not configured / not loaded. */
  savings?: number;
}

export interface PayState {
  active: AccountKey;
  setActive: (account: AccountKey) => void;
  balances: Balances;
  contacts: Contact[];
  txns: Txn[];
  contactById: (id?: string) => Contact | undefined;
  netToday: number;
  weekFlow: number;
  activeBalance: number;
}
