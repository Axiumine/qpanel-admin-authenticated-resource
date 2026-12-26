import {
  type Currency,
  type Database,
  type DiskTechnology,
  type RaidKind,
  type RaidLevel,
  SERVER_RENEWAL_MONTHS
} from '@axiumine/qpanel-common/db/schema'
import type { Kysely } from 'kysely'

import type { RequestContext } from '../../context.mts'
import { AppError } from '../../errors/appError.mts'
import { readPriceCents } from '../../input/billing.mts'
import { nextRenewal, readCalendarDate, utcDate } from '../../input/date.mts'
import { readId, readReferenceId } from '../../input/id.mts'
import { orInvalid } from '../../input/text.mts'
import { type IsoImageView, toIsoImage } from '../isoImage/model.mts'

// What is known of a server's machine and of what it costs, every item optional.

/** The most disks of one server that are in no RAID group, and the most its RAID groups hold between them. */
export const SERVER_DISKS_MAX = 64

/** The most RAID groups of one server. */
export const SERVER_RAID_GROUPS_MAX = 16

/** The fewest disks a RAID group of each level is made of. */
export const RAID_MIN_DISKS: Readonly<Record<RaidLevel, number>> = {
  raid0: 2,
  raid1: 2,
  raid5: 3,
  raid6: 4,
  raid10: 4,
  raid50: 6,
  raid60: 8
}

/** The most GPU models of one server. */
export const SERVER_GPU_MODELS_MAX = 16

/** The most GPUs of one model in a server. */
export const SERVER_GPU_QUANTITY_MAX = 64

/** The GPUs of one model in a server, as they are received. */
export interface Gpu {
  readonly idGpu: string
  readonly quantity: number
}

/** The GPUs of one model as they are answered, with the model's name joined in. */
export interface GpuView extends Gpu {
  readonly name: string
}

/** One disk, as it is received and as it is answered. */
export interface Disk {
  readonly sizeGb: number
  readonly technology: DiskTechnology
}

/** One RAID group with its disks, as it is received and as it is answered. */
export interface RaidGroup {
  readonly kind: RaidKind
  readonly level: RaidLevel
  readonly disks: readonly Disk[]
}

/** The fields of the hardware as an operation receives them: every one may be absent, and `null` clears it. */
export interface HardwareFieldsInput {
  readonly cpuCount?: number | null
  readonly ramGb?: number | null
  readonly monthlyPriceCents?: number | null
  readonly monthlyPriceCurrency?: Currency | null
  readonly renewalMonths?: number | null
  readonly renewalDate?: string | null
  readonly idIsoImage?: string | null
  readonly disks?: readonly Disk[] | null
  readonly raidGroups?: readonly RaidGroup[] | null
  readonly gpus?: readonly Gpu[] | null
}

/** The columns of `server` among them, validated. The disks, RAID groups and GPUs are rows of their own (`readDisks`, `readRaidGroups`, `readGpus`). */
export interface HardwareValues {
  cpuCount?: number | null
  ramGb?: number | null
  monthlyPriceCents?: number | null
  monthlyPriceCurrency?: Currency
  renewalMonths?: number | null
  renewalDate?: string | null
  idIsoImage?: string | null
}

/** A count or a size: at least 1. */
function readAmount(raw: number): number {
  if (raw < 1) throw new AppError('BAD_USER_INPUT')

  return raw
}

/** How many months a renewal covers: one of `SERVER_RENEWAL_MONTHS`. */
function readRenewalMonths(raw: number): number {
  if (!(SERVER_RENEWAL_MONTHS as readonly number[]).includes(raw)) throw new AppError('BAD_USER_INPUT')

  return raw
}

/** The day a server renews: a calendar date that exists, `YYYY-MM-DD`. */
function readRenewalDate(raw: string): string {
  return orInvalid(readCalendarDate(raw))
}

/** `null` stays `null` (the column is cleared); anything else is what `read` makes of it. */
function orCleared<In, Out>(raw: In | null, read: (value: In) => Out): Out | null {
  return raw === null ? null : read(raw)
}

/** The hardware columns an operation writes: only what the input names. */
export function readHardware(input: HardwareFieldsInput): HardwareValues {
  const values: HardwareValues = {}

  if (input.cpuCount !== undefined) values.cpuCount = orCleared(input.cpuCount, readAmount)
  if (input.ramGb !== undefined) values.ramGb = orCleared(input.ramGb, readAmount)
  if (input.monthlyPriceCents !== undefined) values.monthlyPriceCents = orCleared(input.monthlyPriceCents, readPriceCents)
  // The column always holds one: a `null` is the default, euro.
  if (input.monthlyPriceCurrency !== undefined) values.monthlyPriceCurrency = input.monthlyPriceCurrency ?? 'eur'
  if (input.renewalMonths !== undefined) values.renewalMonths = orCleared(input.renewalMonths, readRenewalMonths)
  if (input.renewalDate !== undefined) values.renewalDate = orCleared(input.renewalDate, readRenewalDate)
  if (input.idIsoImage !== undefined) values.idIsoImage = orCleared(input.idIsoImage, readId)

  return values
}

