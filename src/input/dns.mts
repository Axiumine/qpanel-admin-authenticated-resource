import { isIP, isIPv4, isIPv6 } from 'node:net'
import { domainToASCII, domainToUnicode } from 'node:url'

/** The longest name, a domain's or a subdomain's whole FQDN, in the A-label form without the final dot (RFC 1035). */
export const FQDN_MAX = 253

/**
 * What a person may type: letters, digits and combining marks of any script, the dot and the hyphen. Anything else is refused
 * before the conversion, because `domainToASCII` (the WHATWG URL host parser) would otherwise quietly rewrite it: `%41` becomes
 * `A`, a soft hyphen disappears, `/` and `?` cut the name short.
 */
const TYPED = /^[\p{L}\p{N}\p{M}.-]+$/u

/** A label of the A-label form: 1 to 63 octets of lower-case letters, digits and hyphens, never a hyphen at either end. */
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u

const ALL_DIGITS = /^\d+$/u

const NON_ASCII = /[^\u0000-\u007f]/u

/**
 * The characters the conversion writes with a character that cannot be typed back, so that what is stored is not what was typed: the
 * vulgar fractions (`½` is stored as `1⁄2`, with U+2044, the fraction slash) and the Catalan `Ŀ` and `ŀ`, U+013F and U+0140 (`paraŀlel`
 * is stored as `paral·lel`, with a middle dot). They are refused where the name is typed.
 */
const NOT_TYPEABLE_BACK = /[\u00BC-\u00BE\u013F\u0140\u2150-\u215F\u2189]/u

/** `true` for text that is only what a person may type, and none of what the conversion would rewrite into something else. */
function isTyped(raw: string): boolean {
  return TYPED.test(raw) && !NOT_TYPEABLE_BACK.test(raw)
}

/**
 * A label that may be stored. A label that starts with `xn--` must also be punycode that decodes to something else (what
 * `domainToUnicode` does with a label it cannot decode is to answer it unchanged).
 */
function isLabel(label: string): boolean {
  return LABEL.test(label) && (!label.startsWith('xn--') || domainToUnicode(label) !== label)
}

/**
 * The A-label form of a domain name a person typed (a U-label such as `müller.de` or an A-label), or `null` when it is not a name
 * qPanel stores: at least two labels, each one a valid label, no longer than 253 octets, the last label not all digits (which
 * also keeps an IP address, `127.1` included, out). One final dot is accepted and dropped. The caller trims the text and caps its
 * length first.
 */
export function normalizeDomainName(raw: string): string | null {
  if (!isTyped(raw)) return null

  const ascii = domainToASCII(raw)
  const name = ascii.endsWith('.') ? ascii.slice(0, -1) : ascii
  const labels = name.split('.')

  return name.length <= FQDN_MAX &&
    labels.length >= 2 &&
    labels.every(isLabel) &&
    !ALL_DIGITS.test(name.slice(name.lastIndexOf('.') + 1))
    ? name
    : null
}

/** The label of the domain itself (the apex of its zone), whose FQDN is the domain's name. */
export const APEX_LABEL = '@'

/**
 * The label of a subdomain (`staging`, `api.staging`, or an IDN such as `müller`) in the A-label form, or `null` when it is not
 * one: every label valid, lower case, and the FQDN it makes with `domainName` (an A-label already) at most 253 octets. The
 * conversion runs on the whole FQDN, as the brief says, and takes the label back: a lone numeric label such as `1` would be
 * read as an IP address, which a name that ends in a domain never is. `@` alone is the domain itself.
 */
export function normalizeSubdomainLabel(raw: string, domainName: string): string | null {
  if (raw === APEX_LABEL) return raw

  if (!isTyped(raw)) return null

  const fqdn = domainToASCII(`${raw}.${domainName}`)
  const label = fqdn.slice(0, -(domainName.length + 1))

  return fqdn.length <= FQDN_MAX && label.split('.').every(isLabel) ? label : null
}

/**
 * The host of a server as it is stored: lower case, and either an IP literal (IPv4, or IPv6 without brackets or a zone id) or a
 * host name of one or more labels, each a valid A-label (1 to 63 letters, digits and hyphens, no hyphen at either end), at most
 * 253 characters, the last label not all digits. Unlike a domain name a single label (`db1`, `localhost`) is a host. One final
 * dot is accepted and dropped. No scheme, port, path, user or space: anything else is `null`. The caller trims the text and caps
 * its length first.
 */
export function normalizeHost(raw: string): string | null {
  // Before the case is folded: U+212A, the Kelvin sign, lower-cases to a plain `k`, and a host is stored as it was typed.
  if (NON_ASCII.test(raw)) return null

  const host = raw.toLowerCase()

  if (isIP(host) !== 0) return host.includes('%') ? null : host

  const name = host.endsWith('.') ? host.slice(0, -1) : host

  return name.length <= FQDN_MAX &&
    name.split('.').every((label) => LABEL.test(label)) &&
    !ALL_DIGITS.test(name.slice(name.lastIndexOf('.') + 1))
    ? name
    : null
}

/** The FQDN of a subdomain: its label and its domain's name, both in the A-label form; the domain's name alone for `@`. */
export function toFqdn(label: string, domainName: string): string {
  return label === APEX_LABEL ? domainName : `${label}.${domainName}`
}

/**
 * The address a service listens on, as it is stored: `localhost`, an IPv4 address, or an IPv6 address in its canonical form
 * (lower case, zeros compressed, as the URL parser writes it), without brackets, a zone id or a netmask. `null` for anything
 * else. The caller trims the text and caps its length first.
 */
export function normalizeAddress(raw: string): string | null {
  const address = raw.toLowerCase()

  if (address === 'localhost' || isIPv4(address)) return address

  if (!isIPv6(address) || address.includes('%')) return null

  return new URL(`http://[${address}]`).hostname.slice(1, -1)
}

/** What a person reads: the U-label form of a name stored as A-labels. */
export function toUnicodeName(name: string): string {
  return domainToUnicode(name)
}

/**
 * The text of a domain search as it is matched against the A-labels the table stores. A text with a non-ASCII character is
 * converted with `domainToASCII` when that works (`müller` finds `xn--mller-kva.de`); otherwise, and for plain ASCII, it is
 * what was typed. Only what could be part of a name is converted: the host parser would cut `müller/x` at the slash.
 */
export function toAsciiSearch(raw: string): string {
  if (!NON_ASCII.test(raw)) return raw

  const term = raw.trim()
  const ascii = TYPED.test(term) ? domainToASCII(term) : ''

  return ascii === '' ? raw : ascii
}
