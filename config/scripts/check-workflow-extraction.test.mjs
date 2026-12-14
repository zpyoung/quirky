import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { runProcess } from '@quirky/process-host'
import { afterEach, expect, it } from 'vitest'

const script = join(import.meta.dirname, 'check-workflow-extraction.mjs')
const fixtures = []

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
  const leak = await check('--built')
  expect(leak.code).not.toBe(0)
  expect(leak.stderr).toContain('out/preload/bridge.js')
  expect(leak.stderr).toContain('out/renderer/menu.js')
  expect(leak.stderr).toContain('out/shared/table.js')
  expect(leak.stderr).toContain('out/mobile-web/client.js')
})
