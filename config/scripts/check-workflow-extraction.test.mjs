import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { runProcess } from '@quirky/process-host'
import { afterEach, expect, it } from 'vitest'
import { assessPluginPrivateAccess } from './plugin-private-access.mjs'

const script = join(import.meta.dirname, 'check-workflow-extraction.mjs')
const fixtures = []
// Keep the guard fixture's search term out of this tracked test's source.
const retiredPluginName = 'Brain' + 'storm'

afterEach(() => {
  for (const cwd of fixtures.splice(0)) {
    rmSync(cwd, { recursive: true, force: true })
  }
})

async function repository(files) {
  const cwd = mkdtempSync(join(tmpdir(), 'tracker-boundary-'))
  fixtures.push(cwd)
  const write = (path, text) => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true })
    writeFileSync(join(cwd, path), text)
  }
  write('config/plugin-projects.json', '[]')
  for (const [path, text] of Object.entries(files)) {
    write(path, text)
  }
  for (const args of [
    ['init', '-q'],
    ['add', '.']
  ]) {
    const result = await runProcess({ program: 'git', args, cwd })
    expect(result.code, result.stderr).toBe(0)
  }
  return {
    write,
    check: (...args) => runProcess({ program: process.execPath, args: [script, ...args], cwd })
  }
}

it('refuses to ship the plugin alongside the native store even if the old module is empty', async () => {
  const store = 'src/main/issues/issue-store.ts'
  const { check, write } = await repository({ [store]: '' })
  const staged = await check()
  expect(staged.code, staged.stderr).toBe(0)
  expect((await check('--without-native-issues')).stderr).toContain(store)
  write('config/plugin-projects.json', '["issues"]')
  expect((await check()).stderr).toContain(store)
})

it('blocks the old CLI in source and built output while the native store still exists', async () => {
  const { check, write } = await repository({
    'src/main/issues/issue-store.ts': '',
    'src/cli/help.ts': 'quirky issue workflow approve'
  })
  expect((await check()).stderr).toContain('src/cli/help.ts')
  write('src/cli/help.ts', 'quirky linear issue')
  expect((await check()).code).toBe(0)
  write('out/cli/index.js', 'quirky issue next --claim')
  expect((await check('--built')).stderr).toContain('out/cli/index.js')
})

it('checks host and mobile RPCs even when the plugin and its catalog entry are gone', async () => {
  const { check } = await repository({
    'src/main/runtime.ts': "dispatch('issues.workflows.runs.retry')",
    'mobile/src/client.ts': 'request("issues.comment")'
  })
  const result = await check()
  expect(result.code).not.toBe(0)
  expect(result.stderr).toContain('src/main/runtime.ts')
  expect(result.stderr).toContain('mobile/src/client.ts')
})

it('rejects empty entry points and native UI or automation reintroduced under a new path', async () => {
  const wrappers = [
    'src/main/runtime/quirky-runtime-issues.ts',
    'src/renderer/src/runtime/runtime-issue-workflows-client.ts',
    'src/renderer/src/components/right-sidebar/IssuesPanel.tsx',
    'src/renderer/src/store/slices/ui/ui-slice-issues-page-actions.ts'
  ]
  const { check } = await repository(Object.fromEntries(wrappers.map((path) => [path, ''])))
  const failure = await check()
  for (const path of wrappers) {
    expect(failure.stderr).toContain(path)
  }
  const renamed = {
    'src/main/start.ts': 'new IssueWorkflowEngine()',
    'src/renderer/src/menu.ts': 'store.openIssuesPage()',
    'mobile/src/requests.ts': "if (source.kind === 'issue-workflow') return true",
    'src/preload/bridge.ts': 'export const api = { issuesApi }'
  }
  const other = await repository(renamed)
  const result = await other.check()
  for (const path of Object.keys(renamed)) {
    expect(result.stderr).toContain(path)
  }
})