/** The disks of a server in their order, `SERVER_DISKS_MAX` at most, each of at least 1 GB. A `null` is no disk. */
export function readDisks(raw: readonly Disk[] | null): Disk[] {
  const disks = raw ?? []

  if (disks.length > SERVER_DISKS_MAX) throw new AppError('BAD_USER_INPUT')

  return disks.map(({ sizeGb, technology }) => ({ sizeGb: readAmount(sizeGb), technology }))
}

/** How many GPUs of a model: 1 to `SERVER_GPU_QUANTITY_MAX`. */
function readQuantity(raw: number): number {
  if (raw > SERVER_GPU_QUANTITY_MAX) throw new AppError('BAD_USER_INPUT')

  return readAmount(raw)
}

/**
 * The GPUs of a server in their order: `SERVER_GPU_MODELS_MAX` models at most, none twice. A `null` is no GPU. An id is read in
 * lower case, so one model spelt two ways is still the same model.
 */
export function readGpus(raw: readonly Gpu[] | null): Gpu[] {
  const gpus = (raw ?? []).map(({ idGpu, quantity }) => ({
    idGpu: readReferenceId(idGpu).toLowerCase(),
    quantity: readQuantity(quantity)
  }))
  const models = new Set(gpus.map((gpu) => gpu.idGpu))

  if (gpus.length > SERVER_GPU_MODELS_MAX || models.size !== gpus.length) throw new AppError('BAD_USER_INPUT')

  return gpus
}

/**
 * `BAD_USER_INPUT` unless every GPU model named exists, for the reason given at `requireIsoImage`. No statement when none is
 * named.
 */
export async function requireGpus(db: Kysely<Database>, gpus: readonly Gpu[]): Promise<void> {
  if (gpus.length === 0) return

  const rows = await db
    .selectFrom('gpu')
    .select('id')
    .where(
      'id',
      'in',
      gpus.map((gpu) => gpu.idGpu)
    )
    .execute()

  if (rows.length !== gpus.length) throw new AppError('BAD_USER_INPUT')
}

/**
 * The RAID groups of a server in their order, `SERVER_RAID_GROUPS_MAX` at most, each with the disks its level needs at least,
 * `SERVER_DISKS_MAX` disks among them at most. A `null` is no group.
 */
export function readRaidGroups(raw: readonly RaidGroup[] | null): RaidGroup[] {
  const groups = raw ?? []

  if (groups.length > SERVER_RAID_GROUPS_MAX) throw new AppError('BAD_USER_INPUT')
  if (groups.reduce((sum, group) => sum + group.disks.length, 0) > SERVER_DISKS_MAX) throw new AppError('BAD_USER_INPUT')

  return groups.map(({ kind, level, disks }) => {
    if (disks.length < RAID_MIN_DISKS[level]) throw new AppError('BAD_USER_INPUT')

    return { kind, level, disks: readDisks(disks) }
  })
}

/**
 * `BAD_USER_INPUT` unless the ISO image named exists: a foreign key violation would say `CONFLICT`, which reads as "still in
 * use". No statement when none is named.
 */
export async function requireIsoImage(db: Kysely<Database>, id: string | null | undefined): Promise<void> {
  if (typeof id !== 'string') return

  const row = await db.selectFrom('isoImage').select('id').where('id', '=', id).executeTakeFirst()

  if (row === undefined) throw new AppError('BAD_USER_INPUT')
}

/** Writes the disks of a server that are in no RAID group, numbered from 0. No statement for no disk. */
export async function insertDisks(db: Kysely<Database>, idServer: string, disks: readonly Disk[]): Promise<void> {
  if (disks.length === 0) return

  await db
    .insertInto('serverDisk')
    .values(disks.map((disk, position) => ({ ...disk, idServer, position })))
    .execute()
}

/** Replaces the whole list of a server's disks that are in no RAID group. */
export async function replaceDisks(db: Kysely<Database>, idServer: string, disks: readonly Disk[]): Promise<void> {
  await db.deleteFrom('serverDisk').where('idServer', '=', idServer).where('idRaidGroup', 'is', null).execute()
  await insertDisks(db, idServer, disks)
}

