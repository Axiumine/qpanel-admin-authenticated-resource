const SHAPE = /^[A-Za-z]{2}[0-9]{2}[A-Za-z0-9]{11,30}$/u

/**
 * An IBAN in its electronic form (spaces removed, upper case), or `null` when `raw` is not one: the shape of ISO 13616 (two
 * letters, two check digits, 11 to 30 more characters) and the mod-97 check of ISO 7064. The length of each country's own IBAN is
 * not checked: the mod-97 check is what catches a typing mistake, and a foreign client may bank anywhere.
 */
export function normalizeIban(raw: string): string | null {
  const compact = raw.replace(/\s/gu, '')

  if (!SHAPE.test(compact)) return null

  const iban = compact.toUpperCase()
  // Move the first four characters to the end and read every letter as its number (A is 10, Z is 35): the result must be 1 mod 97.
  const digits = [...iban.slice(4), ...iban.slice(0, 4)].map((character) => parseInt(character, 36)).join('')

  return BigInt(digits) % 97n === 1n ? iban : null
}
