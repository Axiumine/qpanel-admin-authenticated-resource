import { TEST_VERIFY_KEY } from './sessionKeys.mts'

/** A complete, valid environment for `readConfig`. Every value is made up: nothing here reaches a datastore. */
export function validEnv(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return {
    REDIS_IS_CLUSTER: '1',
    REDIS_DB1_HOST: 'redis1.test',
    REDIS_DB1_PORT: '6379',
    REDIS_DB2_HOST: 'redis2.test',
    REDIS_DB2_PORT: '6379',
    REDIS_DB3_HOST: 'redis3.test',
    REDIS_DB3_PORT: '6379',
    REDIS_USERNAME: 'qpanel_dev',
    REDIS_PASSWORD: 'x-made-up-redis-password',
    REDIS_KEY: 'qpanel_dev:',
    SESSION_VERIFY_KEY: TEST_VERIFY_KEY,
    DATABASE_URL: 'postgresql://qpanel_dev_app:x-made-up-db-password@postgres.test:5432/qpanel_dev?sslmode=disable',
    QPANEL_MASTER_KEY_PATH: '/nonexistent/qpanel-master.key',
    ...overrides
  }
}

/** The environment of a server that can send mail. Every value is made up: nothing here reaches SocketLabs. */
export function mailEnv(overrides: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    SOCKETLABS_SERVER_ID: '12345',
    SOCKETLABS_SERVER_APIKEY: 'x-made-up-socketlabs-api-key',
    EMAIL_FROM: 'noreply@example.test',
    PLATFORM_NAME: 'Made-up Panel',
    APP_DOMAIN: 'https://panel.example.test',
    ...overrides
  }
}
