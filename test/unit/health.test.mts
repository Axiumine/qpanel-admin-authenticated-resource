import { afterEach, describe, expect, it, vi } from 'vitest'

import { checkHealth, DEFAULT_PROBE_TIMEOUT_MS, HEALTH_PATH, selectOne } from '../../src/health/health.mts'
import { startTestApp, type TestApp } from '../support/app.mts'
import { createFakeDb } from '../support/fakeDb.mts'
import { createFakeRedis } from '../support/fakeRedis.mts'

let running: TestApp | undefined

afterEach(async () => {
  vi.useRealTimers()
  await running?.stop()
  running = undefined
})

describe('selectOne', () => {
  it('runs exactly SELECT 1', async () => {
    const fake = createFakeDb()

    await selectOne(fake.db)

    expect(fake.statements).toEqual(['select 1'])
  })
})

describe('checkHealth', () => {
  it('is ok when Redis answers PING and PostgreSQL answers SELECT 1', async () => {
    const redis = createFakeRedis()
    const fake = createFakeDb()

    await expect(checkHealth({ redis, db: fake.db })).resolves.toEqual({ status: 'ok', redis: true, postgres: true })
    expect(redis.calls).toEqual(['ping'])
    expect(fake.statements).toEqual(['select 1'])
  })

  it('is unavailable, naming the store, when Redis fails', async () => {
    await expect(checkHealth({ redis: createFakeRedis({ pingFails: true }), db: createFakeDb().db })).resolves.toEqual({
      status: 'unavailable',
      redis: false,
      postgres: true
    })
  })

  it('is unavailable, naming the store, when PostgreSQL fails', async () => {
    await expect(checkHealth({ redis: createFakeRedis(), db: createFakeDb({ fails: true }).db })).resolves.toEqual({
      status: 'unavailable',
      redis: true,
      postgres: false
    })
  })

  it('is unavailable when both fail', async () => {
    await expect(
      checkHealth({ redis: createFakeRedis({ pingFails: true }), db: createFakeDb({ fails: true }).db })
    ).resolves.toEqual({ status: 'unavailable', redis: false, postgres: false })
  })

  it('counts a probe that throws before it returns a promise as a failure', async () => {
    const redis = {
      ...createFakeRedis(),
      ping: () => {
        throw new Error('sync failure')
      }
    }

    await expect(checkHealth({ redis, db: createFakeDb().db })).resolves.toMatchObject({ redis: false, postgres: true })
  })

  it('counts a probe that never answers as a failure after the timeout, and leaves no timer behind', async () => {
    vi.useFakeTimers()
    const redis = { ...createFakeRedis(), ping: () => new Promise<never>(() => undefined) }
    const pending = checkHealth({ redis, db: createFakeDb().db }, 500)

    await vi.advanceTimersByTimeAsync(499)
    let settled = false
    void pending.then(() => (settled = true))
    await vi.advanceTimersByTimeAsync(0)
    expect(settled).toBe(false)

    await vi.advanceTimersByTimeAsync(1)

    await expect(pending).resolves.toEqual({ status: 'unavailable', redis: false, postgres: true })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('clears the timer of a probe that answered', async () => {
    vi.useFakeTimers()

    await checkHealth({ redis: createFakeRedis(), db: createFakeDb().db })

    expect(vi.getTimerCount()).toBe(0)
  })

  it('gives a probe two seconds by default', () => {
    expect(DEFAULT_PROBE_TIMEOUT_MS).toBe(2000)
  })
})

describe('GET /health', () => {
  it('answers 200 with the report, no store, and needs no token', async () => {
    running = await startTestApp()
    const response = await fetch(`${running.url}${HEALTH_PATH}`)

    expect(HEALTH_PATH).toBe('/health')
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({ status: 'ok', redis: true, postgres: true })
  })

  it('answers 503 when Redis is down', async () => {
    running = await startTestApp({ redis: { pingFails: true } })
    const response = await fetch(`${running.url}/health`)

    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ status: 'unavailable', redis: false, postgres: true })
  })

  it('answers 503 when PostgreSQL is down, and says nothing of the error', async () => {
    running = await startTestApp({ dbFails: true })
    const response = await fetch(`${running.url}/health`)
    const text = await response.text()

    expect(response.status).toBe(503)
    expect(JSON.parse(text)).toEqual({ status: 'unavailable', redis: true, postgres: false })
    expect(text).not.toContain('postgres is down')
  })

  it.each([['POST'], ['PUT'], ['DELETE']])('answers %s with 405 and Allow: GET', async (method) => {
    running = await startTestApp()
    const response = await fetch(`${running.url}/health`, { method })

    expect(response.status).toBe(405)
    expect(response.headers.get('allow')).toBe('GET')
  })

  it('does not answer a longer path', async () => {
    running = await startTestApp()
    const response = await fetch(`${running.url}/health/deep`)

    expect(response.status).toBe(404)
  })
})
