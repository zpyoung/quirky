import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { pathOutside, writeDelegatedTaskGuard } from './delegated-task-guard'

type ToolCall = { toolName: string; input: Record<string, unknown> }
type SessionEntry = { type: string; usage?: Usage; message?: { usage?: Usage } }
type Usage = { cost: { total: number } }
type PiContext = { sessionManager: { getEntries: () => SessionEntry[] }; signal: AbortSignal }
type Handlers = {
  session_start: () => void
  tool_call: (event: ToolCall) => { block: boolean; reason: string } | undefined
  context: (event: object, ctx: PiContext) => Promise<void> | undefined
  session_before_compact: (event: object, ctx: PiContext) => { cancel: boolean } | undefined
}

let base: string
let root: string

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'quirky-task-guard-')))
  root = join(base, 'workspace')
  for (const folder of ['workspace/src', 'workspace/docs', 'workspace/.git', 'outside']) {
    mkdirSync(join(base, folder), { recursive: true })
  }
  writeFileSync(join(root, 'src/a.ts'), 'a')
  writeFileSync(join(root, 'docs/a.md'), 'a')
  writeFileSync(join(base, 'outside/secret'), 'secret')
})

afterEach(() => rmSync(base, { recursive: true, force: true }))

/** Loads the written guard as Pi does and answers what it makes of a tool call. */
async function guard({
  paths = [],
  tools = ['read'],
  budgetMicros = 1_000_000
}: {
  paths?: string[]
  tools?: string[]
  budgetMicros?: number
}) {
  const file = await writeDelegatedTaskGuard(base, { root, paths, tools, budgetMicros })
  const { default: load } = await import(pathToFileURL(file).href)
  const handlers: Partial<Handlers> = {}
  const active: string[][] = []
  load({
    on: <Name extends keyof Handlers>(name: Name, handler: Handlers[Name]) => {
      handlers[name] = handler
    },
    setActiveTools: (names: string[]) => active.push(names)
  })
  const call = (toolName: string, path?: unknown) => {
    const event = { toolName, input: path === undefined ? {} : { path } }
    const refused = handlers.tool_call?.(event)
    return refused?.block ? 'refused' : event.input.path
  }
  return { call, handlers, active }
}

describe('the guard of a delegated task', () => {
  it('turns on the granted tools and refuses every other one', async () => {
    const { call, handlers, active } = await guard({ tools: ['read', 'grep'] })
    handlers.session_start?.()
    expect(active).toEqual([['read', 'grep']])
    expect(call('read', 'src/a.ts')).toBe(join(root, 'src/a.ts'))
    expect(call('grep')).toBe(root)
    for (const tool of ['bash', 'edit', 'write', 'delegate', 'subagent']) {
      expect(call(tool, 'src/a.ts')).toBe('refused')
    }
  })

  it('refuses a tool it has no path rule for, even a granted one', async () => {
    const { call } = await guard({ tools: ['read', 'bash'] })
    expect(call('bash', 'src/a.ts')).toBe('refused')
  })

  it('keeps every path in the workspace, however it is written', async () => {
    symlinkSync(join(base, 'outside'), join(root, 'src/link'))
    symlinkSync(join(base, 'nowhere'), join(root, 'src/dangling'))
    const { call } = await guard({ tools: ['read', 'write'] })
    for (const path of [
      '../outside/secret',
      '@../outside/secret',
      join(base, 'outside/secret'),
      '~/secret',
      '@~/secret',
      'src/link/secret',
      'src/link/not-there-yet',
      'src/dangling',
      7
    ]) {
      expect([path, call('read', path)]).toEqual([path, 'refused'])
    }
    expect(call('write', 'src/new/deep.ts')).toBe(join(root, 'src/new/deep.ts'))
  })

  it('allows only the named files and folders', async () => {
    const { call } = await guard({ tools: ['read', 'ls'], paths: ['src'] })
    expect(call('read', 'src/a.ts')).toBe(join(root, 'src/a.ts'))
    expect(call('read', 'docs/a.md')).toBe('refused')
    expect(call('ls')).toBe('refused')
  })

  it('grants nothing through a link that leads out, or back in from a copy', async () => {
    const copy = join(base, 'copy')
    mkdirSync(join(copy, 'src'), { recursive: true })
    symlinkSync(join(base, 'outside'), join(copy, 'out'))
    symlinkSync(join(root, 'src'), join(copy, 'back'))
    symlinkSync('src', join(copy, 'near'))
    root = copy
    const paths = ['out', 'back', 'near']
    const { call } = await guard({ tools: ['read', 'write'], paths })
    expect(call('read', 'out/secret')).toBe('refused')
    expect(call('write', 'out/new')).toBe('refused')
    expect(call('write', 'back/a.ts')).toBe('refused')
    expect(call('write', 'near/new.ts')).toBe(join(copy, 'src/new.ts'))

    expect(await pathOutside(copy, ['.', 'near', 'src/not-there-yet'])).toBeUndefined()
    for (const path of ['out', 'out/secret', 'back', '../outside', '../nowhere', `${root}-2`]) {
      expect(await pathOutside(copy, ['src', path])).toBe(path)
    }
  })

  it('holds the next reply past its budget until the task is stopped', async () => {
    const spent = (...usd: number[]): SessionEntry[] =>
      usd.map((total, index) => {
        const usage = { cost: { total } }
        return index === 0 ? { type: 'message', message: { usage } } : { type: 'compaction', usage }
      })
    const { handlers } = await guard({ budgetMicros: 2_000_000 })
    const stop = new AbortController()
    const having = (entries: SessionEntry[]): PiContext => ({
      sessionManager: { getEntries: () => entries },
      signal: stop.signal
    })

    expect(handlers.context?.({}, having(spent(1.5, 0.5)))).toBeUndefined()
    expect(handlers.session_before_compact?.({}, having(spent(2)))).toBeUndefined()

    const past = having(spent(1.5, 0.6))
    expect(handlers.session_before_compact?.({}, past)).toEqual({ cancel: true })
    const settled: string[] = []
    const held = handlers.context?.({}, past)?.then(() => settled.push('let go'))
    await Promise.resolve()
    settled.push('stopped')
    stop.abort()
    await held
    expect(settled).toEqual(['stopped', 'let go'])
  })

  it('never writes to Git’s own files', async () => {
    const { call } = await guard({ tools: ['read', 'edit', 'write'] })
    expect(call('write', '.git/hooks/pre-commit')).toBe('refused')
    expect(call('edit', '.GIT/config')).toBe('refused')
    expect(call('write', '.gitignore')).toBe(join(root, '.gitignore'))
  })
})
