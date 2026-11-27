import { KeygripError } from '@thedoctorweb_agency/qpanel-common/session/errors'
import { describe, expect, it } from 'vitest'

import { startLiveService } from '../support/service.mts'

/**
 * A `REDIS_KEY` that names a namespace nobody seeded must stop the service at boot, not let it answer 498 to every
 * request while /health says ok. Its own file because `koa-utils`' Redis client is a singleton: this boot connects it,
 * fails and closes it, and the success path lives in `service.test.mts`.
 */
describe('boot against an unseeded Redis namespace', () => {
  it('refuses to start and says the namespace holds no Keygrip record', async () => {
    await expect(startLiveService({ seedNamespace: false })).rejects.toBeInstanceOf(KeygripError)
  })
})
