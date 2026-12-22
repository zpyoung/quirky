import { cp, mkdir, mkdtemp, readFile, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { runProcess } from '@quirky/process-host'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  CHAT_VIEW_KIT_MODULE_IDS,
  CHAT_VIEW_REQUIRES_FILE,
  REACT_INTERNALS_MARKERS
} from '../shared/plugins/plugin-chat-view'
import { buildPlugin, createPlugin } from './plugin-build'

const KIT = '@quirky/plugin-sdk/chat-view'
const SDK = resolve('src/packages/plugin-sdk')
const NOT_SOURCE = new Set(['node_modules', 'sdk', '.quirky'])

let base: string
let root: string

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'quirky-chat-view-starter-'))
  root = join(base, 'my-view')
})
afterEach(async () => {
  await rm(base, { recursive: true, force: true })
})

/** The project as its author has it, following the guide: the SDK a scaffold carries copied beside
 *  it, and the packer and React's types installed. A null project is the starter in that SDK. */
async function authorCopy(project: string | null): Promise<void> {
  const sdk = join(await createPlugin(base, 'board', 'lab'), 'sdk')
  await cp(project === null ? join(sdk, 'examples/chat-view') : resolve(project), root, {
    recursive: true,
    filter: (source) => !NOT_SOURCE.has(basename(source))
  })
  await cp(sdk, join(root, 'sdk'), { recursive: true })
  const modules = join(root, 'node_modules')
  await mkdir(join(modules, '@quirky'), { recursive: true })
  await mkdir(join(modules, '@types'), { recursive: true })
  await symlink(resolve('node_modules/esbuild'), join(modules, 'esbuild'), 'dir')
  await symlink(resolve('node_modules/@types/react'), join(modules, '@types/react'), 'dir')
  await symlink(join(root, 'sdk'), join(modules, '@quirky/plugin-sdk'), 'dir')
}

// Literal imports, so CI's test planner can tell what this file reads.
const REACT_MODULES: Record<string, () => Promise<object>> = {
  react: () => import('react'),
  'react-dom': () => import('react-dom'),
  'react/jsx-runtime': () => import('react/jsx-runtime')
}

async function suppliedNames(module: string): Promise<string[]> {
  if (module !== KIT) {
    return Object.keys((await REACT_MODULES[module]?.()) ?? {})
  }
  const declarations = await readFile(join(SDK, 'chat-view.d.ts'), 'utf8')
  return [...declarations.matchAll(/^export (?:declare )?(?:function|const) (\w+)/gm)].map(
    ([, name]) => name!
  )
}

describe.each([
  ['the SDK starter', null],
  ['the Pi-Bolt plugin', 'plugins/pi-bolt']
])('the chat view of %s', (_name, project) => {
  it('packs into a module that needs only what Quirky supplies and holds no React', async () => {
    await authorCopy(project)

    const { path } = await buildPlugin(root, '2026.1221.0')

    const code = await readFile(join(path, 'view/index.mjs'), 'utf8')
    const requires: string[] = JSON.parse(
      await readFile(join(path, 'view', CHAT_VIEW_REQUIRES_FILE), 'utf8')
    )
    expect(requires).toContain(`${KIT}#ChatTimeline`)
    for (const required of requires) {
      const [module, name] = required.split('#') as [string, string]
      expect(CHAT_VIEW_KIT_MODULE_IDS).toContain(module)
      expect(await suppliedNames(module), required).toContain(name)
    }
    expect(REACT_INTERNALS_MARKERS.filter((marker) => code.includes(marker))).toEqual([])
    expect(code).not.toMatch(/^import /m)
    // The kit is what Quirky puts in the window, never the SDK's file of the same name, which
    // esbuild would name in a comment had it bundled it.
    expect(code).toContain(`__quirkyChatViewKit1["${KIT}"]`)
    expect(code).not.toContain('sdk/chat-view.js')
  })

  it('gives the plugin’s own tests only the version number', async () => {
    await authorCopy(project)

    const imported = await runProcess({
      program: process.execPath,
      args: ['--input-type=module', '-e', `console.log(JSON.stringify(await import('${KIT}')))`],
      cwd: root,
      timeoutMs: 15_000
    })

    expect(imported.code, imported.stderr).toBe(0)
    expect(JSON.parse(imported.stdout)).toEqual({ CHAT_VIEW_KIT_MAJOR: 1 })
  })

  it('typechecks against the kit’s declarations', async () => {
    await authorCopy(project)

    const checked = await runProcess({
      program: process.execPath,
      args: [resolve('node_modules/typescript/bin/tsc'), '-p', join(root, 'tsconfig.json')],
      cwd: root,
      timeoutMs: 60_000
    })

    expect(checked.code, checked.stdout + checked.stderr).toBe(0)
  })
})

describe('the packed plugin SDK', () => {
  it('ships the chat view starter', async () => {
    const packed = await runProcess({
      program: 'npm',
      args: ['pack', '--dry-run', '--json', '--ignore-scripts'],
      cwd: SDK,
      timeoutMs: 60_000
    })

    expect(packed.code, packed.stderr).toBe(0)
    const [{ files }]: [{ files: { path: string }[] }] = JSON.parse(packed.stdout)
    expect(files.map((file) => file.path)).toEqual(
      expect.arrayContaining([
        'chat-view.d.ts',
        'chat-view.js',
        ...[
          'package.json',
          'quirky-plugin.json',
          'tsconfig.json',
          'src/chat-view/starter.tsx',
          'src/chat-view/starter.css'
        ].map((file) => `examples/chat-view/${file}`)
      ])
    )
  })
})
