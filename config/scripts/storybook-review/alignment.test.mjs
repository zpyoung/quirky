import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'vitest'
import { checkAlignment } from './alignment.mjs'

const component = (name) => `src/renderer/src/components/${name}.tsx`
const storyFile = (name) => `config/storybook/${name}.stories.tsx`
const exceptionsFile = 'config/storybook/coverage-exceptions.json'

function story(name, extra = {}) {
  return {
    id: `${name.replaceAll('/', '-').toLowerCase()}--default`,
    type: 'story',
    title: name,
    name: 'Default',
    importPath: `./${storyFile(name)}`,
    ...extra
  }
}

const storyIndex = (stories = []) => ({
  entries: Object.fromEntries(stories.map((entry) => [entry.id, entry]))
})

async function compare(t, { head, base, files, selected = [] }) {
  const root = await mkdtemp(join(tmpdir(), 'storybook-alignment-'))
  t.onTestFinished(() => rm(root, { recursive: true, force: true }))
  const baseRoot = base ? join(root, 'baseline') : null
  for (const [checkout, revision] of [
    [root, head],
    [baseRoot, base]
  ]) {
    if (revision?.exceptions !== undefined) {
      const file = join(checkout, exceptionsFile)
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, JSON.stringify(revision.exceptions))
    }
  }
  const componentsByRoot = new Map([
    [root, head.components ?? []],
    [baseRoot, base?.components ?? []]
  ])
  return checkAlignment(
    {
      root,
      baseRoot,
      headIndex: storyIndex(head.stories),
      baseIndex: base ? storyIndex(base.stories) : null,
      files,
      selected
    },
    {
      coverage: async ({ root: checkout, paths, dependencies }) => {
        const components = new Map(
          componentsByRoot.get(checkout).map(([path, ...ids]) => [path, new Set(ids)])
        )
        for (const path of paths) {
          dependencies.set(path, components.get(path) ?? new Set())
        }
        return components
      }
    }
  )
}

test('fails story-only loss of the last live story, but not removal of its production module', async (t) => {
  const lost = component('Lost')
  const deleted = component('Deleted')
  const lostStory = story('Lost')
  const deletedStory = story('Deleted')
  const prototype = story('Prototype', { tags: ['prototype'] })
  const result = await compare(t, {
    base: {
      components: [
        [lost, lostStory.id],
        [deleted, deletedStory.id]
      ],
      stories: [lostStory, deletedStory, prototype]
    },
    head: { components: [[lost]], stories: [prototype] },
    files: [storyFile('Lost'), deleted, storyFile('Deleted'), storyFile('Prototype')]
  })
  assert.equal(result.failures.length, 1)
  assert.match(result.failures[0], /Lost\.tsx.*last live story/)
  assert.deepEqual(result.storyFiles, [])
})

test('checks new paths after a rename without failing unrelated or modified existing gaps', async (t) => {
  const old = component('Old')
  const moved = component('Moved')
  const existing = component('Existing')
  const oldStory = story('Old')
  const result = await compare(t, {
    base: { components: [[old, oldStory.id], [existing]], stories: [oldStory] },
    head: { components: [[moved], [existing]] },
    files: [old, moved, existing, storyFile('Old')]
  })
  assert.equal(result.failures.length, 1)
  assert.match(result.failures[0], /Moved\.tsx.*no live story/)
})

test('without a Storybook baseline, only checks uncovered modules changed in the PR', async (t) => {
  const changed = component('Changed')
  const existing = component('Existing')
  const result = await compare(t, {
    head: { components: [[existing], [changed]] },
    files: [changed]
  })
  assert.equal(result.failures.length, 1)
  assert.match(result.failures[0], /Changed\.tsx/)
})

test('an exact exception with a reason suppresses its regression but not a neighboring gap', async (t) => {
  const excepted = component('Excepted')
  const neighbor = component('ExceptedNeighbor')
  const result = await compare(t, {
    base: {},
    head: {
      components: [[neighbor], [excepted]],
      exceptions: [{ path: excepted, reason: 'Only mounts inside the native titlebar.' }]
    },
    files: [neighbor, excepted]
  })
  assert.equal(result.failures.length, 1)
  assert.match(result.failures[0], /ExceptedNeighbor\.tsx/)
  assert.match(result.summary, /Only mounts inside the native titlebar\./)
})

test('removing an exception requires covering or deleting the waived module', async (t) => {
  const kept = component('Kept')
  const fixed = component('Fixed')
  const removed = component('Removed')
  const fixedStory = story('Fixed')
  const result = await compare(t, {
    base: {
      components: [[kept], [fixed], [removed]],
      exceptions: [kept, fixed, removed].map((path) => ({ path, reason: 'Native view' }))
    },
    head: { components: [[kept], [fixed, fixedStory.id]], stories: [fixedStory] },
    files: [exceptionsFile, removed, storyFile('Fixed')]
  })
  assert.equal(result.failures.length, 1)
  assert.match(result.failures[0], /Kept\.tsx.*no live story/)
})

