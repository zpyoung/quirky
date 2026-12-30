import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { componentCoverage } from './coverage.mjs'

const child = 'src/renderer/src/components/Child.tsx'
const parent = 'src/renderer/src/components/Parent.tsx'
const uncovered = 'mobile/src/NewScreen.tsx'
const widget = 'plugins/example/Widget.jsx'
const raw = 'plugins/example/widget.html'
const types = 'src/renderer/src/components/types.tsx'
const fixture = 'src/renderer/src/components/fixtures/Sample.tsx'
const testFile = 'src/renderer/src/components/Child.test.tsx'
const source = 'export function Example() { return <main /> }'

function story(id, properties = {}) {
  return {
    id,
    title: 'UI/Example',
    type: 'story',
    importPath: `./config/storybook/${id}.stories.tsx`,
    ...properties
  }
}

async function writeSource(root, file, text) {
  const path = join(root, file)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, text)
}

async function withCoverage(entries, run) {
  const root = await mkdtemp(join(tmpdir(), 'component-coverage-'))
  try {
    for (const [file, text] of Object.entries({
      [child]: source,
      [parent]: "import { Example } from './Child'; export const Parent = () => <Example />",
      [uncovered]: 'const Screen = () => <main />; export { Screen as default }',
      [widget]: 'export default function () { return <div /> }',
      [types]: 'export type Button = { selected: boolean }',
      [fixture]: source,
      [testFile]: source
    })) {
      await writeSource(root, file, text)
    }
    const index = { entries: Object.fromEntries(entries.map((entry) => [entry.id, entry])) }
    const from = (storyId, distance) => ({ storyId, distance })
    await run({ root, index, from })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

function readCoverage({ root, index }, edges, dependencies) {
  return componentCoverage({
    root,
    index,
    dependencies,
    paths: [raw],
    findByComponent: (_, paths) =>
      JSON.stringify({
        maxDistance: 1000,
        results: paths.map((componentPath) => ({
          componentPath,
          matches: edges[componentPath] ?? []
        }))
      })
  })
}

describe('componentCoverage', () => {
  it('credits direct and parent stories at file level and retains uncovered production modules', async () => {
    await withCoverage([story('direct'), story('via-parent'), story('widget')], async (fixture) => {
      const { from } = fixture
      const dependencies = new Map()
      const coverage = await readCoverage(
        fixture,
        {
          [child]: [from('direct', 1), from('via-parent', 17)],
          [parent]: [from('via-parent', 1)],
          [widget]: [from('widget', 1)],
          [raw]: [from('widget', 2)]
        },
        dependencies
      )
      expect(coverage).toEqual(
        new Map([
          [child, new Set(['direct', 'via-parent'])],
          [parent, new Set(['via-parent'])],
          [uncovered, new Set()],
          [widget, new Set(['widget'])]
        ])
      )
      expect(dependencies).toEqual(new Map([[raw, new Set(['widget'])]]))
    })
  })

  it('does not discover mobile render-check, RPC foundation or script components', async () => {
    await withCoverage([], async (fixture) => {
      const { root } = fixture
      const tooling = [
        'mobile/render-check/cases/Screen.tsx',
        'mobile/rpc-foundation/Preview.tsx',
        'mobile/scripts/Example.jsx'
      ]
      for (const file of tooling) {
        await writeSource(root, file, source)
      }
      const coverage = await readCoverage(fixture, {})
      expect(coverage.get(uncovered)).toEqual(new Set())
      for (const file of tooling) {
        expect(coverage.has(file)).toBe(false)
      }
    })
  })

  it('does not let prototypes, docs, test exports, captures or collections keep the last story alive', async () => {
    const excluded = [
      story('prototype', { tags: ['prototype'] }),
      story('legacy', { title: 'Plugins/Issues designs' }),
      story('docs', { type: 'docs' }),
      story('test', { subtype: 'test' }),
      story('test-only', { tags: ['test-only'] }),
      story('capture', { tags: ['capture'] }),
      story('native', { tags: ['native-capture'] }),
      story('collection', { tags: ['colab-collection'] }),
      story('collection-path', { importPath: './config/storybook/collections/legacy.stories.tsx' })
    ]
    await withCoverage([story('live'), ...excluded], async (fixture) => {
      const hits = excluded.map(({ id }) => fixture.from(id, 1))
      const before = await readCoverage(fixture, { [child]: [...hits, fixture.from('live', 1)] })
      const after = await readCoverage(fixture, { [child]: hits })
      expect(before.get(child)).toEqual(new Set(['live']))
      expect(after.get(child)).toEqual(new Set())
    })
  })

  it('does not return partial coverage for incomplete native responses', async () => {
    await withCoverage([story('live')], async ({ root, index }) => {
      for (const output of [
        '{"maxDistance":1000,"results":[',
        JSON.stringify({
          maxDistance: 1000,
          results: [{ componentPath: child, matches: [{ storyId: 'live', distance: 1 }] }]
        })
      ]) {
        await expect(
          componentCoverage({ root, index, findByComponent: () => output })
        ).rejects.toThrow('Could not resolve Storybook component coverage')
      }
    })
  })

  it('credits stories past the first thousand and components in later batches', async () => {
    const entries = Array.from({ length: 1025 }, (_, index) => story(`story-${index}`))
    await withCoverage(entries, async ({ root, index, from }) => {
      const files = Array.from(
        { length: 600 },
        (_, ordinal) => `plugins/example/Extra${String(ordinal).padStart(3, '0')}.jsx`
      )
      for (const file of files) {
        await writeSource(root, file, source)
      }

      const last = files.at(-1)
      const batches = []
      const coverage = await componentCoverage({
        root,
        index,
        findByComponent: (_, paths) => {
          batches.push(paths)
          return JSON.stringify({
            maxDistance: 1000,
            results: paths.map((componentPath) => ({
              componentPath: join(root, componentPath),
              matches:
                componentPath === child
                  ? entries.map(({ id }) => from(id, 1))
                  : componentPath === last
                    ? [from('story-1024', 1)]
                    : []
            }))
          })
        }
      })

      expect(batches.length).toBeGreaterThan(1)
      expect(batches.length).toBeLessThanOrEqual(3)
      expect(batches[0]).not.toContain(last)
      expect(coverage.get(child)).toEqual(new Set(entries.map(({ id }) => id)))
      expect(coverage.get(last)).toEqual(new Set(['story-1024']))
    })
  })

  it('recovers coverage by splitting a batch whose native response exceeds the buffer', async () => {
    await withCoverage([story('live')], async ({ root, index, from }) => {
      const coverage = await componentCoverage({
        root,
        index,
        findByComponent: (_, paths) => {
          if (paths.length > 1) {
            throw Object.assign(new Error('stdout maxBuffer length exceeded'), {
              code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
            })
          }
          return JSON.stringify({
            maxDistance: 1000,
            results: [{ componentPath: paths[0], matches: [from('live', 1)] }]
          })
        }
      })
      expect(coverage).toEqual(
        new Map([child, parent, uncovered, widget].map((file) => [file, new Set(['live'])]))
      )
    })
  })

  it('credits each bundled mobile story for its own route and the shared web entry, not native or type-only modules', async () => {
    const filesStory = 'config/storybook/Mobile/Files.stories.tsx'
    const notesStory = 'config/storybook/Mobile/Notes.stories.tsx'
    const stories = [
      story('files', { importPath: filesStory }),
      story('notes', { importPath: notesStory })
    ]
    await withCoverage(stories, async (fixture) => {
      const { root } = fixture
      const webRoute = 'mobile/app/h/[hostId]/files.web.tsx'
      const nativeRoute = 'mobile/app/h/[hostId]/files.tsx'
      const notesRoute = 'mobile/app/h/[hostId]/notes.tsx'
      const webProvider = 'mobile/src/PaintProvider.web.tsx'
      const nativeProvider = 'mobile/src/PaintProvider.tsx'
      const routeHelper = new URL('../mobile-web-app-route-manifest.mjs', import.meta.url).href
      for (const [file, text] of Object.entries({
        [filesStory]: 'export default { render: () => <MobilePage route="files" /> }',
        [notesStory]: 'export default { render: () => <MobilePage route="notes" /> }',
        'config/storybook/Mobile/route-data.ts':
          "export const mobileRoutePatterns = { files: '/h/[hostId]/files', notes: '/h/[hostId]/notes' }",
        [nativeRoute]: 'export default function NativeFiles() { return <main /> }',
        [webRoute]: `import { Panel } from '../../../src/Panel'
          import type { NewScreen } from '../../../src/NewScreen'
          export default function WebFiles() { return <Panel /> }
          export type RouteType = typeof NewScreen`,
        [notesRoute]: 'export default function Notes() { return <main /> }',
        [webProvider]: `import { PaintBoundary } from './PaintBoundary'
          export function PaintProvider() { return <PaintBoundary /> }`,
        [nativeProvider]: 'export function PaintProvider() { return <main /> }',
        'mobile/src/PaintBoundary.tsx': 'export function PaintBoundary() { return <div /> }',
        'mobile/src/Panel.tsx': 'export function Panel() { return <div /> }',
        'mobile/web-entry/index.tsx': `import { PaintProvider } from '../src/PaintProvider'
          import routes from './route-manifest'
          console.log(<PaintProvider />, routes)`,
        'mobile/web-entry/route-manifest.ts': 'export default {}',
        'config/scripts/mobile-web-app-route-manifest.mjs': `export * from '${routeHelper}'`,
        'config/scripts/build-mobile-web-app-bundle.mjs': `
          import { fileURLToPath } from 'node:url'
          import { join } from 'node:path'
          const absWorkingDir = fileURLToPath(new URL('../../mobile/', import.meta.url))
          export function mobileWebAppBuildOptions(routes) {
            return { absWorkingDir, entryPoints: [join(absWorkingDir, 'web-entry/index.tsx')],
              resolveExtensions: ['.web.tsx', '.tsx', '.ts'],
              bundle: true, write: false, metafile: true, jsx: 'transform',
              plugins: [{
                name: 'route-manifest',
                setup(build) {
                  build.onLoad({ filter: /route-manifest\\.ts$/ }, () => ({
                    contents: 'export default {' + routes.map(({ key, module }) =>
                      JSON.stringify(key) + ': () => import(' + JSON.stringify(module) + ')'
                    ).join(',') + '}',
                    loader: 'ts',
                    resolveDir: absWorkingDir
                  }))
                }
              }]
            }
          }`
      })) {
        await writeSource(root, file, text)
      }
      const require = createRequire(import.meta.url)
      await mkdir(join(root, 'node_modules'))
      await symlink(
        dirname(dirname(require.resolve('esbuild'))),
        join(root, 'node_modules/esbuild')
      )

      const coverage = await readCoverage(fixture, {})
      expect(coverage.get(webRoute)).toEqual(new Set(['files']))
      expect(coverage.get('mobile/src/Panel.tsx')).toEqual(new Set(['files']))
      expect(coverage.get(notesRoute)).toEqual(new Set(['notes']))
      expect(coverage.get(webProvider)).toEqual(new Set(['files', 'notes']))
      expect(coverage.get('mobile/src/PaintBoundary.tsx')).toEqual(new Set(['files', 'notes']))
      expect(coverage.get(nativeRoute)).toEqual(new Set())
      expect(coverage.get(nativeProvider)).toEqual(new Set())
      expect(coverage.get(uncovered)).toEqual(new Set())
    })
  })
})
