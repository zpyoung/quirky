import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { writeDelegatedTaskGuard } from './delegated-task-guard'

type ToolCall = { toolName: string; input: Record<string, unknown> }
type Handler = (event: ToolCall) => { block: boolean; reason: string } | undefined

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
async function guard({ paths = [], tools }: { paths?: string[]; tools: string[] }) {
  const file = await writeDelegatedTaskGuard(base, { root, paths, tools })
  const { default: load } = await import(pathToFileURL(file).href)
  const handlers = new Map<string, Handler>()
  const active: string[][] = []
  load({
    on: (name: string, handler: Handler) => handlers.set(name, handler),
    setActiveTools: (names: string[]) => active.push(names)
  })
  const call = (toolName: string, path?: unknown) => {
    const event = { toolName, input: path === undefined ? {} : { path } }
    const refused = handlers.get('tool_call')?.(event)
    return refused?.block ? 'refused' : event.input.path
  }
  return { call, start: () => handlers.get('session_start')?.({ toolName: '', input: {} }), active }
}

describe('the guard of a delegated task', () => {
  it('turns on the granted tools and refuses every other one', async () => {
    const { call, start, active } = await guard({ tools: ['read', 'grep'] })
    start()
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

  it('never writes to Git’s own files', async () => {
    const { call } = await guard({ tools: ['read', 'edit', 'write'] })
    expect(call('write', '.git/hooks/pre-commit')).toBe('refused')
    expect(call('edit', '.GIT/config')).toBe('refused')
    expect(call('write', '.gitignore')).toBe(join(root, '.gitignore'))
  })
})
