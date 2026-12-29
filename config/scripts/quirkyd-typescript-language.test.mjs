import { build } from 'esbuild'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  QUIRKYD_ARTIFACTS,
  QUIRKYD_LANGUAGE_SERVER_ENTRY,
  TYPESCRIPT_LANGUAGE_COMPILER,
  TYPESCRIPT_LANGUAGE_DIRECTORY,
  TYPESCRIPT_LANGUAGE_LICENSES
} from '../../src/shared/quirkyd-artifacts.ts'
import { WorkspaceLanguageServers } from '../../src/main/language-navigation/workspace-language-servers.ts'
import { installQuirkydHostAdapters } from '../../src/main/quirkyd/quirkyd-host-adapters.ts'
import {
  QUIRKYD_BUNDLE_PLUGINS,
  QUIRKYD_COMMONJS_MODULE_OPTIONS,
  QUIRKYD_EXTERNAL_MODULES,
  QUIRKYD_SERVER_BUILD_TARGET
} from './quirkyd-entry-build.mjs'
import { QUIRKYD_CHILD_ENTRY_POINTS } from './quirkyd-entry-points.mjs'
import { stageQuirkydTypescriptLanguage } from './quirkyd-typescript-language.mjs'

const require = createRequire(import.meta.url)
const { FileMatcher } = require('app-builder-lib/out/fileMatcher')
const {
  assertPackagedTypescriptLanguage,
  typescriptLanguageExtraResources
} = require('./packaged-typescript-language.cjs')
const root = join(import.meta.dirname, '..', '..')
// Outside the repo, so the server cannot fall back to the checkout's node_modules.
const directory = realpathSync(mkdtempSync(join(tmpdir(), 'quirkyd-typescript-language-')))
const slot = join(directory, 'slot')
const workspace = join(directory, 'workspace')
const originalArgv = process.argv

beforeAll(async () => {
  mkdirSync(slot)
  mkdirSync(workspace)
  writeFileSync(join(slot, 'quirkyd.js'), '')
  stageQuirkydTypescriptLanguage(root, slot)
  await build({
    ...QUIRKYD_COMMONJS_MODULE_OPTIONS,
    entryPoints: [join(root, QUIRKYD_CHILD_ENTRY_POINTS.languageServer)],
    bundle: true,
    platform: 'node',
    target: QUIRKYD_SERVER_BUILD_TARGET,
    format: 'cjs',
    outfile: join(slot, QUIRKYD_LANGUAGE_SERVER_ENTRY),
    external: QUIRKYD_EXTERNAL_MODULES,
    plugins: QUIRKYD_BUNDLE_PLUGINS,
    logLevel: 'error'
  })
}, 60_000)

afterAll(() => {
  process.argv = originalArgv
  rmSync(directory, { recursive: true, force: true })
})

it('answers from a deployed slot, in a process of its own', async () => {
  const text = 'const names = [1].map(String)\nnames\n'
  writeFileSync(join(workspace, 'a.ts'), text)
  process.argv = [process.execPath, join(slot, 'quirkyd.js')]
  installQuirkydHostAdapters()
  const servers = new WorkspaceLanguageServers()
  expect(servers.refusal('typescript')).toBeNull()
  const target = {
    workspace: { workspaceId: 'folder:a', kind: 'folder', root: workspace, rootIdentity: '1:1' },
    configuration: null
  }
  const letGo = servers.hold(target)
  try {
    const ask = (line, column) =>
      servers.ask(
        target,
        [],
        {
          kind: 'definition',
          document: {
            relativePath: 'a.ts',
            contentDigest: createHash('sha256').update(text).digest('hex')
          },
          position: { line, column },
          limit: 10
        },
        AbortSignal.timeout(50_000)
      )
    expect(await ask(2, 1)).toMatchObject({
      status: 'ok',
      locations: [{ origin: 'source', relativePath: 'a.ts', name: 'names' }]
    })
    expect(await ask(1, 19)).toMatchObject({
      locations: [{ origin: 'standard_library', name: 'map' }]
    })
  } finally {
    letGo(true)
  }
}, 60_000)

describe('what ships', () => {
  it('names every staged file as a slot artifact', () => {
    const shipped = QUIRKYD_ARTIFACTS.map((artifact) => artifact.filename)
    expect(shipped).toContain(QUIRKYD_LANGUAGE_SERVER_ENTRY)
    expect(
      shipped.filter((filename) => filename.startsWith(`${TYPESCRIPT_LANGUAGE_DIRECTORY}/`))
    ).toHaveLength(4)
  })

  it('selects the compiler, its libraries and its licenses for the desktop app', () => {
    const selected = (name) =>
      typescriptLanguageExtraResources.some(({ from, to, filter }) => {
        const matcher = new FileMatcher(
          join(root, from),
          join(directory, to),
          (value) => value,
          filter
        )
        return (
          to === TYPESCRIPT_LANGUAGE_DIRECTORY &&
          matcher.createFilter()(join(root, from, name), { isDirectory: () => false })
        )
      })
    for (const name of [
      TYPESCRIPT_LANGUAGE_COMPILER,
      'lib.d.ts',
      'lib.es2025.collection.d.ts',
      ...TYPESCRIPT_LANGUAGE_LICENSES
    ]) {
      expect(selected(name), name).toBe(true)
    }
    for (const name of ['typescript.d.ts', '_tsc.js', 'tsserver.js']) {
      expect(selected(name), name).toBe(false)
    }
  })

  it('fails packaging when the app lacks them', () => {
    const resources = join(directory, 'resources')
    mkdirSync(join(resources, TYPESCRIPT_LANGUAGE_DIRECTORY), { recursive: true })
    writeFileSync(join(resources, TYPESCRIPT_LANGUAGE_DIRECTORY, 'typescript.js'), '')
    expect(() => assertPackagedTypescriptLanguage(resources)).toThrow(/lib\.d\.ts/)
  })
})