it('allows third-party trackers and checks untracked packaged outputs for local readers', async () => {
  const { check, write } = await repository({
    'src/main/github/issues.ts': 'octokit.rest.issues.get(params)',
    'src/main/gitlab/issues.ts': 'gitlab.Issues.list()',
    'src/main/jira/issues.ts': 'function JiraIssuesPanel() {}',
    'src/cli/handlers/linear-list-issues.ts': 'linear.issues.list()',
    'src/main/linear/linear-issue-listing.ts': 'readListIssuesPageForState(state)',
    'src/main/ledger/ledger-service.ts': 'ledger.list()',
    'plugins/issues/src/import.ts': "open('issues.db')"
  })
  for (const dir of [
    'cli',
    'main',
    'preload',
    'plugins',
    'shared',
    'packages',
    'renderer',
    'web',
    'mobile-web'
  ]) {
    write(join('out', dir, 'main.js'), 'const read = github.issues.get')
  }
  const clean = await check('--built')
  expect(clean.code, clean.stderr).toBe(0)
  write('out/preload/bridge.js', 'subscribe("issues:changed")')
  write('out/renderer/menu.js', 'if(key==="quirky.issues")show()')
  write('out/shared/table.js', "read('issues.db')")
  write('out/mobile-web/client.js', 'rpc("issues.decisions.list")')
  write('out/main/preview.js', retiredPluginName)
  const leak = await check('--built')
  expect(leak.code).not.toBe(0)
  expect(leak.stderr).toContain('out/preload/bridge.js')
  expect(leak.stderr).toContain('out/renderer/menu.js')
  expect(leak.stderr).toContain('out/shared/table.js')
  expect(leak.stderr).toContain('out/mobile-web/client.js')
  expect(leak.stderr).toContain('out/main/preview.js')
})

it('allows the retired plugin name only in the Storybook harness and its screenshot evidence', async () => {
  const allowedPaths = [
    `config/storybook/Plugins/${retiredPluginName}.stories.tsx`,
    'config/storybook/tsconfig.json',
    'config/ui-scoreboard.json',
    'tests/e2e/storybook-catalog.spec.ts',
    'tests/e2e/storybook-pr-review.spec.ts',
    'tests/e2e/helpers/storybook-plugin-inventory.ts'
  ]
  const rejectedPaths = [
    'src/main/preview.ts',
    'config/storybook-extra/preview.ts',
    'config/ui-scoreboard-extra.json',
    'tests/e2e/storybook-catalog-extra.spec.ts',
    'tests/e2e/storybook-pr-review-extra.spec.ts',
    'tests/e2e/helpers/storybook-plugin-inventory-extra.ts'
  ]
  const rejectedName = `src/main/${retiredPluginName.toLowerCase()}.ts`
  const allowedFiles = Object.fromEntries(allowedPaths.map((file) => [file, retiredPluginName]))
  const { check } = await repository({ ...allowedFiles, [rejectedName]: '' })
  const nameLeak = await check()
  expect(nameLeak.stderr).toContain(`Native feature dependency in ${rejectedName}`)
  for (const path of allowedPaths) {
    expect(nameLeak.stderr).not.toContain(path)
  }

  const fixture = await repository({
    ...allowedFiles,
    ...Object.fromEntries(rejectedPaths.map((file) => [file, '']))
  })
  const clean = await fixture.check()
  expect(clean.code, clean.stderr).toBe(0)
  for (const path of rejectedPaths) {
    fixture.write(path, retiredPluginName)
  }
  const contentLeak = await fixture.check()
  for (const path of rejectedPaths) {
    expect(contentLeak.stderr).toContain(path)
  }
  for (const path of allowedPaths) {
    expect(contentLeak.stderr).not.toContain(path)
  }
})

const pluginPackage = (id, files) => ({
  [`plugins/${id}/quirky-plugin.json`]: JSON.stringify({
    id,
    capabilities: [{ kind: 'profile:own' }]
  }),
  ...files
})
const twoPlugins = {
  ...pluginPackage('issues', {
    'plugins/issues/src/profile.ts': "open(join(directory, 'records.db'))"
  }),
  ...pluginPackage('pipelines', {
    'plugins/pipelines/src/runs.ts': "open(join(directory, 'pipelines.db'))"
  })
}

it.each([
  [
    'another plugin',
    'plugins/issues/src/start.ts',
    "import type { Run } from '../../pipelines/src/runs'"
  ],
  [
    "a plugin's test",
    'plugins/issues/src/start.test.ts',
    "vi.mock(import('../../pipelines/src/runs'))"
  ],
  ['the host', 'src/main/runs.ts', "export { runs } from '../../plugins/pipelines/src/runs'"],
  ['the phone', 'mobile/src/runs.ts', "require('../../plugins/pipelines/src/runs')"],
  [
    'a production preview module',
    'src/renderer/src/storybook/preview.ts',
    "import type { Run } from '../../../../plugins/pipelines/src/runs'"
  ],
  [
    'a lookalike config directory',
    'config/storybook-extra/preview.ts',
    "import type { Run } from '../../plugins/pipelines/src/runs'"
  ]
])('refuses an import of plugin source from %s', async (_consumer, file, text) => {
  const { check } = await repository({ ...twoPlugins, [file]: text })
  const refused = await check()
  expect(refused.code).not.toBe(0)
  expect(refused.stderr).toContain(`${file}: plugins/pipelines is private`)
})

