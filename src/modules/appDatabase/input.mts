import { AppError } from '../../errors/appError.mts'
import { readRequiredText } from '../../input/text.mts'
import type { DbInstanceShape } from '../dbInstance/input.mts'

/**
 * The longest `app_database.name` of an engine: PostgreSQL's identifier limit is 63 **bytes**, MySQL's database name 64 characters,
 * MongoDB's 63 bytes, Neo4j's database name 63 characters (all ASCII), a Qdrant collection's name 255 characters. Redis has no
 * name: a database index, see `REDIS_INDEX`.
 */
export const APP_DATABASE_NAME_MAX = { postgres: 63, mysql: 64, mongodb: 63, neo4j: 63, qdrant: 255 } as const

/** What MongoDB refuses in a database name: `/ \ . " $ * < > : | ?`, a space and NUL (NUL is every text's). */
const MONGODB_FORBIDDEN = /[/\\. "$*<>:|?]/u

/**
 * A Neo4j database name as it is typed: an ASCII letter, then at least two ASCII letters, digits, `.` or `-`. Spelled out in both
 * cases and with no `i` flag, which under `u` would also take the Kelvin sign for a `k`. The length is `APP_DATABASE_NAME_MAX`'s.
 */
const NEO4J_NAME = /^[A-Za-z][A-Za-z0-9.-]{2,}$/u

/** Neo4j keeps the names that start so for itself. */
const NEO4J_RESERVED_PREFIX = 'system'

/** What Qdrant refuses in a collection name: `< > : " / \ | ? *` and every control character. */
const QDRANT_FORBIDDEN = /[<>:"/\\|?*\p{Cc}]/u

/** A Redis database index written as text: `0` to `15`, no sign, no leading zero. */
const REDIS_INDEX = /^(?:0|[1-9]|1[0-5])$/u

/** A Neo4j database name, in lower case as the server keeps it, or `BAD_USER_INPUT`. */
function readNeo4jName(name: string): string {
  if (!NEO4J_NAME.test(name)) throw new AppError('BAD_USER_INPUT')

  const stored = name.toLowerCase()

  if (stored.startsWith(NEO4J_RESERVED_PREFIX)) throw new AppError('BAD_USER_INPUT')

  return stored
}

/**
 * The name of an application database, as its instance spells one: trimmed, never blank, no NUL, and
 * - PostgreSQL: at most 63 bytes; MySQL: at most 64 characters;
 * - MongoDB: at most 63 bytes, none of `/ \ . " $ * < > : | ?` and no space;
 * - Neo4j: 3 to 63 characters, an ASCII letter and then ASCII letters, digits, `.` and `-`, not starting with `system`; answered in
 *   lower case, which is how it is stored;
 * - Qdrant (a collection): at most 255 characters, none of `< > : " / \ | ? *` and no control character;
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

  if (engine === 'neo4j') return readNeo4jName(name)

  // PostgreSQL's and MongoDB's caps are in bytes, the others' in characters.
  if ((engine === 'postgres' || engine === 'mongodb') && Buffer.byteLength(name) > APP_DATABASE_NAME_MAX[engine]) {
    throw new AppError('BAD_USER_INPUT')
  }

  if (engine === 'mongodb' && MONGODB_FORBIDDEN.test(name)) throw new AppError('BAD_USER_INPUT')

  if (engine === 'qdrant' && QDRANT_FORBIDDEN.test(name)) throw new AppError('BAD_USER_INPUT')

  return name
}
