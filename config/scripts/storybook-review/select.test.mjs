import { describe, expect, it } from 'vitest'
import { selectStories } from './select.mjs'

function story(id, importPath, { title = 'UI/Button', name = id, type = 'story' } = {}) {
  return { id, importPath, title, name, type }
}

function index(...entries) {
  return { v: 5, entries: Object.fromEntries(entries.map((entry) => [entry.id, entry])) }
}

function status(entry, value, importPath = entry.importPath) {
  return {
    storyId: entry.id,
    statusValue: `status-value:${value}`,
    importPath,
    title: entry.title,
    name: entry.name
  }
}

function selected({ id, title, name }, status) {
  return { id, title, name, status }
}

const buttonPath = './config/storybook/button.stories.tsx'
const primary = story('button--primary', buttonPath, { name: 'Primary' })
const secondary = story('button--secondary', buttonPath, { name: 'Secondary' })
const input = story('input--basic', './config/storybook/input.stories.tsx', { title: 'UI/Input' })

describe('selectStories', () => {
  it('returns nothing when no live story was changed', () => {
    expect(
      selectStories({ changes: null, headIndex: index(primary), baseIndex: null, files: [] })
    ).toEqual([])
  })

  it('uses the authored snapshot for both revisions when a play leaves the named state', () => {
    const tagged = { ...primary, tags: ['play-fn', 'snapshot-initial'] }
    const results = selectStories({
      changes: null,
      headIndex: index(tagged, secondary),
      baseIndex: index(primary, secondary),
      files: [buttonPath]
    })
    expect(results).toEqual([
      { ...selected(primary, 'modified'), snapshotInitial: true },
      selected(secondary, 'modified')
    ])
  })

  it('uses native Storybook JSON statuses and live index metadata without duplicates', () => {
    const docs = story('button--docs', buttonPath, { type: 'docs' })
    const test = { ...story('button--unit', buttonPath), subtype: 'test' }
    const baseTest = { ...story('button--old-unit', buttonPath), subtype: 'test' }
    const collection = story('collection--button', './config/storybook/collections/issues.json')
    const stale = story('button--stale', buttonPath)
    const staleInput = status(input, 'modified', './storybook/missing.stories.tsx')
    expect(
      selectStories({
        changes: {
          stories: [
            status(primary, 'affected'),
            { ...status(primary, 'modified', './storybook/button.stories.tsx'), name: 'Old label' },
            status(secondary, 'new'),
            status(input, 'affected'),
            staleInput,
            status(docs, 'modified'),
            status(test, 'modified'),
            status(collection, 'modified'),
            status(stale, 'modified')
          ]
        },
        headIndex: index(primary, secondary, input, docs, test, collection),
        baseIndex: index(primary, input, baseTest),
        files: []
      })
    ).toEqual([
      selected(secondary, 'new'),
      selected(primary, 'modified'),
      selected(input, 'related')
    ])
  })

  it('detects a newly added export and a removed export in an existing story file', () => {
    const removed = story('button--old', buttonPath)
    expect(
      selectStories({
        changes: { stories: [] },
        headIndex: index(primary, secondary, input),
        baseIndex: index(primary, removed, input),
        files: ['config/storybook/button.stories.tsx']
      })
    ).toEqual([
      selected(secondary, 'new'),
      selected(primary, 'modified'),
      selected(removed, 'removed')
    ])
  })

  it('keeps a moved ID modified and reports deleted IDs using base metadata', () => {
    const moved = { ...primary, importPath: './config/storybook/new-button.stories.tsx' }
    expect(
      selectStories({
        changes: null,
        headIndex: index(moved),
        baseIndex: index(primary, input),
        files: [
          'config/storybook/button.stories.tsx',
          'config/storybook/new-button.stories.tsx',
          'config/storybook/input.stories.tsx'
        ]
      })
    ).toEqual([selected(moved, 'modified'), selected(input, 'removed')])
  })

  it('uses native new evidence for a directly changed file without treating a missing baseline as an empty index', () => {
    expect(
      selectStories({
        changes: { stories: [status(primary, 'new'), status(input, 'new')] },
        headIndex: index(primary, secondary, input),
        baseIndex: null,
        files: ['storybook/button.stories.tsx']
      })
    ).toEqual([selected(primary, 'new'), selected(secondary, 'modified')])
  })

  it('selects all stories as related for global config changes, in title and name order', () => {
    expect(
      selectStories({
        changes: null,
        headIndex: index(input, secondary, primary),
        baseIndex: index(input, secondary, primary),
        files: ['config/storybook/preview.css']
      })
    ).toEqual([
      selected(primary, 'related'),
      selected(secondary, 'related'),
      selected(input, 'related')
    ])
  })

  it('includes the preview wrapper and browser host in global preview impact', () => {
    for (const file of ['renderer-preview.tsx', 'preview-host.ts']) {
      expect(
        selectStories({
          changes: null,
          headIndex: index(primary, input),
          baseIndex: index(primary, input),
          files: [`config/storybook/${file}`]
        })
      ).toEqual([selected(primary, 'related'), selected(input, 'related')])
    }
  })

  it('selects bundle-wide changes for mobile stories, but ignores test-only mobile files', () => {
    const mobile = story('mobile-shell--default', './config/storybook/Mobile/Shell.stories.tsx')
    const catalog = index(primary, mobile)
    const options = { changes: null, headIndex: catalog, baseIndex: catalog }
    for (const file of [
      'mobile/web-entry/route-manifest.ts',
      'config/storybook/Mobile/shell-bridge.ts',
      'config/scripts/build-storybook-mobile-shell.mjs',
      'config/scripts/mobile-web-app-route-manifest.mjs',
      'config/scripts/mobile-web-language-catalog.mjs'
    ]) {
      expect(selectStories({ ...options, files: [file] }), file).toEqual([
        selected(mobile, 'related')
      ])
    }
    for (const file of [
      'mobile/render-check/RenderHarness.tsx',
      'mobile/rpc-foundation/RpcHarness.tsx',
      'mobile/scripts/InspectRoutes.tsx',
      'mobile/app/_layout.tsx',
      'mobile/src/theme/colors.ts',
      'mobile/web-entry/__fixtures__/Route.tsx',
      'mobile/package.json',
      'mobile/babel.config.js',
      'mobile/metro.config.js',
      'mobile/pnpm-workspace.yaml',
      'mobile/pnpm-lock.yaml',
      'config/scripts/build-mobile-web.mjs',
      'config/scripts/mobile-web-app-chunk-budget.mjs',
      'config/scripts/mobile-web-app-route-manifest.test.mjs'
    ]) {
      expect(selectStories({ ...options, files: [file] }), file).toEqual([])
    }
    expect(
      selectStories({
        ...options,
        changes: { stories: [status(mobile, 'affected')] },
        files: ['mobile/src/home/Home.test.tsx']
      })
    ).toEqual([])
  })

  it('limits plugin UI fallback to the owning plugin stories', () => {
    const host = story(
      'project-resources-host--default',
      './config/storybook/Plugins/ProjectResources-host.stories.tsx'
    )
    const panel = story('pipelines--default', './config/storybook/Plugins/Pipelines.stories.tsx')
    const catalog = index(primary, host, panel)
    for (const file of [
      'plugins/project-resources/src/ui/view.css',
      'plugins/project-resources/src/scope-options.ts'
    ]) {
      expect(
        selectStories({ changes: null, headIndex: catalog, baseIndex: catalog, files: [file] }),
        file
      ).toEqual([selected(host, 'related')])
    }
  })

  it('reviews alignment-affected stories as related without upgrading a test subtype', () => {
    const test = { ...story('button--unit', buttonPath), subtype: 'test' }
    const catalog = index(primary, input, test)
    expect(
      selectStories({
        changes: null,
        headIndex: catalog,
        baseIndex: catalog,
        files: ['src/renderer/src/components/ui/button.tsx'],
        affectedFiles: ['config/storybook/button.stories.tsx']
      })
    ).toEqual([selected(primary, 'related')])
  })

  it('preserves the initial capture policy of a removed story', () => {
    const removed = { ...secondary, tags: ['snapshot-initial'] }
    expect(
      selectStories({
        changes: null,
        headIndex: index(primary),
        baseIndex: index(primary, removed),
        files: []
      })
    ).toEqual([{ ...selected(removed, 'removed'), snapshotInitial: true }])
  })

  it('keeps a prototype tag edit local to its story file', () => {
    const catalog = index(primary, input)
    expect(
      selectStories({
        changes: null,
        headIndex: index({ ...primary, tags: ['prototype'] }, input),
        baseIndex: catalog,
        files: ['config/storybook/button.stories.tsx']
      })
    ).toEqual([selected(primary, 'modified')])
  })

  it('keeps global impact separate from direct changes and ignores collection edits', () => {
    const options = {
      changes: { stories: [status(primary, 'affected')] },
      headIndex: index(primary, input),
      baseIndex: index(primary, input)
    }
    expect(
      selectStories({ ...options, files: ['config/storybook/collections/issues.json'] })
    ).toEqual([selected(primary, 'related')])
    expect(
      selectStories({
        ...options,
        files: ['config/storybook/environment.ts', 'config/storybook/button.stories.tsx']
      })
    ).toEqual([selected(primary, 'modified'), selected(input, 'related')])
  })
})