/** Writes the RAID groups of a server and their disks, both numbered from 0. No statement for no group. */
export async function insertRaidGroups(db: Kysely<Database>, idServer: string, groups: readonly RaidGroup[]): Promise<void> {
  for (const [position, { kind, level, disks }] of groups.entries()) {
    const { id: idRaidGroup } = await db
      .insertInto('serverRaidGroup')
      .values({ idServer, position, kind, level })
      .returning('id')
      .executeTakeFirstOrThrow()

    await db
      .insertInto('serverDisk')
      .values(disks.map((disk, place) => ({ ...disk, idServer, idRaidGroup, position: place })))
      .execute()
  }
}

/** Replaces every RAID group of a server. The disks of the old groups go with them (the database's cascade). */
export async function replaceRaidGroups(db: Kysely<Database>, idServer: string, groups: readonly RaidGroup[]): Promise<void> {
  await db.deleteFrom('serverRaidGroup').where('idServer', '=', idServer).execute()
  await insertRaidGroups(db, idServer, groups)
}

/** `Server.disks`: those in no RAID group. */
export async function disksOfServer(server: { id: string }, _args: unknown, { db }: RequestContext): Promise<Disk[]> {
  return await db
    .selectFrom('serverDisk')
    .select(['sizeGb', 'technology'])
    .where('idServer', '=', server.id)
    .where('idRaidGroup', 'is', null)
    .orderBy('position')
    .execute()
}

/** `Server.nextRenewalOn`, by today's date (UTC): `null` until both the day and the period are known. */
export function nextRenewalOfServer(
  { renewalDate, renewalMonths }: { renewalDate: string | null; renewalMonths: number | null },
  _args: unknown,
  { now }: RequestContext
): string | null {
  if (renewalDate === null || renewalMonths === null) return null

  return nextRenewal(renewalDate, renewalMonths, utcDate(now()))
}

/** `Server.raidGroups`, in one statement: a row for each disk, gathered by the place of its group. */
export async function raidGroupsOfServer(server: { id: string }, _args: unknown, { db }: RequestContext): Promise<RaidGroup[]> {
  const rows = await db
    .selectFrom('serverRaidGroup')
    .innerJoin('serverDisk', 'serverDisk.idRaidGroup', 'serverRaidGroup.id')
    .select(['serverRaidGroup.position as groupPosition', 'kind', 'level', 'sizeGb', 'technology'])
    .where('serverRaidGroup.idServer', '=', server.id)
    .orderBy('serverRaidGroup.position')
    .orderBy('serverDisk.position')
    .execute()
  const groups = new Map<number, RaidGroup & { disks: Disk[] }>()

  for (const { groupPosition, kind, level, sizeGb, technology } of rows) {
    const group = groups.get(groupPosition) ?? { kind, level, disks: [] }

    group.disks.push({ sizeGb, technology })
    groups.set(groupPosition, group)
  }

  return [...groups.values()]
}

/** Writes the GPUs of a server, numbered from 0. No statement for no GPU. */
export async function insertGpus(db: Kysely<Database>, idServer: string, gpus: readonly Gpu[]): Promise<void> {
  if (gpus.length === 0) return

  await db
    .insertInto('serverGpu')
    .values(gpus.map((gpu, position) => ({ ...gpu, idServer, position })))
    .execute()
}

/** Replaces the whole list of a server's GPUs. */
export async function replaceGpus(db: Kysely<Database>, idServer: string, gpus: readonly Gpu[]): Promise<void> {
  await db.deleteFrom('serverGpu').where('idServer', '=', idServer).execute()
  await insertGpus(db, idServer, gpus)
}

/** `Server.gpus`. */
export async function gpusOfServer(server: { id: string }, _args: unknown, { db }: RequestContext): Promise<GpuView[]> {
  return await db
    .selectFrom('serverGpu')
    .innerJoin('gpu', 'gpu.id', 'serverGpu.idGpu')
    .select(['serverGpu.idGpu', 'gpu.name', 'serverGpu.quantity'])
    .where('serverGpu.idServer', '=', server.id)
    .orderBy('serverGpu.position')
    .execute()
}

/** `Server.isoImage`. No statement for a server that names none. */
export async function isoImageOfServer(
  server: { idIsoImage: string | null },
  _args: unknown,
  { db }: RequestContext
): Promise<IsoImageView | null> {
  if (server.idIsoImage === null) return null

  const row = await db.selectFrom('isoImage').selectAll().where('id', '=', server.idIsoImage).executeTakeFirst()

  // Deleted between the two statements: the server has none any more.
  return row === undefined ? null : toIsoImage(row)
}
