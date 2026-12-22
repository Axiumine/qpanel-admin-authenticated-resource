import { createSocket } from 'node:dgram'
import { EventEmitter } from 'node:events'
import { connect } from 'node:net'

import { afterEach, describe, expect, it } from 'vitest'

import {
  KNOCK_CONNECT_TIMEOUT_MS,
  KNOCK_LOOKUP_TIMEOUT_MS,
  KNOCK_SEND_LIMIT_MS,
  knockDurationMs,
  type KnockWires,
  NODE_WIRES,
  resolveKnockHost,
  sendKnock
} from '../../src/modules/ssh/knockSender.mts'
import { closedPort, type KnockListener, openKnockListener } from '../support/knock.mts'

const LOCAL = { address: '127.0.0.1', family: 4 }

let listener: KnockListener | undefined

afterEach(async () => {
  await listener?.close()
  listener = undefined
})

/** What a fake socket is told to do once the knock has been asked of it. */
type Outcome = 'connect' | 'silence' | { readonly error: string }

/** Wires that reach nothing: every call is written down, and each socket ends as `tcp` or `udp` says. */
function fakeWires(outcomes: { tcp?: Outcome; udp?: 'sent' | 'refused' | 'unbound' } = {}) {
  const calls: string[] = []
  const wires: KnockWires = {
    connect({ host, port }) {
      const events = new EventEmitter()
      const outcome = outcomes.tcp ?? 'connect'

      calls.push(`connect ${host} ${String(port)}`)

      return {
        setTimeout(milliseconds: number, timedOut: () => void) {
          calls.push(`timeout ${String(milliseconds)}`)
          if (outcome === 'silence') setImmediate(timedOut)

          return this as never
        },
        once(event: string, handler: (argument?: unknown) => void) {
          events.once(event, handler)
          if (event === 'connect' && outcome === 'connect') setImmediate(() => events.emit('connect'))
          if (event === 'error' && typeof outcome === 'object')
            setImmediate(() => events.emit('error', Object.assign(new Error('made up'), { code: outcome.error })))

          return this as never
        },
        destroy() {
          calls.push('destroy')

          return this as never
        }
      }
    },
    datagram(type) {
      const events = new EventEmitter()
      const outcome = outcomes.udp ?? 'sent'

      calls.push(`datagram ${type}`)

      // `send` of a real socket has more overloads than the sender calls.
      const socket = {
        once(event: string, handler: () => void) {
          events.once(event, handler)

          return this as never
        },
        send(message: Buffer, port: number, address: string, done: (error: Error | null) => void) {
          calls.push(`send ${String(message.length)} ${address} ${String(port)}`)
          // A failed bind is the socket's error and never the callback's.
          setImmediate(() => (outcome === 'unbound' ? events.emit('error') : done(outcome === 'sent' ? null : new Error('no'))))
        },
        close() {
          calls.push('close')

          return this as never
        }
      }

      return socket as unknown as ReturnType<KnockWires['datagram']>
    },
    wait(milliseconds) {
      calls.push(`wait ${String(milliseconds)}`)

      return Promise.resolve()
    }
  }

  return { wires, calls }
}

describe('knockDurationMs', () => {
  it('counts a whole connect timeout for each TCP knock and the pause between two knocks', () => {
    expect(knockDurationMs([{ port: 1, protocol: 'tcp' }], 100)).toBe(500)
    expect(
      knockDurationMs(
        [
          { port: 1, protocol: 'tcp' },
          { port: 2, protocol: 'udp' },
          { port: 3, protocol: 'tcp' }
        ],
        100
      )
    ).toBe(1200)
    expect(knockDurationMs([{ port: 1, protocol: 'udp' }], 100)).toBe(0)
  })

  it('keeps a call within 30 s, and one TCP knock under the second after which a SYN is sent again', () => {
    expect([KNOCK_CONNECT_TIMEOUT_MS, KNOCK_LOOKUP_TIMEOUT_MS, KNOCK_SEND_LIMIT_MS]).toEqual([500, 5000, 25_000])
  })
})

