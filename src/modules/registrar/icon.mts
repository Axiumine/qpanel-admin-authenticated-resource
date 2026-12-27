import { AppError } from '../../errors/appError.mts'

/** The most an icon may weigh once decoded, as the `registrar_icon_size_limit` constraint says. */
export const ICON_MAX_BYTES = 131_072

/** What a client sends for an icon: the browser's MIME type of the file and its bytes in base64. */
export interface IconInput {
  readonly mime: string
  readonly base64: string
}

/** What the `icon_mime` and `icon_bytes` columns hold. */
export interface Icon {
  readonly mime: string
  readonly bytes: Buffer
}

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const JPEG = [0xff, 0xd8, 0xff]
const RIFF = [0x52, 0x49, 0x46, 0x46]
const WEBP = [0x57, 0x45, 0x42, 0x50]

/**
 * What may stand before the root element of an SVG file (a byte order mark, white space, the XML declaration and other processing
 * instructions, comments, a DOCTYPE with no internal subset), then the root element. Each of them ends at its first terminator, so
 * the match takes linear time.
 */
const SVG_ROOT = /^(?:\s|<\?(?:[^?]|\?(?!>))*\?>|<!--(?:[^-]|-(?!->))*-->|<!DOCTYPE[^>[]*>)*<svg[\s/>]/

/** True when `bytes` holds `expected` from `offset` on. A buffer that ends first holds nothing there. */
function hasBytesAt(bytes: Buffer, offset: number, expected: readonly number[]): boolean {
  return expected.every((byte, index) => bytes[offset + index] === byte)
}

/**
 * The four formats an icon may have, by MIME type, each with the test of its content (PNG signature, JPEG start of image,
 * WebP's `RIFF` container holding `WEBP`, an `<svg>` root element). ⚠️ An SVG is stored as it was sent and can carry script:
 * it is safe only because a client draws it through an `<img>`, which runs none (ADR-103). A `Map`, because the MIME type comes
 * from the caller.
 */
const FORMATS = new Map<string, (bytes: Buffer) => boolean>([
  ['image/png', (bytes) => hasBytesAt(bytes, 0, PNG)],
  ['image/jpeg', (bytes) => hasBytesAt(bytes, 0, JPEG)],
  ['image/webp', (bytes) => hasBytesAt(bytes, 0, RIFF) && hasBytesAt(bytes, 8, WEBP)],
  ['image/svg+xml', (bytes) => SVG_ROOT.test(bytes.toString('utf8'))]
])

/**
 * The icon a client sent, checked: one of the four MIME types, strict base64 (the canonical encoding and nothing else: no
 * whitespace, no URL-safe alphabet, no missing or surplus padding, no stray bits, which `Buffer.from` would quietly forgive), at
 * most 128 KB once decoded, and **bytes that really are the format the MIME type declares**. Anything else is `BAD_USER_INPUT`.
 * An empty icon fails the content test.
 */
export function decodeIcon(input: IconInput): Icon {
  const hasMagicBytes = FORMATS.get(input.mime)

  if (hasMagicBytes === undefined) throw new AppError('BAD_USER_INPUT')

  const bytes = Buffer.from(input.base64, 'base64')

  if (bytes.toString('base64') !== input.base64 || bytes.length > ICON_MAX_BYTES || !hasMagicBytes(bytes)) {
    throw new AppError('BAD_USER_INPUT')
  }

  return { mime: input.mime, bytes }
}

/** The icon as the data URL an `<img>` renders. */
export function toDataUrl(icon: Icon): string {
  return `data:${icon.mime};base64,${icon.bytes.toString('base64')}`
}
