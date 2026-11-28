/**
 * The ISO 7064 mod-97 arithmetic, written out again for the tests so that they do not lean on the code they test (the published
 * IBANs in the test files are what pin the algorithm itself). `mod97` of the digits of a string where every letter reads as 10 to 35.
 */
export function mod97(text: string): number {
  return Number(BigInt([...text.toUpperCase()].map((character) => parseInt(character, 36)).join('')) % 97n)
}

/** The IBAN with the check digits the standard computes for `country` and `body`: `country`, two digits, `body`. */
export function withCheckDigits(country: string, body: string): string {
  const check = String(98 - mod97(`${body}${country}00`)).padStart(2, '0')

  return `${country}${check}${body}`
}

/** A body of `length` characters that uses every character class the shape allows (A, Z, a, z, 0, 9 and the digits between). */
export function bodyOf(length: number): string {
  return 'AZaz09AZaz09ZZaa99'.repeat(3).slice(0, length)
}
