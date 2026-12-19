export class DatabaseConfigError extends Error {
  readonly variable: string

  constructor(variable: string) {
    super(`missing required environment variable: ${variable}`)
    this.name = 'DatabaseConfigError'
    this.variable = variable
  }
}

export function loadDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const value = env.DATABASE_URL
  if (value === undefined || value.trim() === '') throw new DatabaseConfigError('DATABASE_URL')
  return value.trim()
}