it.each([
  ['a plugin', 'plugins/issues/src/start.ts', '../../../src/shared/manifest'],
  ['an example', 'examples/plugins/usage/src/worker.ts', '../../../../src/shared/manifest']
])('refuses an import of host source from %s', async (_consumer, file, specifier) => {
  const { check } = await repository({
    ...twoPlugins,
    [file]: `import type { Manifest } from '${specifier}'`
  })
  const refused = await check()
  expect(refused.code).not.toBe(0)
  expect(refused.stderr).toContain(`${file}: src is private`)
})

it.each([
  ['its file', 'src/main/usage.ts', "open(join(profile, 'pipelines.db'))"],
  [
    'its folder',
    'examples/plugins/usage/src/worker.ts',
    "readdir(join(profile, 'plugin-data', 'quirky.pipelines'))"
  ],
  [
    'a neighbouring folder',
    'plugins/issues/src/usage.ts',
    'readdir(`${directory}/../quirky.pipelines`)'
  ]
])('refuses a read of a private store by %s', async (_way, file, text) => {
  const { check } = await repository({ ...twoPlugins, [file]: text })
  const refused = await check()
  expect(refused.code).not.toBe(0)
  expect(refused.stderr).toContain(`${file}: the pipelines store is private`)
})

it('allows the SDK, versioned requests, a plugin on its own files and host integration tests', async () => {
  const { check } = await repository({
    ...twoPlugins,
    'plugins/issues/src/start.ts': `import { definePlugin } from '@quirky/plugin-sdk'
      import { records } from './profile'
      context.requests.send({ pluginKey: 'quirky.pipelines', name: 'runs.start', version: 1 })`,
    'src/main/runs.test.ts': `import { runs } from '../../plugins/pipelines/src/runs'
      open('pipelines.db')`
  })
  const allowed = await check()
  expect(allowed.code, allowed.stderr).toBe(0)
})

it('allows a Storybook preview to import a plugin directly but not to read its private store', async () => {
  const file = 'config/storybook/Plugins/pipelines.stories.tsx'
  const preview = `import type { Run } from '../../../plugins/pipelines/src/runs'
    import panel from '../../../plugins/pipelines/src/panel.html?raw'`
  const { check, write } = await repository({ ...twoPlugins, [file]: preview })
  const allowed = await check()
  expect(allowed.code, allowed.stderr).toBe(0)

  write(file, `${preview}\nopen(join(profile, 'pipelines.db'))`)
  const refused = await check()
  expect(refused.code).not.toBe(0)
  expect(refused.stderr).toContain(`${file}: the pipelines store is private`)
})

it('makes a plugin with private storage name its store', async () => {
  const { check, write } = await repository({
    ...twoPlugins,
    ...pluginPackage('notes', { 'plugins/notes/src/store.ts': "open('notes.db')" })
  })
  expect((await check()).stderr).toContain('plugins/notes: name its private store')
  write('plugins/pipelines/src/runs.ts', "open(join(directory, 'runs.db'))")
  expect((await check()).stderr).toContain(
    'plugins/pipelines: PLUGIN_STORES names pipelines.db, which it never opens'
  )
})

it('scopes an exception to one file and plugin, and drops it with the access it excuses', () => {
  const file = 'src/main/import.ts'
  const read = "open('pipelines.db')"
  const exception = { file, plugin: 'pipelines', reason: 'Old rows', until: 'runs.import@1' }
  const assess = (files, exceptions) =>
    assessPluginPrivateAccess(new Map(Object.entries(files)), new Map(), { exceptions })
  expect(assess({ [file]: read }, [exception])).toEqual([])
  expect(assess({ [file]: read, 'src/main/other.ts': read }, [exception])).toEqual([
    'src/main/other.ts: the pipelines store is private; use its versioned requests'
  ])
  expect(assess({ [file]: '' }, [exception])).toEqual([
    `${file}: remove the unused pipelines exception`
  ])
  expect(assess({ [file]: read }, [{ ...exception, until: '' }])).toEqual([
    `${file}: the pipelines exception needs a reason and an end`
  ])
})
