import { existsSync, type PathLike, readFileSync } from 'node:fs'
import { dirname, join, parse } from 'node:path'
import { parseEnv } from 'node:util'

/** The two env files of the workspace layer, in the order they are loaded: the shared keys first, then this repo's own. */
export const ENV_FILE_NAMES = ['.env.shared', '.env'] as const

/** The nearest `name` in `from` or any directory above it, the way direnv finds the nearest `.envrc`. */
export function findUp(name: string, from: string): string | undefined {
  for (let dir = from; ; dir = dirname(dir)) {
    const candidate = join(dir, name)
    if (existsSync(candidate)) return candidate
    if (dir === parse(dir).root) return undefined
  }
}

/**
 * Loads one dotenv file into `env` the way the workspace layer does (`envrc`): a value that is already set and not
 * empty wins, and an empty value in the file never shadows anything. Returns the NAMES it set, never a value, so a
 * caller can report what it did without printing a secret. A missing file is not an error: systemd and CI set the
 * variables directly and have no file at all.
 */
export function loadEnvFile(path: PathLike, env: NodeJS.ProcessEnv = process.env): string[] {
  let content: string

  try {
    content = readFileSync(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }

  const applied: string[] = []

  for (const [name, value] of Object.entries(parseEnv(content))) {
    if (value === '' || (env[name] ?? '') !== '') continue
    env[name] = value
    applied.push(name)
  }

  return applied
}

/**
 * Loads `.env.shared` and then `.env`, each the nearest one at or above `cwd`, and never overrides anything already
 * exported. Walking up is what makes it work from the repo root, from a sub-folder and from Stryker's sandbox below the
 * repo. Returns the names it set, never a value.
 */
export function loadEnvFiles(cwd: string = process.cwd(), env: NodeJS.ProcessEnv = process.env): string[] {
  const applied: string[] = []

  for (const name of ENV_FILE_NAMES) {
    const file = findUp(name, cwd)
    if (file !== undefined) applied.push(...loadEnvFile(file, env))
  }

  return applied
}
