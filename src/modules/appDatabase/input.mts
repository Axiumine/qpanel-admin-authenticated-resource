import { AppError } from '../../errors/appError.mts'
import { readRequiredText } from '../../input/text.mts'
import type { DbInstanceShape } from '../dbInstance/input.mts'

/**
 * The longest `app_database.name` of an engine: PostgreSQL's identifier limit is 63 **bytes**, MySQL's database name 64 characters,
 * MongoDB's 63 bytes. Redis has no name: a database index, see `REDIS_INDEX`.
 */
export const APP_DATABASE_NAME_MAX = { postgres: 63, mysql: 64, mongodb: 63 } as const

/** What MongoDB refuses in a database name: `/ \ . " $ * < > : | ?`, a space and NUL (NUL is every text's). */
const MONGODB_FORBIDDEN = /[/\\. "$*<>:|?]/u

/** A Redis database index written as text: `0` to `15`, no sign, no leading zero. */
const REDIS_INDEX = /^(?:0|[1-9]|1[0-5])$/u

/**
 * The name of an application database, as its instance spells one: trimmed, never blank, no NUL, and
 * - PostgreSQL: at most 63 bytes; MySQL: at most 64 characters;
 * - MongoDB: at most 63 bytes, none of `/ \ . " $ * < > : | ?` and no space;
 * - Redis: a database index, `0` to `15`, as text; a Redis Cluster has database 0 alone, so `0`.
 * `BAD_USER_INPUT` for anything else. Whether the name is taken on the instance is the database's unique constraint (`CONFLICT`).
 */
export function readAppDatabaseName({ engine, topology }: Pick<DbInstanceShape, 'engine' | 'topology'>, raw: string): string {
  if (engine === 'redis') {
    const index = raw.trim()

    if (!REDIS_INDEX.test(index) || (topology === 'cluster' && index !== '0')) throw new AppError('BAD_USER_INPUT')

    return index
  }

  const name = readRequiredText(raw, APP_DATABASE_NAME_MAX[engine])

  if (engine !== 'mysql' && Buffer.byteLength(name) > APP_DATABASE_NAME_MAX[engine]) throw new AppError('BAD_USER_INPUT')

  if (engine === 'mongodb' && MONGODB_FORBIDDEN.test(name)) throw new AppError('BAD_USER_INPUT')

  return name
}
