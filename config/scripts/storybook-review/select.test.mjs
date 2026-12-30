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
