import { existsSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { runProcess } from '@quirky/process-host'
import { z } from 'zod'
import { test } from './helpers/structured-claude-stub'
import { expect } from './helpers/quirky-app'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { buildIssuePilot } from './helpers/issue-plugin-build'
import { prepareLegacyTracker } from './helpers/legacy-tracker-profile'
import { captureIssuePanel } from './helpers/issues-pilot'
import { createSeededTestRepo } from './helpers/seeded-test-repo'

const tracker = 'quirky.issues'
const workstreams = 'quirky.workstreams'
const pipelines = 'quirky.pipelines'
const repoId = 'review-project'
const projectKey = `project:repo:${repoId}`
const present = existsSync(resolve('plugins/issues/quirky-plugin.json'))
let repository = ''
const description =
  'When I lose a wave, say in one line which kind of enemy got the most damage through, and where. If I already have this, tell me and stop. A different agent checks it, and it gets merged when the mac / checks are green.'
const waitingDescription =
  'In the waiting list, show how many days each pull request has been waiting for me and put the oldest first. The service works out the days and the web page shows them. One pull request in workday-digest-service and one in workday-digest-web, each reviewed by another agent, merge when green.'

test.skip(!present, 'Optional tracker package is absent')
test.use({
  seedTestRepo: false,
  quirkyAppExtraEnv: {
    QUIRKY_PLUGIN_PROJECT_SCOPES: JSON.stringify({
      [tracker]: [projectKey],
      [workstreams]: [projectKey],
      [pipelines]: [projectKey]
    })
  },
  profileSetup: {
    prepare: async (directory) => {
      if (!present) {
        return
      }
      await prepareLegacyTracker(directory, projectKey, 2)
      repository = createSeededTestRepo({ publishPath: false })
      for (let index = 1; index <= 10; index++) {
        const result = await runProcess({
          program: 'git',
          args: ['worktree', 'add', '--detach', join(directory, `workspace-${index}`), 'HEAD'],
          cwd: repository,
          env: process.env,
          timeoutMs: 30000
        })
        if (result.code !== 0) {
          throw new Error(result.stderr)
        }
      }
      const base = join(directory, 'authors')
      await mkdir(base)
      const file = join(directory, 'quirky-data.json')
      const profile = JSON.parse(await readFile(file, 'utf8'))
      profile.repos = [
        { id: repoId, path: repository, displayName: 'Runewright', badgeColor: 'blue', addedAt: 1 }
      ]
      profile.settings = {
        ...profile.settings,
        pluginSystemEnabled: true,
        devPluginPaths: [
          (await buildIssuePilot(base)).root,
          (await buildIssuePilot(base, 'workstreams')).root,
          (await buildIssuePilot(base, 'pipelines')).root
        ]
      }
      await writeFile(file, JSON.stringify(profile))
    }
  }
})

test('reviews readable instructions and starts two issue coordinators in the same workspace through the plugin host', async ({
  quirkyPage: page,
  claudeStub,
  registerPostElectronShutdownCleanup
}) => {
  test.setTimeout(240000)
  registerPostElectronShutdownCleanup(() => rm(repository, { recursive: true, force: true }))
  const script = join(dirname(claudeStub.launchLog), 'workstream-agent.cjs')
  await writeFile(
    script,
    `
    const { appendFileSync } = require('node:fs')
    const args = process.argv.slice(2)
    appendFileSync(${JSON.stringify(claudeStub.launchLog)}, JSON.stringify({ args }) + '\\n')
    if (args.includes('--version')) {
      console.log('2.1.310 (Claude Code)')
      process.exit(0)
    }
    process.title = 'claude'
    process.stdin.setRawMode?.(true)
    process.stdin.on('data', (data) => {
      appendFileSync(${JSON.stringify(`${claudeStub.launchLog}.input`)}, data)
      process.stdout.write('\\x1b[?25h')
    })
    process.stdin.resume()
    process.stdout.write('\\x1b]0;Claude Code ready\\x07\\x1b[?2004h\\x1b[?2031h\\x1b[2J\\x1b[HClaude Code\\r\\n❯\\u00a0\\x1b[?25h')
  `
  )
  const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`
  await writeFile(
    claudeStub.command,
    `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(script)} "$@"\n`
  )
  await page.evaluate(
    async ({ command, keys }) => {
      await window.__store!.getState().updateSettings({
        agentCmdOverrides: { claude: command },
        disabledTuiAgents: []
      })
      for (const pluginKey of keys) {
        const plugin = (await window.api.plugins.list()).find((p) => p.pluginKey === pluginKey)
        if (!plugin?.consentFingerprint) {
          throw new Error(`Missing ${pluginKey}`)
        }
        await window.api.plugins.consent({
          pluginKey,
          reviewedFingerprint: plugin.consentFingerprint,
          decision: 'approve'
        })
      }
    },
    {
      command: buildFakeAgentCommandOverride(claudeStub.command),
      keys: [tracker, workstreams, pipelines]
    }
  )
  const command = (pluginKey: string, name: string, input: Record<string, unknown> = {}) =>
    page.evaluate(
      ({ pluginKey, name, input, projectKey }) =>
        window.api.plugins.invokeCommand({
          pluginKey,
          commandId: pluginKey === 'quirky.issues' ? 'panel.action' : 'tools.dispatch',
          args:
            pluginKey === 'quirky.issues'
              ? { projectKey, name, input }
              : { method: 'call', projectKey, name, input }
        }),
      { pluginKey, name, input, projectKey }
    )
  expect(
    await command(tracker, 'update', { id: 'ARC-41', ifRevision: 7, description })
  ).toMatchObject({ ok: true })
  await page
    .locator(`[role="option"][data-worktree-id^="${repoId}::"]`)
    .first()
    .click({ timeout: 30000 })
  await page.evaluate(() => window.__store!.getState().openModal('worktree-palette'))
  const palette = page
    .getByRole('dialog')
    .filter({ has: page.getByRole('heading', { name: 'Jump to...' }) })
  await palette.getByRole('combobox').fill('Open Issues')
  await palette
    .locator('[data-value="quick-action:plugin-panel:plugin:quirky.issues/tracker"]')
    .click()
  const frame = page.frameLocator('iframe[title="Issues"]')
  const click = async (name: string | RegExp) => {
    await expect(frame.locator('main')).not.toHaveAttribute('aria-busy', 'true')
    await frame
      .getByRole('button', { name, exact: typeof name === 'string' })
      .dispatchEvent('click')
  }
  await click(/ARC-41.*Review the archive/)
  await click('Start work…')
  const dialog = frame.getByRole('dialog', { name: 'Start work on ARC-41' })
  await expect(dialog.getByRole('button', { name: 'Start', exact: true })).toBeVisible()
  await expect(dialog.getByText('Starts in Runewright', { exact: true })).toBeVisible()
  await expect(dialog.getByLabel('Prompt', { exact: true })).toHaveValue(
    new RegExp('If I already have this, tell me and stop.')
  )
  await expect(dialog.getByLabel('Start with')).toHaveCount(0)
  await expect(
    dialog.getByText('Pipelines are not offered here yet: only their first stage starts an agent.')
  ).toBeVisible()
  const workspace = dialog.getByLabel('Workspace', { exact: true })
  await expect(workspace.locator('option')).toHaveCount(12)
  expect(await workspace.locator('option').allTextContents()).toContain('workspace-10')
  await dialog.getByLabel('Find workspace').fill('not-a-workspace')
  await expect(dialog.getByRole('button', { name: 'Review start', exact: true })).toBeDisabled()
  await dialog.getByLabel('Find workspace').fill('workspace-10')
  await expect(workspace.locator('option')).toHaveCount(1)
  const selectedWorkspace = await workspace.inputValue()
  await click('Review start')
  await expect(dialog.getByText('Start a workstream in Runewright for ARC-41.')).toBeVisible()
  await expect(dialog.getByText('Workspace: workspace-10')).toBeVisible()
  await expect(dialog.locator('.prose').filter({ hasText: description })).toBeVisible()
  await expect(dialog.getByText(/"operationId":/)).not.toBeVisible()
  const cdp = await page.context().newCDPSession(page)
  try {
    await captureIssuePanel(page, cdp, 'issues-readable-workstream-review')
    await click('Close')
    await click('Reviews')
    await expect(frame.getByText('Start a workstream in Runewright for ARC-41.')).toBeVisible()
    await expect(frame.locator('.prose').filter({ hasText: description })).toBeVisible()
    await click('Approve start')
    await expect(frame.getByText('Nothing needs review.')).toBeVisible({ timeout: 30000 })
  } finally {
    await cdp.detach()
  }
  const streams = z.object({
    ok: z.literal(true),
    value: z.array(
      z.object({
        id: z.string(),
        goal: z.string(),
        tracker: z.object({ id: z.string() }),
        orchestratorSessionId: z.string().nullable(),
        members: z.array(z.object({ workspaceId: z.string(), label: z.string() }))
      })
    )
  })
  const list = async () => streams.parse(await command(workstreams, 'workstreams_list')).value
  await expect
    .poll(async () => (await list())[0]?.orchestratorSessionId, { timeout: 90000 })
    .toBeTruthy()
  const started = await list()
  expect(started).toHaveLength(1)
  expect(started[0].goal).toContain(description)
  expect(started[0].goal).toContain('Recorded before import')
  expect(started[0].tracker.id).toBe('ARC-41')
  expect(started[0].goal).toContain('Workspace: worktree:')
  expect(started[0].goal).toContain('/workspace-10')
  expect(started[0].members).toHaveLength(1)
  expect(started[0].members[0].workspaceId).not.toContain('/workspace-10')
  const received = async () => {
    const launches = await readFile(claudeStub.launchLog, 'utf8').catch(() => '')
    const args = launches
      .trim()
      .split('\n')
      .filter(Boolean)
      .flatMap((line) => z.object({ args: z.array(z.string()) }).parse(JSON.parse(line)).args)
    const input = await readFile(`${claudeStub.launchLog}.input`, 'utf8').catch(() => '')
    return `${args.join('\n')}\n${input}`.replaceAll('\r\n', '\n').replaceAll('\r', '\n')
  }
  await expect.poll(received, { timeout: 30000 }).toContain(started[0].goal)
  expect(await command(tracker, 'show', { id: 'ARC-41' })).toMatchObject({
    ok: true,
    value: { issue: { status: 'in_progress' } }
  })
  const second = z
    .object({
      ok: z.literal(true),
      value: z.object({ issue: z.object({ uid: z.string(), revision: z.number() }) })
    })
    .parse(
      await command(tracker, 'create', {
        title: 'Show how long a pull request has been waiting for me',
        description: waitingDescription,
        kind: 'task',
        status: 'todo'
      })
    ).value.issue
  const planned = z.object({ ok: z.literal(true), value: z.object({ digest: z.string() }) }).parse(
    await command(tracker, 'start.plan', {
      ...second,
      operationId: crypto.randomUUID(),
      workspace: selectedWorkspace,
      provider: workstreams
    })
  )
  expect(await command(tracker, 'start.approve', { digest: planned.value.digest })).toMatchObject({
    ok: true,
    value: { status: 'applied' }
  })
  await expect
    .poll(async () => (await list()).filter((ws) => ws.orchestratorSessionId).length, {
      timeout: 90000
    })
    .toBe(2)
  const both = await list()
  expect(both).toHaveLength(2)
  const next = both.find((ws) => ws.tracker.id !== 'ARC-41')
  expect(next).toBeDefined()
  expect(next?.goal).toContain(waitingDescription)
  expect(next?.goal).toContain('/workspace-10')
  await expect.poll(received, { timeout: 30000 }).toContain(next!.goal)
  const merged = {
    kind: 'pr',
    provider: 'github',
    number: 25,
    url: 'https://github.com/acme/runewright/pull/25',
    title: 'ARC-41 Say which enemy got the most damage through',
    state: 'merged',
    checks: 'success',
    via: 'started'
  }
  expect(await command(tracker, 'link', { id: 'ARC-41', work: merged })).toMatchObject({
    ok: true
  })
  await click(/^Issues/)
  await click(/ARC-41.*Review the archive/)
  const details = frame.getByRole('region', { name: 'Issue details' })
  // the merged PR shows in the issue's top line, where the reader looks first
  await expect(
    details
      .getByText('PR #25 merged · ARC-41 Say which enemy got the most damage through', {
        exact: true
      })
      .first()
  ).toBeVisible()
  const shot = await page.context().newCDPSession(page)
  try {
    await captureIssuePanel(page, shot, 'issues-merged-pr-link')
  } finally {
    await shot.detach()
  }
})
