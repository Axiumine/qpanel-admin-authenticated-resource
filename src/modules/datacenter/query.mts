import type { Database } from '@axiumine/qpanel-common/db/schema'
import type { ExpressionBuilder } from 'kysely'

/** The name of the provider a datacenter row names, as a subquery of whatever reads or writes that row. */
function nameOfProvider(eb: ExpressionBuilder<Database, 'datacenter'>) {
  return eb
    .selectFrom('datacenterProvider')
    .select('datacenterProvider.name')
    .whereRef('datacenterProvider.id', '=', 'datacenter.idDatacenterProvider')
}

/** `providerName`, the column a `select` or a `returning` of datacenters adds to the row. */
export function providerName(eb: ExpressionBuilder<Database, 'datacenter'>) {
  return nameOfProvider(eb).as('providerName')
}

/** `providerColor`, the colour of the provider a datacenter names, for the map. */
export function providerColor(eb: ExpressionBuilder<Database, 'datacenter'>) {
  return eb
    .selectFrom('datacenterProvider')
    .select('datacenterProvider.color')
    .whereRef('datacenterProvider.id', '=', 'datacenter.idDatacenterProvider')
    .as('providerColor')
}

/** What the list orders by for the provider: its name in lower case, no value for a datacenter with none. */
export function providerSort(eb: ExpressionBuilder<Database, 'datacenter'>) {
  return eb.fn('lower', [nameOfProvider(eb)])
}

/** Whether the provider a datacenter names matches the search. */
export function providerMatches(eb: ExpressionBuilder<Database, 'datacenter'>, pattern: string) {
  return eb.exists(nameOfProvider(eb).where('datacenterProvider.name', 'ilike', pattern))
}