test('rejects stale exceptions and malformed exception entries', async (t) => {
  const covered = component('Covered')
  const coveredStory = story('Covered')
  const result = await compare(t, {
    head: {
      components: [[covered, coveredStory.id]],
      stories: [coveredStory],
      exceptions: [
        { path: covered, reason: 'Was unavailable.' },
        { path: component('Gone'), reason: 'Was removed.' }
      ]
    },
    files: []
  })
  assert.equal(result.failures.length, 2)
  assert.match(result.failures[0], /Covered\.tsx.*stale/)
  assert.match(result.failures[1], /Gone\.tsx.*stale/)

  for (const exception of [
    { path: component('*'), reason: 'Skip all' },
    { path: covered, reason: ' ' }
  ]) {
    await assert.rejects(
      compare(t, { head: { exceptions: [exception] }, files: [] }),
      /coverage-exceptions\.json/
    )
  }
})

test('returns unique, sorted live paths from selection, dependency hits and moved story files', async (t) => {
  const leaf = component('Leaf')
  const other = component('Other')
  const z = story('Z')
  const a = story('A', { id: 'old--default', title: '<img src=x>', name: 'Small [preview]' })
  const testOnly = story('TestOnly', { subtype: 'test' })
  const old = story('Old')
  const result = await compare(t, {
    base: {
      components: [
        [leaf, z.id],
        [other, old.id]
      ],
      stories: [old, z]
    },
    head: {
      components: [
        [leaf, z.id],
        [other, a.id]
      ],
      stories: [z, testOnly, a]
    },
    files: [leaf, storyFile('TestOnly'), storyFile('Old')],
    selected: [
      { id: a.id, status: 'modified' },
      { id: old.id, status: 'removed' }
    ]
  })
  assert.deepEqual(result.failures, [])
  assert.deepEqual(result.storyFiles, [storyFile('A'), storyFile('Z')])
  assert.doesNotMatch(result.summary, /<img/)
  assert.match(result.summary, /Small /)
  assert.match(result.summary, /config\/storybook\/A\.stories\.tsx/)
})

test('picks the surviving story from a baseline dependency on a deleted module', async (t) => {
  const former = component('Former')
  const survivor = story('Survivor')
  const result = await compare(t, {
    base: { components: [[former, survivor.id]], stories: [survivor] },
    head: { stories: [survivor] },
    files: [former]
  })
  assert.deepEqual(result.failures, [])
  assert.deepEqual(result.storyFiles, [storyFile('Survivor')])
})

test('shared renderer CSS sweeps live stories while empty changes select no files', async (t) => {
  const current = {
    stories: [story('Z'), story('A'), story('TestOnly', { subtype: 'test' })]
  }
  const affected = await compare(t, {
    head: current,
    base: current,
    files: ['src/renderer/src/assets/terminal.css']
  })
  assert.deepEqual(affected.storyFiles, [storyFile('A'), storyFile('Z')])
  const empty = await compare(t, { head: current, base: current, files: [] })
  assert.deepEqual(empty.storyFiles, [])
})

test('runs only the matching bundled mobile and sandbox stories for unresolved UI inputs', async (t) => {
  const current = {
    stories: ['Mobile/Files', 'Plugins/Workstreams-host', 'Plugins/Pipelines', 'Desktop'].map(
      (name) => story(name)
    )
  }
  const result = await compare(t, {
    head: current,
    base: current,
    files: ['mobile/app/files.tsx', 'plugins/workstreams/src/ui/unindexed.css']
  })
  assert.deepEqual(result.storyFiles, [
    storyFile('Mobile/Files'),
    storyFile('Plugins/Workstreams-host')
  ])
  const nonVisual = await compare(t, {
    head: current,
    base: current,
    files: ['mobile/README.md', 'mobile/app/files.test.tsx']
  })
  assert.deepEqual(nonVisual.storyFiles, [])
})

test('selects mobile builders and external sandbox label inputs without unrelated panels', async (t) => {
  const current = {
    stories: ['Mobile/Files', 'Plugins/ProjectResources', 'Plugins/Pipelines'].map((name) =>
      story(name)
    )
  }
  const result = await compare(t, {
    head: current,
    base: current,
    files: [
      'config/scripts/build-storybook-mobile-shell.mjs',
      'plugins/project-resources/src/scope-options.ts'
    ]
  })
  assert.deepEqual(result.storyFiles, [
    storyFile('Mobile/Files'),
    storyFile('Plugins/ProjectResources')
  ])
})

test('rejects malformed indexes and changed paths before making a partial selection', async (t) => {
  await assert.rejects(
    compare(t, {
      head: {
        stories: [story('Bad', { importPath: './config/storybook/../Bad.stories.tsx' })]
      },
      files: []
    }),
    /Invalid live story importPath/
  )
  await assert.rejects(
    compare(t, { head: {}, files: ['../outside'] }),
    /repository-relative changed paths/
  )
})
