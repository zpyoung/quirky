import type { Page } from '@stablyai/playwright-test'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import { mobilePluginPanelFrameSchema } from '../../src/shared/plugins/mobile-plugin-panel-wire'
import { withTracker } from './helpers/issue-plugin-host'
import type { HeadlessPairedRuntimeHost } from './helpers/headless-paired-runtime-host'
import { openMobilePanelView } from './helpers/mobile-panel-view'
import { pairMobileClient } from './helpers/paired-mobile-client'
import { launchPairedElectronClient } from './helpers/paired-electron-client'
import { test, expect } from './helpers/quirky-app'
import type { AppStore } from './helpers/runtime-types'

const pluginKey = 'quirky.issues'
const projectKey = 'folder:archive'
test.skip(
  !existsSync(resolve('plugins/issues/quirky-plugin.json')),
  'Optional tracker package is absent'
)

// The isolated runtime owns its device registry. Grant only the already-paired
// subject in this disposable profile. No device credentials enter assertions.
async function initialDeviceGrant(host: HeadlessPairedRuntimeHost, keys: string[]) {
  const entries = z
    .array(z.object({ deviceId: z.string() }))
    .parse(JSON.parse(await readFile(join(host.userDataDir, 'quirky-devices.json'), 'utf8')))
  expect(entries.length).toBe(1)
  return { [entries[0].deviceId]: { [pluginKey]: keys } }
}

async function setDeviceProjects(host: HeadlessPairedRuntimeHost, keys: string[]) {
  // A restarted server can also have an unclaimed pairing offer. Revoke all
  // access without choosing a new device from that later registry.
  const value = JSON.stringify(keys.length ? await initialDeviceGrant(host, keys) : {})
  host.env.QUIRKY_PLUGIN_DEVICE_SCOPES = value
  await host.app.evaluate((_, grants) => {
    process.env.QUIRKY_PLUGIN_DEVICE_SCOPES = grants
  }, value)
}

async function capture(page: Page, filename: string) {
  const cdp = await page.context().newCDPSession(page)
  try {
    const dir = test.info().outputPath('appearance-screenshots')
    await mkdir(dir, { recursive: true })
    await cdp.send('Page.captureScreenshot', { format: 'png' })
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    await writeFile(join(dir, filename), Buffer.from(data, 'base64'))
  } finally {
    await cdp.detach()
  }
}

const envelope = z.object({
  outcome: z.object({ ok: z.literal(true), value: z.object({ result: z.unknown() }) })
})
const ok = z.object({ ok: z.literal(true), value: z.unknown() })
const claimed = z.object({ issue: z.object({ id: z.string() }).nullable() })

