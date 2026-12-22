import { createSocket } from 'node:dgram'
import type { AddressInfo } from 'node:net'
import { createServer } from 'node:net'

/** A machine that records the knocks it gets: a TCP port and a UDP port on 127.0.0.1, and nowhere else. */
export interface KnockListener {
  readonly tcp: number
  readonly udp: number
  /** What arrived, in order: `tcp` for a connection, `udp <bytes>` for a datagram. */
  readonly knocks: string[]
  /** Waits until `count` knocks have arrived. */
  got(count: number): Promise<readonly string[]>
  close(): Promise<void>
}

export async function openKnockListener(): Promise<KnockListener> {
  const knocks: string[] = []
  const waiting: (() => void)[] = []
  const record = (knock: string): void => {
    knocks.push(knock)
    for (const wake of waiting.splice(0)) wake()
  }
  const server = createServer((socket) => {
    record('tcp')
    socket.on('error', () => undefined)
    socket.destroy()
  })
  const datagrams = createSocket('udp4')

  datagrams.on('message', (message) => record(`udp ${String(message.length)}`))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  await new Promise<void>((resolve) => datagrams.bind(0, '127.0.0.1', resolve))

  return {
    tcp: (server.address() as AddressInfo).port,
    udp: datagrams.address().port,
    knocks,
    async got(count) {
      while (knocks.length < count) await new Promise<void>((resolve) => waiting.push(resolve))

      return knocks
    },
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await new Promise<void>((resolve) => datagrams.close(() => resolve()))
    }
  }
}

/** A TCP port on 127.0.0.1 nothing listens on: one the machine just gave out and took back. */
export async function closedPort(): Promise<number> {
  const server = createServer()

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))

  const { port } = server.address() as AddressInfo

  await new Promise<void>((resolve) => server.close(() => resolve()))

  return port
}
