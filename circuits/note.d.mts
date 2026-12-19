export declare const DEPTH: number

export declare const hex: (value: bigint | number) => string

export interface Note {
  secret: bigint
  salt: bigint
  amount: bigint
  commitment: bigint
  leaf: bigint
  nullifier: bigint
}

export interface NoteKit {
  P: (...xs: bigint[]) => bigint
  zeros: bigint[]
  pathFor: (leaves: bigint[], index: number) => bigint[]
  rootOf: (leaves: bigint[]) => bigint
  indicesFor: (index: number) => number[]
  note: (secret: bigint, salt: bigint, amount: bigint) => Note
  addressField: (strkey: string) => bigint
}

export declare function createNoteKit(): Promise<NoteKit>