test('a paired phone reviews a rule proposed by an agent without granting profile access', async () => {
  test.setTimeout(180000)
  await withTracker('mobile', async (host, generation) => {
    const phone = pairMobileClient(host.offer)
    try {
      const socket = await phone.openSocket()
      const request = async (method: string, params: unknown) => {
        const id = randomUUID()
        socket.send(id, method, params)
        const frame = () => socket.frames.find((f) => f.id === id)
        await expect
          .poll(frame, { timeout: 15000, intervals: [10, 30, 100] })
          .toMatchObject({ ok: true })
        return frame()?.result
      }
      expect(await request('plugins.mobile.catalog', {})).toContainEqual(
        expect.objectContaining({ pluginKey, id: 'tracker' })
      )
      const handle = randomUUID()
      const ready = mobilePluginPanelFrameSchema.parse(
        await request('plugins.mobile.panelOpen', { handle, pluginKey, panelId: 'tracker' })
      )
      if (ready.type !== 'ready') {
        throw new Error('Tracker panel did not open')
      }
      const call = (id: string, args: unknown) =>
        request('plugins.mobile.panelAction', {
          handle,
          sessionToken: ready.sessionToken,
          action: 'commands.invoke',
          params: { id, args }
        })
      const action = (name: string, input: unknown = {}, key = projectKey) =>
        call('panel.action', { projectKey: key, name, input })
      const use = async (name: string, input: unknown = {}) => {
        const response = await action(name, input)
        expect(response, JSON.stringify(response)).toMatchObject({
          outcome: { ok: true, value: { result: { ok: true } } }
        })
        return ok.parse(envelope.parse(response).outcome.value.result).value
      }
      const agent = async (name: string, input: unknown = {}) =>
        ok.parse(
          (
            await host.client.call('plugins.tools', {
              pluginKey,
              generation,
              request: { method: 'call', name, projectKey, input }
            })
          ).result
        ).value
      const denied = { outcome: { ok: false } }
      expect(await call('panel.projects', {})).toMatchObject(denied)
      await setDeviceProjects(host, [projectKey])
      expect(envelope.parse(await call('panel.projects', {})).outcome.value.result).toMatchObject({
        owner: false,
        reviewer: true,
        ready: true,
        projects: [{ key: projectKey }]
      })
      expect(await action('inbox', {}, 'folder:private')).toMatchObject(denied)
      expect(await action('recovery.list')).toMatchObject(denied)
      expect(await action('approval.list')).toMatchObject(denied)
      expect(await call('setup', {})).toMatchObject(denied)
      const id = 'ARC-1'
      const input = { kind: 'bug', title: 'Keep selected file after reconnecting', status: 'todo' }
      expect(await use('create', input)).toMatchObject({
        issue: { id, filedBy: { kind: 'human' } }
      })
      expect(await agent('create', input)).toMatchObject({
        kind: 'duplicates',
        matches: [{ issue: { id } }]
      })
      await use('comment', { id, body: 'Reproduced on phone' })
      const work = { kind: 'external', provider: 'sample', reference: 'result/42' }
      await use('link', { id, work })
      expect(await agent('show', { id })).toMatchObject({
        issue: { linkedWork: [work] },
        activity: expect.arrayContaining([expect.objectContaining({ body: 'Reproduced on phone' })])
      })
      await agent('update', { id, status: 'canceled', cancelReason: 'already_fixed' })
      const triage = z
        .object({ changedByAgents: z.array(z.object({ activity: z.object({ id: z.string() }) })) })
        .parse(await use('triage'))
      expect(triage.changedByAgents).toHaveLength(1)
      expect(
        await use('undo', { activityId: triage.changedByAgents[0].activity.id })
      ).toMatchObject({ issue: { status: 'todo' } })
      const claims = await Promise.all([use('claim'), agent('claim')])
      expect(claims.flatMap((c) => claimed.parse(c).issue?.id ?? [])).toEqual([id])
      await use('decision.create', { title: 'Keep selection', relatedIssueIds: [id] })
      await use('decision.create', { title: 'Save selection per workspace' })
      expect(
        await use('decision.update', { id: 'ARC-D1', status: 'superseded', supersededBy: 'ARC-D2' })
      ).toMatchObject({ decision: { supersededBy: 'ARC-D2' } })
      expect(await use('workflow.runs.list')).toMatchObject({ runs: [] })
      const otherProject = 'folder:private'
      const workflow = 'annotate'
      const yaml = `id: annotate
name: Flag new bugs
claims_issue: false
approval: ask
max_active: 1
trigger:
  type: issue
  match: { kind: [bug] }
  accept_automation_filed: false
start: tell
steps:
  tell:
    notify: { to: [desktop], text: "Investigate" }
    next: end
`
      await agent('workflow_save', { workflow, yaml, ifRevision: 0 })
      expect(await agent('workflow_set_enabled', { workflow, enabled: true })).toMatchObject({
        status: 'proposed',
        proposedRev: 2
      })
      const review = { workflow, rev: 2, decision: 'accept', contentHash: '0'.repeat(64) }
      expect(await action('workflow.review', review, otherProject)).toMatchObject(denied)
      expect(
        envelope.parse(await action('workflow.review', review)).outcome.value.result
      ).toMatchObject({ ok: false, code: 'conflict' })
      expect(await action('workflow.runs.dismiss', { runId: 'missing' })).toMatchObject(denied)
      await setDeviceProjects(host, [projectKey, otherProject])
      const page = await openMobilePanelView(host.app, request, handle, ready, 'Issues')
      try {
        const panel = page.frameLocator('iframe[title="Issues"]')
        const click = async (name: string | RegExp) => {
          const button = panel.getByRole('button', { name, exact: typeof name === 'string' })
          await expect(button).toBeEnabled({ timeout: 15000 })
          await expect(panel.locator('main')).not.toHaveAttribute('aria-busy', 'true')
          await button.dispatchEvent('click')
        }
        const scope = panel.getByRole('combobox', { name: 'Project or folder' })
        const create = panel.getByRole('button', { name: 'New issue' })
        const choose = panel.getByRole('heading', { name: 'Choose a project or folder' })
        await expect(choose).toBeVisible()
        await expect(scope).toHaveValue('')
        await expect(create).toBeDisabled()
        await panel.locator('main').dispatchEvent('keydown', { key: 'n' })
        await expect(choose).toBeVisible()
        await expect(panel.getByText(/Keep selected file/)).toHaveCount(0)
        await capture(page, 'issues-project-selection.png')
        await scope.selectOption(projectKey)
        await click('Workflows (1)')
        await click('Flag new bugs')
        await expect(panel.getByRole('button', { name: 'Save rule' })).toHaveCount(0)
        const warning = panel.getByText('Accepting this revision also enables the rule.')
        await expect(warning).toBeVisible()
        await expect(
          panel.getByRole('group', { name: 'Changes', exact: true }).getByText(/Investigate/)
        ).toBeVisible()
        await warning.scrollIntoViewIfNeeded()
        await capture(page, 'issues-mobile-review.png')
        await click('Accept revision')
        await expect(warning).toHaveCount(0)
        expect(await agent('workflow_get', { workflow })).toMatchObject({
          workflow: { enabled: true, liveRev: 2 }
        })
        await click(/^Issues/)
        await click(/ARC-1.*Keep selected file/)
        await expect(panel.getByRole('button', { name: 'Reviews' })).toHaveCount(0)
        await expect(panel.getByText('Reproduced on phone')).toBeVisible()
        const body = 'Verified after reconnecting'
        await panel.getByLabel('Comment', { exact: true }).fill(body)
        await click('Add comment')
        await expect(panel.getByText(body, { exact: true })).toBeVisible()
        await expect(panel.getByLabel('Comment', { exact: true })).toHaveValue('')
        expect(await agent('show', { id })).toMatchObject({
          activity: expect.arrayContaining([expect.objectContaining({ body })])
        })
        expect(
          await panel.locator('html').evaluate((root) => root.scrollWidth <= root.clientWidth)
        ).toBe(true)
        await capture(page, 'issues-mobile.png')
        await panel.getByLabel('Comment', { exact: true }).fill('Unsent before revocation')
        await setDeviceProjects(host, [otherProject])
        await click('Refresh')
        await expect(choose).toBeVisible()
        await expect(panel.getByText(/previous selection is no longer available/)).toBeVisible()
        await expect(scope).toHaveValue('')
        await expect(create).toBeDisabled()
        await expect(panel.getByText(body)).toHaveCount(0)
        await expect(scope.locator('option')).toHaveCount(2)
        await expect(scope.locator('option').last()).toHaveAttribute('value', otherProject)
        await setDeviceProjects(host, [projectKey])
        await click('Refresh')
        await expect(scope.locator('option').last()).toHaveAttribute('value', projectKey)
        await scope.selectOption(projectKey)
        await click(/ARC-1.*Keep selected file/)
        await expect(panel.getByLabel('Comment', { exact: true })).toHaveValue('')
        await setDeviceProjects(host, [])
        await click('Refresh')
        await expect(panel.getByRole('alert')).toBeVisible()
        await expect(panel.getByText(body)).toHaveCount(0)
        await expect(panel.getByText(/Keep selected file/)).toHaveCount(0)
      } finally {
        await page.close()
      }
      expect(await action('show', { id })).toMatchObject(denied)
      expect(await action('comment', { id, body: 'Revoked' })).toMatchObject(denied)
      expect(JSON.stringify(await agent('show', { id }))).not.toContain('Revoked')
      await request('plugins.mobile.panelClose', { handle })
    } finally {
      phone.dispose()
    }
  })
})