describe('resolveKnockHost', () => {
  it('answers the address of an address', async () => {
    await expect(resolveKnockHost('127.0.0.1')).resolves.toEqual(LOCAL)
  })

  it('answers nothing for a name that has no address: a label too long to be asked of any server', async () => {
    await expect(resolveKnockHost('x'.repeat(70))).resolves.toBeUndefined()
  })

  it('answers nothing for a lookup that does not end in time', async () => {
    await expect(resolveKnockHost('made-up', 10, () => new Promise(() => undefined))).resolves.toBeUndefined()
  })

  it('leaves no timer holding the process once the address is known', async () => {
    // A timer that was told not to hold the process is not among the active resources.
    const timers = (): number => process.getActiveResourcesInfo().filter((name) => name === 'Timeout').length
    const before = timers()

    await resolveKnockHost('made-up', 60_000, () => Promise.resolve(LOCAL))

    expect(timers()).toBe(before)
  })
})

describe('sendKnock against a listener on 127.0.0.1', () => {
  it('knocks every port in order: a connection for TCP, one empty datagram for UDP', async () => {
    listener = await openKnockListener()

    const ports = [
      { port: listener.tcp, protocol: 'tcp' },
      { port: listener.udp, protocol: 'udp' },
      { port: listener.tcp, protocol: 'tcp' }
    ] as const

    await expect(sendKnock(LOCAL, ports, 50)).resolves.toBe(true)
    await expect(listener.got(3)).resolves.toEqual(['tcp', 'udp 0', 'tcp'])
  })

  it('counts a refused connection as a knock that left', async () => {
    await expect(sendKnock(LOCAL, [{ port: await closedPort(), protocol: 'tcp' }], 0)).resolves.toBe(true)
  })

  it('uses the sockets and the clock of Node', () => {
    expect(NODE_WIRES.connect).toBe(connect)
    expect(NODE_WIRES.datagram).toBe(createSocket)
  })
})

describe('sendKnock', () => {
  const TCP = { port: 7000, protocol: 'tcp' } as const
  const UDP = { port: 8000, protocol: 'udp' } as const

  it('waits the delay between two knocks, never before the first', async () => {
    const { wires, calls } = fakeWires()

    await expect(sendKnock(LOCAL, [TCP, UDP, TCP], 250, wires)).resolves.toBe(true)
    expect(calls).toEqual([
      'connect 127.0.0.1 7000',
      'timeout 500',
      'destroy',
      'wait 250',
      'datagram udp4',
      'send 0 127.0.0.1 8000',
      'close',
      'wait 250',
      'connect 127.0.0.1 7000',
      'timeout 500',
      'destroy'
    ])
  })

  it('uses a UDP socket of the family of the address', async () => {
    const { wires, calls } = fakeWires()

    await sendKnock({ address: '::1', family: 6 }, [UDP], 0, wires)

    expect(calls[0]).toBe('datagram udp6')
  })

  it.each(['ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH'])('counts a connection answered with %s as sent', async (code) => {
    const { wires } = fakeWires({ tcp: { error: code } })

    await expect(sendKnock(LOCAL, [TCP], 0, wires)).resolves.toBe(true)
  })

  it('drops a connection nothing answers, and counts it as sent', async () => {
    const { wires, calls } = fakeWires({ tcp: 'silence' })

    await expect(sendKnock(LOCAL, [TCP], 0, wires)).resolves.toBe(true)
    expect(calls).toContain('destroy')
  })

  it.each([
    ['there is no route to the address', { tcp: { error: 'ENETUNREACH' } }, [TCP, UDP]],
    ['the datagram cannot be sent', { udp: 'refused' }, [UDP, TCP]],
    ['the datagram socket cannot be bound', { udp: 'unbound' }, [UDP, TCP]]
  ] as const)('answers false, and knocks no further, when %s', async (_why, outcomes, ports) => {
    const { wires, calls } = fakeWires(outcomes)

    await expect(sendKnock(LOCAL, ports, 0, wires)).resolves.toBe(false)
    expect(calls.filter((call) => call.startsWith('wait'))).toEqual([])
  })
})
