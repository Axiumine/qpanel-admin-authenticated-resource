import { createSocket, type Socket as DatagramSocket, type SocketType } from 'node:dgram'
import type { LookupAddress } from 'node:dns'
import { lookup } from 'node:dns/promises'
import { connect, type Socket } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'

import type { KnockPort } from '@axiumine/qpanel-common/catalogues/ssh'

/**
 * The network side of `knockServer`: it sends a knock sequence to one address. Nothing here reads a row or a request, and
 * nothing here throws or says why: an error of `dns` or `net` names the host or the address, so none of them leaves.
 */

/** How long a TCP knock waits for an answer before its attempt is dropped. Under the 1 s after which Linux sends a SYN again. */
export const KNOCK_CONNECT_TIMEOUT_MS = 500

/** The longest a host name is given to resolve. */
export const KNOCK_LOOKUP_TIMEOUT_MS = 5000

/**
 * The longest a sequence may take to send with every TCP knock left unanswered. With the lookup, a call ends within 30 s,
 * under the 60 s nginx waits for this service.
 */
export const KNOCK_SEND_LIMIT_MS = 25_000

/** What a connection attempt that left this machine can be answered with, besides a connection and silence. */
const ANSWERED: ReadonlySet<string | undefined> = new Set(['ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH'])

/** The sockets and the clock a sequence is sent with: Node's, unless a test names others. */
export interface KnockWires {
  readonly connect: (options: { host: string; port: number }) => Pick<Socket, 'setTimeout' | 'once' | 'destroy'>
  readonly datagram: (type: SocketType) => Pick<DatagramSocket, 'once' | 'send' | 'close'>
  readonly wait: (milliseconds: number) => Promise<unknown>
}

export const NODE_WIRES: KnockWires = { connect, datagram: createSocket, wait: sleep }

/** How long sending these ports can take at most, in milliseconds. */
export function knockDurationMs(ports: readonly KnockPort[], delayMs: number): number {
  const attempts = ports.filter(({ protocol }) => protocol === 'tcp').length

  return attempts * KNOCK_CONNECT_TIMEOUT_MS + (ports.length - 1) * delayMs
}

/** The address of `host`, or `undefined` when it has none or does not answer in time. */
export async function resolveKnockHost(
  host: string,
  timeoutMs: number = KNOCK_LOOKUP_TIMEOUT_MS,
  find: (name: string) => Promise<LookupAddress> = lookup
): Promise<LookupAddress | undefined> {
  const late = sleep(timeoutMs, undefined, { ref: false })

  return await Promise.race([find(host).catch(() => undefined), late])
}

/** A connection attempt, dropped as soon as it is answered or after `KNOCK_CONNECT_TIMEOUT_MS`. `true` when it left. */
function knockTcp(address: string, port: number, wires: KnockWires): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = wires.connect({ host: address, port })
    const end = (sent: boolean): void => {
      socket.destroy()
      resolve(sent)
    }

    socket.setTimeout(KNOCK_CONNECT_TIMEOUT_MS, () => end(true))
    socket.once('connect', () => end(true))
    socket.once('error', (error: NodeJS.ErrnoException) => end(ANSWERED.has(error.code)))
  })
}

/**
 * One empty datagram. `true` when the machine took it. A failure to bind is the socket's `error`, and then the send callback
 * is never called; a failure to send is the callback's: one of the two ends it.
 */
function knockUdp({ address, family }: LookupAddress, port: number, wires: KnockWires): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = wires.datagram(family === 6 ? 'udp6' : 'udp4')
    const end = (sent: boolean): void => {
      socket.close()
      resolve(sent)
    }

    socket.once('error', () => end(false))
    socket.send(Buffer.alloc(0), port, address, (error) => end(!error))
  })
}

/**
 * Sends the ports in order, one at a time, with `delayMs` between two. `true` when every knock left this machine; the first
 * that could not ends the sequence. A port that opened or not is not something a knock can tell.
 */
export async function sendKnock(
  address: LookupAddress,
  ports: readonly KnockPort[],
  delayMs: number,
  wires: KnockWires = NODE_WIRES
): Promise<boolean> {
  for (const [index, { port, protocol }] of ports.entries()) {
    if (index > 0) await wires.wait(delayMs)

    const sent = protocol === 'tcp' ? await knockTcp(address.address, port, wires) : await knockUdp(address, port, wires)

    if (!sent) return false
  }

  return true
}