test('a paired desktop uses the owning host after a disconnect and loses access on revocation', async ({
  testRepoPath
}, testInfo) => {
  test.setTimeout(180000)
  await withTracker('runtime', async (host) => {
    await host.client.call('repo.add', { path: testRepoPath, kind: 'git' })
    await host.client.call('terminal.create', {
      worktree: `path:${testRepoPath}`,
      title: 'Tracker workspace'
    })
    const client = await launchPairedElectronClient(host.offer, testInfo, 'paired Issues')
    try {
      const { page } = client
      await expect
        .poll(() =>
          page.evaluate(
            ({ path, env }) => {
              const store: AppStore | undefined = window.__store
              const state = store?.getState()
              const repo = state?.repos.find((r) => r.path === path)
              const id = state && repo ? state.worktreesByRepo[repo.id]?.[0]?.id : undefined
              if (!id) {
                return false
              }
              state?.setActiveWorktree(id, `runtime:${env}`)
              return true
            },
            { path: testRepoPath, env: client.environmentId }
          )
        )
        .toBe(true)
      await setDeviceProjects(host, [projectKey])
      await page.getByRole('button', { name: 'New tab', exact: true }).first().click()
      await page.getByRole('menuitem', { name: 'Host plugin: Issues' }).click()
      const panel = page.frameLocator('iframe[title="Issues"]')
      const click = async (name: string) => {
        const button = panel.getByRole('button', { name, exact: true })
        await expect(button).toBeEnabled()
        await expect(panel.locator('main')).not.toHaveAttribute('aria-busy', 'true')
        await button.dispatchEvent('click')
      }
      await expect(panel.getByText('No issues here.', { exact: false })).toBeVisible({
        timeout: 20000
      })
      await expect(panel.getByRole('button', { name: /Reviews/ })).toHaveCount(0)
      await click('New issue')
      await panel.getByLabel('Title', { exact: true }).fill('Remember the remote workspace')
      await click('File issue')
      await expect(panel.getByRole('heading', { name: /ARC-1 · Remember/ })).toBeVisible()
      await host.restartServeProcess()
      await expect(panel.getByRole('button', { name: 'Refresh', exact: true })).toBeVisible({
        timeout: 45000
      })
      await click('Refresh')
      await expect(panel.getByText(/Remember the remote workspace/).first()).toBeVisible({
        timeout: 20000
      })
      await capture(page, 'issues-remote.png')
      await setDeviceProjects(host, [])
      await click('Refresh')
      await expect(panel.getByRole('alert')).toBeVisible()
      await expect(panel.getByText(/Remember the remote workspace/)).toHaveCount(0)
      await host.client.call('plugins.setEnabled', { pluginKey, enabled: false })
      await expect(page.locator('iframe[title="Issues"]')).toHaveCount(0)
    } finally {
      await client.dispose()
    }
  })
})
