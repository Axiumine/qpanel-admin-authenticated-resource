import type { SubdomainTable } from '@thedoctorweb_agency/qpanel-common/db/schema'
import type { Selectable } from 'kysely'

import { toFqdn, toUnicodeName } from '../../input/dns.mts'
import type { ServiceView } from '../service/model.mts'

/**
 * The subdomain as GraphQL answers it. `services` is there when the subdomain was read as part of a domain's tree (one statement
 * for all of them) and absent otherwise, when `Subdomain.services` reads its own.
 */
export interface SubdomainView {
  readonly id: string
  readonly idDomain: string
  /** One or more labels joined by dots, in the A-label form, lower case. */
  readonly label: string
  /** `label` and the domain's name, A-labels. */
  readonly fqdn: string
  readonly unicodeFqdn: string
  readonly environment: Selectable<SubdomainTable>['environment']
  readonly notes: string | null
  readonly createdAt: string
  readonly updatedAt: string
  readonly services?: readonly ServiceView[]
}

/** `domainName` is the A-label name of the row's domain. */
export function toSubdomain(row: Selectable<SubdomainTable>, domainName: string): SubdomainView {
  const fqdn = toFqdn(row.label, domainName)

  return {
    id: row.id,
    idDomain: row.idDomain,
    label: row.label,
    fqdn,
    unicodeFqdn: toUnicodeName(fqdn),
    environment: row.environment,
    notes: row.notes,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  }
}
