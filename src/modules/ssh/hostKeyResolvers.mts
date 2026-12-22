import type { RequestContext } from '../../context.mts'
import { orNotFound, readId } from '../../input/id.mts'
import { readHostKey } from './input.mts'
import { type SshHostKeyView, toSshHostKey } from './model.mts'

/** `Server.sshHostKeys`: the oldest first (the ids are time-ordered). */
export async function listSshHostKeys(
  server: { id: string },
  _args: unknown,
  { db }: RequestContext
): Promise<SshHostKeyView[]> {
  const rows = await db.selectFrom('sshHostKey').selectAll().where('idServer', '=', server.id).orderBy('id').execute()

  return rows.map(toSshHostKey)
}

/** `Mutation.addSshHostKey`. The server must exist (`NOT_FOUND`: it is the parent). A key it has already is `CONFLICT`. */
export async function addSshHostKey(
  _parent: unknown,
  args: { idServer: string; publicKey: string },
  { db }: RequestContext
): Promise<SshHostKeyView> {
  const idServer = readId(args.idServer)
  const publicKey = readHostKey(args.publicKey)

  orNotFound(await db.selectFrom('server').select('id').where('id', '=', idServer).executeTakeFirst())

  const row = await db.insertInto('sshHostKey').values({ idServer, publicKey }).returningAll().executeTakeFirstOrThrow()

  return toSshHostKey(row)
}

/** `Mutation.deleteSshHostKey`. */
export async function deleteSshHostKey(_parent: unknown, args: { id: string }, { db }: RequestContext): Promise<boolean> {
  const id = readId(args.id)

  orNotFound(await db.deleteFrom('sshHostKey').where('id', '=', id).returning('id').executeTakeFirst())

  return true
}
