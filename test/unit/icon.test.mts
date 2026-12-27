import { describe, expect, it } from 'vitest'

import { decodeIcon, ICON_MAX_BYTES, toDataUrl } from '../../src/modules/registrar/icon.mts'

const BAD_USER_INPUT = expect.objectContaining({ code: 'BAD_USER_INPUT' }) as unknown

const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const JPEG_HEAD = [0xff, 0xd8, 0xff]

/** `head`, then filler up to `size` bytes. */
function file(head: readonly number[], size = 32): Buffer {
  return Buffer.concat([Buffer.from(head), Buffer.alloc(size - head.length, 7)])
}

function webp(size = 32): Buffer {
  return Buffer.concat([Buffer.from('RIFF'), Buffer.from([1, 2, 3, 4]), Buffer.from('WEBP'), Buffer.alloc(size - 12, 7)])
}

const formats: [string, Buffer][] = [
  ['image/png', file(PNG_HEAD)],
  ['image/jpeg', file(JPEG_HEAD)],
  ['image/webp', webp()],
  ['image/svg+xml', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')]
]

describe('decodeIcon', () => {
  it.each(formats)('accepts a %s whose bytes are of that format, and keeps them as they are', (mime, bytes) => {
    const icon = decodeIcon({ mime, base64: bytes.toString('base64') })

    expect(icon.mime).toBe(mime)
    expect(icon.bytes.equals(bytes)).toBe(true)
  })

  it.each([
    ['the shortest PNG there can be (its signature)', 'image/png', Buffer.from(PNG_HEAD)],
    ['the shortest JPEG there can be', 'image/jpeg', Buffer.from(JPEG_HEAD)],
    ['the shortest WebP there can be', 'image/webp', webp(12)],
    ['the shortest SVG there can be', 'image/svg+xml', Buffer.from('<svg>')]
  ])('accepts %s', (_label, mime, bytes) => {
    expect(decodeIcon({ mime, base64: bytes.toString('base64') }).bytes.equals(bytes)).toBe(true)
  })

  it.each([
    ['an SVG MIME type without its suffix', 'image/svg'],
    ['GIF', 'image/gif'],
    ['an upper-case MIME type', 'IMAGE/PNG'],
    ['a MIME type with parameters', 'image/png; charset=binary'],
    ['text/html', 'text/html'],
    ['a prototype key', 'constructor'],
    ['nothing', '']
  ])('refuses %s as a MIME type', (_label, mime) => {
    expect(() => decodeIcon({ mime, base64: file(PNG_HEAD).toString('base64') })).toThrow(BAD_USER_INPUT)
  })

  it.each([
    ['whitespace', (b64: string) => `${b64.slice(0, 8)} ${b64.slice(8)}`],
    ['a line break', (b64: string) => `${b64}\n`],
    ['the URL-safe alphabet', (b64: string) => b64.replaceAll('+', '-').replaceAll('/', '_') + '-'],
    ['a missing padding', (b64: string) => b64.replace(/=+$/u, '')],
    ['a surplus padding', (b64: string) => `${b64}=`],
    ['a character outside the alphabet', (b64: string) => `${b64.slice(0, 4)}!${b64.slice(5)}`],
    [
      'non-canonical trailing bits',
      (b64: string) => `${b64.slice(0, -3)}${b64.slice(-3, -2) === 'B' ? 'C' : 'B'}=`.padEnd(b64.length, '=')
    ]
  ])('refuses %s: base64 is read strictly', (_label, damage) => {
    const bytes = file(PNG_HEAD, 31)
    const good = bytes.toString('base64')

    expect(decodeIcon({ mime: 'image/png', base64: good }).bytes.equals(bytes)).toBe(true)
    expect(() => decodeIcon({ mime: 'image/png', base64: damage(good) })).toThrow(BAD_USER_INPUT)
  })

  it('refuses an empty icon', () => {
    for (const [mime] of formats) expect(() => decodeIcon({ mime, base64: '' })).toThrow(BAD_USER_INPUT)
  })

  it('takes exactly 128 KB once decoded, and refuses one byte more', () => {
    expect(ICON_MAX_BYTES).toBe(131_072)
    expect(decodeIcon({ mime: 'image/png', base64: file(PNG_HEAD, ICON_MAX_BYTES).toString('base64') }).bytes).toHaveLength(
      ICON_MAX_BYTES
    )
    expect(() => decodeIcon({ mime: 'image/png', base64: file(PNG_HEAD, ICON_MAX_BYTES + 1).toString('base64') })).toThrow(
      BAD_USER_INPUT
    )
  })

  it.each([
    ['PNG bytes declared as JPEG', 'image/jpeg', file(PNG_HEAD)],
    ['JPEG bytes declared as PNG', 'image/png', file(JPEG_HEAD)],
    ['WebP bytes declared as PNG', 'image/png', webp()],
    ['PNG bytes declared as WebP', 'image/webp', file(PNG_HEAD)],
    ['a GIF declared as PNG', 'image/png', Buffer.from('GIF89a'.padEnd(32, 'x'))],
    ['an SVG declared as PNG', 'image/png', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')],
    ['a script declared as JPEG', 'image/jpeg', Buffer.from('<script>alert(1)</script>')],
    ['a PNG signature cut short', 'image/png', file(PNG_HEAD.slice(0, 7), 32)],
    ['a PNG signature with its last byte wrong', 'image/png', file([...PNG_HEAD.slice(0, 7), 0x0b])],
    ['a PNG signature with its first byte wrong', 'image/png', file([0x88, ...PNG_HEAD.slice(1)])],
    ['a JPEG start cut short', 'image/jpeg', file([0xff, 0xd8], 32)],
    ['a JPEG start with its last byte wrong', 'image/jpeg', file([0xff, 0xd8, 0xfe])],
    [
      'a RIFF container that is not WebP',
      'image/webp',
      Buffer.concat([Buffer.from('RIFF'), Buffer.from([1, 2, 3, 4]), Buffer.from('WAVE'), Buffer.alloc(8)])
    ],
    [
      'WEBP without RIFF in front',
      'image/webp',
      Buffer.concat([Buffer.from('RIFX'), Buffer.from([1, 2, 3, 4]), Buffer.from('WEBP'), Buffer.alloc(8)])
    ],
    [
      'WEBP in the wrong place',
      'image/webp',
      Buffer.concat([Buffer.from('RIFF'), Buffer.from('WEBP'), Buffer.from([1, 2, 3, 4]), Buffer.alloc(8)])
    ],
    ['a WebP cut before its end marker', 'image/webp', webp(12).subarray(0, 11)],
    ['a RIFF with nothing after it', 'image/webp', Buffer.from('RIFF')]
  ])('refuses %s: the bytes must be the format the MIME type declares', (_label, mime, bytes) => {
    expect(() => decodeIcon({ mime, base64: bytes.toString('base64') })).toThrow(BAD_USER_INPUT)
  })

  it('refuses a bad base64 whose bytes would have been fine, a good base64 of the wrong format, and an oversize one of the right format, each on its own', () => {
    const fine = file(PNG_HEAD)

    expect(() => decodeIcon({ mime: 'image/png', base64: `${fine.toString('base64')}\n` })).toThrow(BAD_USER_INPUT)
    expect(() => decodeIcon({ mime: 'image/png', base64: file(JPEG_HEAD).toString('base64') })).toThrow(BAD_USER_INPUT)
    expect(() => decodeIcon({ mime: 'image/png', base64: file(PNG_HEAD, ICON_MAX_BYTES + 1).toString('base64') })).toThrow(
      BAD_USER_INPUT
    )
  })
})

describe('decodeIcon: an SVG', () => {
  const decode = (text: string) => decodeIcon({ mime: 'image/svg+xml', base64: Buffer.from(text).toString('base64') })

  const DOCTYPE = '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">'

  it.each([
    ['attributes on its root', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"></svg>'],
    ['a line break after the name of its root', '<svg\nviewBox="0 0 1 1"/>'],
    ['a byte order mark', '\uFEFF<svg/>'],
    ['white space in front', ' \r\n\t<svg/>'],
    ['an XML declaration', '<?xml version="1.0" encoding="UTF-8"?>\n<svg/>'],
    ['a question mark inside a processing instruction', '<?x a?b?><svg/>'],
    ['comments, one with hyphens inside', '<!-- made-by - hand -->\n<!----><svg/>'],
    ['a DOCTYPE', `${DOCTYPE}\n<svg/>`],
    ['all of them together', `<?xml version="1.0"?>\n<!-- logo -->\n${DOCTYPE}\n<svg/>`]
  ])('accepts %s', (_label, text) => {
    expect(decode(text).mime).toBe('image/svg+xml')
  })

  it.each([
    ['text in front of the root', 'x<svg/>'],
    ['an HTML document holding an SVG', '<html><svg/></html>'],
    ['another root whose name starts with svg', '<svgx/>'],
    ['an upper-case root', '<SVG/>'],
    ['a root cut short', '<svg'],
    ['text after a processing instruction', '<?a?>x?><svg/>'],
    ['text after a comment', '<!-- a -->x--><svg/>'],
    ['a comment that is never closed', '<!-- <svg/>'],
    ['a DOCTYPE with an internal subset', '<!DOCTYPE svg [<!ENTITY a "b">]><svg/>'],
    ['a DOCTYPE that opens an internal subset', '<!DOCTYPE svg [><svg/>'],
    ['text after a DOCTYPE', '<!DOCTYPE svg>x><svg/>'],
    ['an SVG only inside a comment', '<!-- <svg/> -->']
  ])('refuses %s', (_label, text) => {
    expect(() => decode(text)).toThrow(BAD_USER_INPUT)
  })
})

describe('toDataUrl', () => {
  it('writes the data URL an <img> renders', () => {
    expect(toDataUrl({ mime: 'image/png', bytes: Buffer.from([1, 2, 3]) })).toBe('data:image/png;base64,AQID')
    expect(toDataUrl({ mime: 'image/webp', bytes: Buffer.from('hello') })).toBe('data:image/webp;base64,aGVsbG8=')
  })
})
