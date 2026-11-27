import { assertRedisPrefix } from '@thedoctorweb_agency/qpanel-common/session/keyspace'

/** The port of this service (ADR-004). */
export const DEFAULT_PORT = 4143

/**
 * The environment is unusable. ⚠️ Every message names variables and never quotes a value: what is in an env value is a
 * password or a connection string.
 */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ConfigError'
  }
}

/**
 * What the service cannot start without. The `REDIS_*` names are fixed by `@axiumine/koa-utils`' client, which reads
 * them straight from `process.env`: they are checked here so a missing one stops the boot with its name, instead of
 * becoming `redis://undefined:undefined` a minute later. `KEYGRIP_KEK` is not here on purpose: this service signs no
 * cookie and holds no key set (the Keygrip record is read by the services that sign).
 */
export const REQUIRED_ENV = [
  'REDIS_IS_CLUSTER',
  'REDIS_DB1_HOST',
  'REDIS_DB1_PORT',
  'REDIS_DB2_HOST',
  'REDIS_DB2_PORT',
  'REDIS_DB3_HOST',
  'REDIS_DB3_PORT',
  'REDIS_USERNAME',
  'REDIS_PASSWORD',
  'REDIS_KEY',
  'DATABASE_URL',
  'QPANEL_MASTER_KEY_PATH'
] as const

const REDIS_PORTS = ['REDIS_DB1_PORT', 'REDIS_DB2_PORT', 'REDIS_DB3_PORT'] as const

export interface Config {
  /** The port to listen on; `0` asks the system for a free one (the tests). */
  readonly port: number
  /** `NODE_ENV === 'production'`: introspection off. */
  readonly production: boolean
  /** `TRUST_PROXY=1`: the client address is the one nginx forwards (`X-Forwarded-For`). Off, it is the socket's. */
  readonly trustProxy: boolean
  /** `REDIS_KEY`: `qpanel_<env>:`, trailing colon included. */
  readonly redisKey: string
  /** `DATABASE_URL`: the app role's URL. Never logged, never in an error. */
  readonly databaseUrl: string
  /** `QPANEL_MASTER_KEY_PATH`: the master key file, read once at boot. */
  readonly masterKeyPath: string
}

/** A port in its canonical decimal form: `String(port) === value` refuses `08080`, `1e3`, `0x50`, ` 80` and `80.0` alike. */
function isPort(value: string, lowest: number): boolean {
  const port = Number(value)

  return Number.isInteger(port) && String(port) === value && port >= lowest && port <= 65535
}

/**
 * Reads and checks the environment. Throws `ConfigError` naming the variables at fault, and `SessionInputError` (a fixed
 * message) when `REDIS_KEY` is not `qpanel_<dev|staging|prod>:`. Values are never echoed.
 */
export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const values = Object.fromEntries(REQUIRED_ENV.map((name) => [name, env[name] ?? ''])) as Record<
    (typeof REQUIRED_ENV)[number],
    string
  >
  const missing = REQUIRED_ENV.filter((name) => values[name] === '')

  if (missing.length > 0) {
    throw new ConfigError(`Missing environment variables: ${missing.join(', ')}`)
  }

  if (values.REDIS_IS_CLUSTER !== '1') {
    throw new ConfigError('REDIS_IS_CLUSTER must be 1: qPanel talks to a Redis cluster')
  }

  const badPorts = REDIS_PORTS.filter((name) => !isPort(values[name], 1))

  if (badPorts.length > 0) {
    throw new ConfigError(`Not a port number: ${badPorts.join(', ')}`)
  }

  const port = env['PORT'] ?? ''

  if (port !== '' && !isPort(port, 0)) {
    throw new ConfigError('Not a port number: PORT')
  }

  assertRedisPrefix(values.REDIS_KEY)

  return {
    port: port === '' ? DEFAULT_PORT : Number(port),
    production: env['NODE_ENV'] === 'production',
    trustProxy: env['TRUST_PROXY'] === '1',
    redisKey: values.REDIS_KEY,
    databaseUrl: values.DATABASE_URL,
    masterKeyPath: values.QPANEL_MASTER_KEY_PATH
  }
}
