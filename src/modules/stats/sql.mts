import type { Database } from '@axiumine/qpanel-common/db/schema'
import { type Kysely, type RawBuilder, sql } from 'kysely'

/**
 * The SQL of the statistics. Every figure is an aggregate PostgreSQL computes (`count(*) FILTER`, `GROUP BY`, `sum`), never rows
 * pulled into Node and counted there, and every value that is not a constant reaches the statement as a parameter.
 *
 * ⚠️ These statements are raw, so `WithSchemaPlugin` does not reach them: every table is written `qpanel.<table>`. `CamelCasePlugin`
 * still renames the columns of the answer (`yearly_cents` is `yearlyCents`). A `count` and a `sum` of cents come back as text
 * (`bigint` and `numeric` do not fit a JavaScript number in general), and the readers turn them into numbers: a count is far below
 * 2^53, and so is any sum of cents an agency can bill.
 */

/**
 * The rows a priced thing contributes, one per public domain and one per service of one that has a price (a LAN website bills
 * nothing, its services neither) (a service's price, frequency and terms
 * are written together or not at all, so a service with a price has a frequency): the client it bills (a service's through its
 * subdomain and domain), the price in cents and how often it is invoiced. A `WITH` item: the statement that uses it starts `with`.
 */
export const BILLING = sql`billing as (
  select d.id_client, d.price_cents, d.invoice_frequency
  from qpanel.domain d
  where d.kind = 'public'
  union all
  select d.id_client, s.price_cents, s.invoice_frequency
  from qpanel.service s
  join qpanel.subdomain sd on sd.id = s.id_subdomain
  join qpanel.domain d on d.id = sd.id_domain
  where s.price_cents is not null and d.kind = 'public'
)`

/**
 * What the priced rows `b` bring in a year: the price times the invoices a year (MONTHLY 12, QUARTERLY 4, SEMIANNUAL 2, ANNUAL 1).
 * ONE_OFF is invoiced once and is not a yearly figure: it counts 0 here and is `ONE_OFF_CENTS`. The price is widened first, so a
 * price times 12 cannot overflow a 32-bit integer. `0` when there is no row (a `LEFT JOIN` with nothing on the right).
 */
export const YEARLY_CENTS = sql`coalesce(sum(b.price_cents::bigint * case b.invoice_frequency
    when 'monthly' then 12
    when 'quarterly' then 4
    when 'semiannual' then 2
    when 'annual' then 1
    else 0
  end), 0)`

/** What the one-off rows `b` bring in all, in cents: 0 when there is none. */
export const ONE_OFF_CENTS = sql`coalesce(sum(b.price_cents::bigint) filter (where b.invoice_frequency = 'one_off'), 0)`

/** The money of an aggregate: cents, as the text `sum` answers. */
export interface MoneyRow {
  readonly yearlyCents: string
  readonly oneOffCents: string
}

/** What a statement with no `GROUP BY` always answers: a row, even over an empty table. */
export async function readOne<Row>(db: Kysely<Database>, query: RawBuilder<Row>): Promise<Row> {
  const { rows } = await query.execute(db)
  const [row] = rows

  if (row === undefined) throw new Error('A statistics statement answered no row.')

  return row
}

/** Every row of a statement. */
export async function readAll<Row>(db: Kysely<Database>, query: RawBuilder<Row>): Promise<readonly Row[]> {
  return (await query.execute(db)).rows
}
