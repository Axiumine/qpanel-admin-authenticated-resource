// The secrets this service takes from the owner's Infisical (parent ADR-040). The client is qpanel-common's. The master key
// of the vault is not one of them: it stays a file (`QPANEL_MASTER_KEY_PATH`, parent ADR-007), and only its path may come
// from there.
import { describeInfisicalLoad, type InfisicalFetch, loadInfisicalSecrets } from '@axiumine/qpanel-common/config/infisical'

import { REQUIRED_ENV } from './config.mts'

/**
 * What this service reads, and so what Infisical may give it: nothing else a folder holds reaches the process. `NODE_ENV`
 * stays with whoever starts it.
 */
export const INFISICAL_NAMES: readonly string[] = [
  ...REQUIRED_ENV,
  'REDIS_TLS',
  'PORT',
  'TRUST_PROXY',
  'DSN',
  'SOCKETLABS_SERVER_ID',
  'SOCKETLABS_SERVER_APIKEY',
  'EMAIL_FROM',
  'APP_DOMAIN',
  'PLATFORM_NAME'
]

/** The folders read unless `INFISICAL_SECRET_PATHS` names others: what the services share, then this one's own. */
export const INFISICAL_SECRET_PATHS: readonly string[] = ['/shared', '/qpanel-admin-authenticated-resource']

/** What the daily domain reminder reads of them: it opens no Redis and reads no key. */
export const REMINDER_INFISICAL_NAMES: readonly string[] = [
  'DATABASE_URL',
  'DSN',
  'SOCKETLABS_SERVER_ID',
  'SOCKETLABS_SERVER_APIKEY',
  'EMAIL_FROM',
  'APP_DOMAIN',
  'PLATFORM_NAME'
]

/**
 * Fills `env` from Infisical when the `INFISICAL_*` settings are there, and prints which names it set; without them it does
 * nothing. Rejects with qpanel-common's `InfisicalError`, whose message quotes no value.
 */
export async function loadFromInfisical(
  env: NodeJS.ProcessEnv,
  fetch: InfisicalFetch,
  print: (line: string) => void,
  names: readonly string[] = INFISICAL_NAMES
): Promise<void> {
  const load = await loadInfisicalSecrets(env, { names, secretPaths: INFISICAL_SECRET_PATHS, fetch })

  if (load !== undefined) print(describeInfisicalLoad(load))
}
