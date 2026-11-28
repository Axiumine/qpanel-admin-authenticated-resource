import type { Database } from '@thedoctorweb_agency/qpanel-common/db/schema'
import type { Kysely } from 'kysely'

import { utcDate, utcDateAfter, utcYearBefore } from '../../input/date.mts'
import {
  appDatabaseCounts,
  type AppDatabaseCountView,
  engineCounts,
  type EngineCountView,
  staleCredentialCounts,
  type StaleCredentialsView
} from './grid.mts'
import { readAll, readOne } from './sql.mts'
import {
  appDatabaseGrid,
  engineInstances,
  expiryCounts,
  globalCounts,
  registrarRevenue,
  revenueTotal,
  staleSecrets,
  topClientRevenue
} from './statements.mts'

export interface GlobalStatsView {
  readonly clients: { readonly active: number; readonly archived: number }
  readonly domains: number
  readonly subdomains: number
  readonly services: number
  readonly datacenters: number
  readonly instances: EngineCountView[]
  readonly appDatabases: AppDatabaseCountView[]
  readonly expiry: {
    readonly expired: number
    readonly within30Days: number
    readonly within60Days: number
    readonly within90Days: number
  }
  readonly revenue: {
    readonly yearlyCents: number
    readonly oneOffCents: number
    readonly byRegistrar: {
      readonly id: string
      readonly name: string
      readonly domains: number
      readonly yearlyCents: number
      readonly oneOffCents: number
    }[]
    readonly topClients: {
      readonly id: string
      readonly legalName: string
      readonly yearlyCents: number
      readonly oneOffCents: number
    }[]
  }
  readonly staleCredentials: StaleCredentialsView
}

/**
 * Every figure of the dashboard, one statement per group, all sent at once. `now` is the injected clock: "today" is its UTC date, and
 * the expiry windows count from it, never from the database's clock. A secret is old when its value last changed before the same
 * instant a year earlier.
 */
export async function readGlobalStats(db: Kysely<Database>, now: number): Promise<GlobalStatsView> {
  const today = utcDate(now)
  const in30 = utcDateAfter(now, 30)
  const in60 = utcDateAfter(now, 60)
  const in90 = utcDateAfter(now, 90)

  const [counts, instances, appDatabases, expiry, revenue, registrars, topClients, secrets] = await Promise.all([
    readOne(db, globalCounts()),
    readAll(db, engineInstances()),
    readAll(db, appDatabaseGrid()),
    readOne(db, expiryCounts(today, in30, in60, in90)),
    readOne(db, revenueTotal()),
    readAll(db, registrarRevenue()),
    readAll(db, topClientRevenue()),
    readAll(db, staleSecrets(utcYearBefore(now)))
  ])

  return {
    clients: { active: Number(counts.activeClients), archived: Number(counts.archivedClients) },
    domains: Number(counts.domains),
    subdomains: Number(counts.subdomains),
    services: Number(counts.services),
    datacenters: Number(counts.datacenters),
    instances: engineCounts(instances),
    appDatabases: appDatabaseCounts(appDatabases),
    expiry: {
      expired: Number(expiry.expired),
      within30Days: Number(expiry.within30Days),
      within60Days: Number(expiry.within60Days),
      within90Days: Number(expiry.within90Days)
    },
    revenue: {
      yearlyCents: Number(revenue.yearlyCents),
      oneOffCents: Number(revenue.oneOffCents),
      byRegistrar: registrars.map((row) => ({
        id: row.id,
        name: row.name,
        domains: Number(row.domains),
        yearlyCents: Number(row.yearlyCents),
        oneOffCents: Number(row.oneOffCents)
      })),
      topClients: topClients.map((row) => ({
        id: row.id,
        legalName: row.legalName,
        yearlyCents: Number(row.yearlyCents),
        oneOffCents: Number(row.oneOffCents)
      }))
    },
    staleCredentials: staleCredentialCounts(secrets)
  }
}
