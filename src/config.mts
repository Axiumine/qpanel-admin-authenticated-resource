import { normalizeEmail } from '@axiumine/qpanel-common/auth/credentials'
import { assertRedisPrefix } from '@axiumine/qpanel-common/session/keyspace'

/** The port of this service (ADR-004). */
export const DEFAULT_PORT = 4143

/** Where it listens when `HOST` says nothing: only this machine, which is where nginx runs. */
export const DEFAULT_HOST = '127.0.0.1'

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
 * cookie and holds no key set (the Keygrip record is read by the services that sign). Nor is `SESSION_SIGNING_KEY`: it only **reads**
 * sessions, with the public key `SESSION_VERIFY_KEY` (ADR-053), so a compromise of it cannot write one.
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
  'SESSION_VERIFY_KEY',
  'DATABASE_URL',
  'QPANEL_MASTER_KEY_PATH'
] as const

const REDIS_PORTS = ['REDIS_DB1_PORT', 'REDIS_DB2_PORT', 'REDIS_DB3_PORT'] as const

/** The product name in the mails, when `PLATFORM_NAME` is empty. */
export const DEFAULT_PLATFORM_NAME = 'qPanel'

/**
 * What sending mail needs. Present only when `SOCKETLABS_SERVER_ID`, `SOCKETLABS_SERVER_APIKEY` and `EMAIL_FROM` are all set: the
 * service starts without them, and `requestEmailChange` then answers `MAIL_UNAVAILABLE` (the first thing `main` says is so).
 */
export interface MailConfig {
  /** `SOCKETLABS_SERVER_ID`: a positive integer. */
  readonly serverId: number
  /** `SOCKETLABS_SERVER_APIKEY`. ⚠️ A credential: never logged, never in an error. */
  readonly apiKey: string
  /** `EMAIL_FROM`, in the normal form of an email address. */
  readonly from: string
  /** `PLATFORM_NAME`, `qPanel` when empty. */
  readonly platformName: string
  /** The origin of `APP_DOMAIN` (the SPA's base URL): the confirmation link is built on it. */
  readonly appOrigin: string
}

export interface Config {
  /** The port to listen on; `0` asks the system for a free one (the tests). */
  readonly port: number
  /** The address to listen on: `HOST`, loopback when it is empty. nginx, on the same host, is what reaches this service. */
  readonly host: string
  /** `NODE_ENV` is `development` or `test`: introspection on. Any other value, or none, and it is off. */
  readonly introspection: boolean
  /** `TRUST_PROXY=1`: the client address is the one nginx forwards (`X-Forwarded-For`). Off, it is the socket's. */
  readonly trustProxy: boolean
  /** `REDIS_KEY`: `qpanel_<env>:`, trailing colon included. */
  readonly redisKey: string
  /** `SESSION_VERIFY_KEY`: the public key the sessions are checked with, base64 of 32 bytes (ADR-053). Not a secret. */
  readonly sessionVerifyKey: string
  /** `DATABASE_URL`: the app role's URL. Never logged, never in an error. */
  readonly databaseUrl: string
  /** `QPANEL_MASTER_KEY_PATH`: the master key file, read once at boot. */
  readonly masterKeyPath: string
  /** The mail settings, or `undefined` when mail is not set up (optional: see `MailConfig`). */
  readonly mail: MailConfig | undefined
}

/** A port in its canonical decimal form: `String(port) === value` refuses `08080`, `1e3`, `0x50`, ` 80` and `80.0` alike. */
function isPort(value: string, lowest: number): boolean {
  const port = Number(value)

  return Number.isInteger(port) && String(port) === value && port >= lowest && port <= 65535
}

/**
 * The origin of an `http` or `https` URL, or `undefined` for anything else. A missing value is read as the text `undefined`, which is
 * no URL, so an empty, a missing and a malformed value all end the same way, with no branch of their own to test.
 */
function originOf(value: string | undefined): string | undefined {
  const url = URL.parse(String(value))

  return url?.protocol === 'http:' || url?.protocol === 'https:' ? url.origin : undefined
}

/**
 * The mail settings. `undefined` when any of the three variables SocketLabs needs is empty (mail is optional); when all three are
 * set they must be usable, and then `APP_DOMAIN` is needed too, because the mail carries a link. ⚠️ Messages name variables, never
 * values: one of them is an API key.
 */
function readMailConfig(env: NodeJS.ProcessEnv): MailConfig | undefined {
  const serverId = env['SOCKETLABS_SERVER_ID'] ?? ''
  const apiKey = env['SOCKETLABS_SERVER_APIKEY'] ?? ''
  const from = env['EMAIL_FROM'] ?? ''

  if (serverId === '' || apiKey === '' || from === '') return undefined

  const id = Number(serverId)

  if (!Number.isSafeInteger(id) || id <= 0 || String(id) !== serverId) {
    throw new ConfigError('Not a SocketLabs server id: SOCKETLABS_SERVER_ID')
  }

  const sender = normalizeEmail(from)

  if (sender === null) throw new ConfigError('Not an email address: EMAIL_FROM')

  const appOrigin = originOf(env['APP_DOMAIN'])

  if (appOrigin === undefined) throw new ConfigError('Not an http or https URL: APP_DOMAIN')

  const platformName = env['PLATFORM_NAME'] ?? ''

  return {
    serverId: id,
    apiKey,
    from: sender,
    platformName: platformName === '' ? DEFAULT_PLATFORM_NAME : platformName,
    appOrigin
  }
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
    host: env['HOST'] === undefined || env['HOST'] === '' ? DEFAULT_HOST : env['HOST'],
    introspection: env['NODE_ENV'] === 'development' || env['NODE_ENV'] === 'test',
    trustProxy: env['TRUST_PROXY'] === '1',
    redisKey: values.REDIS_KEY,
    sessionVerifyKey: values.SESSION_VERIFY_KEY,
    databaseUrl: values.DATABASE_URL,
    masterKeyPath: values.QPANEL_MASTER_KEY_PATH,
    mail: readMailConfig(env)
  }
}

/** What the daily domain reminder needs: PostgreSQL and mail. It holds no key and opens no Redis. */
export interface ReminderConfig {
  readonly databaseUrl: string
  readonly mail: MailConfig
}

/** Reads and checks the environment of the reminder command. Unlike the service, it cannot do without mail. */
export function readReminderConfig(env: NodeJS.ProcessEnv): ReminderConfig {
  const databaseUrl = env['DATABASE_URL'] ?? ''

  if (databaseUrl === '') throw new ConfigError('Missing environment variables: DATABASE_URL')

  const mail = readMailConfig(env)

  if (mail === undefined) {
    throw new ConfigError('Mail is not set up: SOCKETLABS_SERVER_ID, SOCKETLABS_SERVER_APIKEY and EMAIL_FROM must all be set')
  }

  return { databaseUrl, mail }
}
