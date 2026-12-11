import { accessSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { access, readFile, readdir, stat } from 'node:fs/promises'

export type CliLookupRead =
  | { kind: 'runnable'; path: string; permission: number | null }
  | { kind: 'directories'; path: string }
  | { kind: 'text'; path: string }

type CliLookupResult = boolean | string | string[] | null
export type CliFsLookup<T> = Generator<CliLookupRead, T, CliLookupResult>

function readSync(request: CliLookupRead): CliLookupResult {
  try {
    switch (request.kind) {
      case 'runnable':
        if (!statSync(request.path).isFile()) {
          return false
        }
        if (request.permission !== null) {
          accessSync(request.path, request.permission)
        }
        return true
      case 'directories':
        return readdirSync(request.path, { withFileTypes: true })
          .filter((entry) => entry.isDirectory())
          .map((entry) => entry.name)
      case 'text':
        return statSync(request.path).isFile() ? readFileSync(request.path, 'utf8') : null
    }
  } catch {
    return null
  }
}

async function read(request: CliLookupRead): Promise<CliLookupResult> {
  try {
    switch (request.kind) {
      case 'runnable':
        if (!(await stat(request.path)).isFile()) {
          return false
        }
        if (request.permission !== null) {
          await access(request.path, request.permission)
        }
        return true
      case 'directories':
        return (await readdir(request.path, { withFileTypes: true }))
          .filter((entry) => entry.isDirectory())
          .map((entry) => entry.name)
      case 'text':
        return (await stat(request.path)).isFile() ? await readFile(request.path, 'utf8') : null
    }
  } catch {
    return null
  }
}

export function runCliLookupSync<T>(lookup: CliFsLookup<T>): T {
  let step = lookup.next()
  while (!step.done) {
    step = lookup.next(readSync(step.value))
  }
  return step.value
}

export async function runCliLookup<T>(lookup: CliFsLookup<T>): Promise<T> {
  let step = lookup.next()
  while (!step.done) {
    step = lookup.next(await read(step.value))
  }
  return step.value
}
