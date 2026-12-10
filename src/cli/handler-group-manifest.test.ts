import { readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

import { buildHandlerRoutes, dispatch, type HandlerContext } from './dispatch'
import { HANDLER_GROUPS, type HandlerGroup } from './handler-group-manifest'
import { GENERATED_COMMANDS } from './specs'

// Why: dispatch trusts the manifest's eager key lists to route without loading a
// group. These tests are the only thing standing between that trust and a
// silently unreachable command, so they load every group for real.

// Why: __dirname works under both Vitest and the CommonJS tsc emit that
// build:cli type-checks this file against; import.meta.dirname does not.
const HANDLERS_DIR = join(__dirname, 'handlers')

// Why: both the plural records and the single-command `*_HANDLER` ones that
// nested modules export get spread into a group, so both must route.
const HANDLER_RECORD_EXPORT = /_HANDLERS?$/

function listHandlerModules(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      return listHandlerModules(path)
    }
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [path] : []
  })
}

function isHandlerRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    Object.values(value).every((entry) => typeof entry === 'function')
  )
}

describe('handler group manifest', () => {
  it('exposes every declared key as a callable handler', async () => {
    const notCallable: string[] = []
    for (const group of HANDLER_GROUPS) {
      const loaded = await group.load()
      for (const key of group.keys) {
        if (typeof loaded[key] !== 'function') {
          notCallable.push(`${group.name}/${key}`)
        }
      }
    }
    expect(notCallable).toEqual([])
  })

  // Why: dropping a group from the manifest silently unregisters its commands —
  // walk the tree so a new or forgotten handler file fails here, not in prod.
  // Nested modules are spread into a parent group rather than registered under
  // their own name, so routability, not file name, is the invariant that holds.
  it('routes every command exported by a handler module', async () => {
    const routes = buildHandlerRoutes(HANDLER_GROUPS)
    const unroutable: string[] = []
    for (const file of listHandlerModules(HANDLERS_DIR)) {
      const exports: Record<string, unknown> = await import(file)
      for (const [name, value] of Object.entries(exports)) {
        if (!HANDLER_RECORD_EXPORT.test(name) || !isHandlerRecord(value)) {
          continue
        }
        for (const key of Object.keys(value)) {
          if (!routes.has(key)) {
            unroutable.push(`${relative(HANDLERS_DIR, file)} ${name}: ${key}`)
          }
        }
      }
    }
    expect(unroutable).toEqual([])
  })
})

describe('public CLI composition', () => {
  const routes = buildHandlerRoutes(HANDLER_GROUPS)
  const generatedKeys = new Set(GENERATED_COMMANDS.specs.map((spec) => spec.path.join(' ')))

  it('routes schema, rpc and events', () => {
    for (const key of ['schema', 'rpc', 'rpc list', 'events']) {
      expect(routes.has(key), key).toBe(true)
    }
  })

  it('routes every generated command to the generated group', () => {
    for (const key of generatedKeys) {
      expect(routes.get(key)?.name, key).toBe('generated')
    }
  })

  it('registers the generated group after every hand-written group', () => {
    expect(HANDLER_GROUPS.at(-1)?.name).toBe('generated')
  })

  it('exposes a handler for every generated key the group declares', async () => {
    const generated = HANDLER_GROUPS.find((group) => group.name === 'generated')
    expect(generated?.keys).toEqual([...generatedKeys])
    const loaded = await generated?.load()
    expect(Object.keys(loaded ?? {})).toEqual([...generatedKeys])
  })
})

describe('pipeline group', () => {
  it('routes the one-off pipeline commands to handlers', async () => {
    const routes = buildHandlerRoutes(HANDLER_GROUPS)
    const keys = ['pipeline run', 'pipeline stop', 'pipeline runs', 'pipeline wait']
    for (const key of keys) {
      expect(routes.get(key)?.name, key).toBe('pipeline')
    }
    const loaded = await routes.get('pipeline run')?.load()
    for (const key of keys) {
      expect(typeof loaded?.[key], key).toBe('function')
    }
  })
})

describe('duplicate command keys', () => {
  const group = (name: string, keys: string[]): HandlerGroup => ({
    name,
    keys,
    load: async () => ({})
  })

  it('rejects the same key claimed by two groups', () => {
    expect(() =>
      buildHandlerRoutes([group('alpha', ['ship it']), group('beta', ['ship it'])])
    ).toThrow('Duplicate CLI handler registration for "ship it" (alpha and beta)')
  })

  it('rejects a key duplicated inside one group list', () => {
    expect(() => buildHandlerRoutes([group('alpha', ['ship it', 'ship it'])])).toThrow(
      'Duplicate CLI handler registration for "ship it"'
    )
  })

  it('accepts distinct keys across groups', () => {
    const routes = buildHandlerRoutes([group('alpha', ['a']), group('beta', ['b'])])
    expect([...routes.keys()]).toEqual(['a', 'b'])
  })
})

describe('dispatch errors', () => {
  const ctx = {
    flags: new Map(),
    cwd: '/tmp',
    json: false
  } as unknown as HandlerContext

  it('reports an unknown command with the joined path', async () => {
    await expect(dispatch(['not', 'a', 'command'], ctx)).rejects.toMatchObject({
      code: 'invalid_argument',
      message: 'Unknown command: not a command'
    })
  })
})
