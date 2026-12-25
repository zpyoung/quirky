import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import type { Page } from '@stablyai/playwright-test'
import { z } from 'zod'
import { runCompiledQuirkyCli } from './helpers/compiled-quirky-cli'
import { buildLiveRunProvider } from './helpers/live-run-provider'
import { expect, test } from './helpers/quirky-app'
import { buildPilot } from './helpers/run-history-pilot'
import {
  adjustRun,
  approvePlugin,
  linkAndApprove,
  LIVE_UPDATES_OFF,
  openRunHistory,
  releaseWithout,
  turnOnLiveUpdates
} from './helpers/run-history-panels'

const history = 'lab.run-history'
const pipelines = 'quirky.pipelines'
const alpha = 'folder:alpha-history'
const beta = 'folder:beta-history'

test.use({
  quirkyAppExtraEnv: {
    QUIRKY_PLUGIN_PROJECT_SCOPES: JSON.stringify({
      [history]: [alpha, beta],
      [pipelines]: [alpha, beta]
    })
  }
})

async function capture(page: Page, name: string) {
  const cdp = await page.context().newCDPSession(page)
  try {
    const directory = test.info().outputPath('appearance-screenshots')
    await mkdir(directory, { recursive: true })
    // a hidden window can still hold the previous frame, so the first capture is discarded.
    await cdp.send('Page.captureScreenshot', { format: 'png' })
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    await writeFile(join(directory, `${name}.png`), Buffer.from(data, 'base64'))
  } finally {
    await cdp.detach()
  }
}

const listed = z.object({
  value: z.object({ entries: z.array(z.object({ type: z.string(), handle: z.string() })) })
})
const delivered = z.object({
  value: z.object({
    coverage: z.object({ missing: z.array(z.string()) }),
    records: z.array(z.object({ id: z.string(), value: z.looseObject({}) }))
  })
})
const deliverySummary = z.looseObject({
  sources: z.array(z.object({ id: z.string(), revision: z.number().nullable() }))
})

/** What an agent gets from Run History's tools in a shell of its own. */
function agentIn(userDataDir: string) {
  const run = (...args: string[]) =>
    runCompiledQuirkyCli(userDataDir, ['plugin', ...args, '--json'], 30_000)
  const call = async (name: string, input: object, project = alpha) => {
    const args = ['--project', project, '--input', JSON.stringify(input)]
    return run('call', history, name, ...args)
  }
  return {
    call,
    async handles(query = '') {
      const answer = await call('resources_list', { query })
      const { entries } = listed.parse(answer.json).value
      return new Map(entries.map(({ type, handle }) => [type, handle]))
    },
    async delivery(handle?: string) {
      const answer = await call('resources_read', { handle, key: 'run_alpha' })
      const { records, coverage } = delivered.parse(answer.json).value
      const summary = deliverySummary.parse(records.find(({ id }) => id === 'summary')?.value)
      const read = summary.sources.filter(({ revision }) => revision !== null)
      return {
        text: answer.stdout,
        missing: coverage.missing,
        /** The line that the panel ends its summary with. */
        readFrom: `Read from ${read.map(({ id, revision }) => `${id} ${revision}`).join(' · ')}`
      }
    }
  }
}

async function attachLogs(page: Page) {
  for (const pluginKey of [history, pipelines]) {
    const logs = await page.evaluate(
      (pluginKey) => window.api.plugins.getLogs({ pluginKey }),
      pluginKey
    )
    await test.info().attach(`${pluginKey}-logs`, {
      body: JSON.stringify(logs, null, 2),
      contentType: 'application/json'
    })
  }
}

test('shows a delayed cost and the delivery summary in two open Run History panels and leaves nothing behind on a project switch', async ({
  quirkyPage: page,
  registerPostElectronShutdownCleanup
}) => {
  test.setTimeout(180_000)
  const base = await mkdtemp(join(tmpdir(), 'run-history-live-'))
  registerPostElectronShutdownCleanup(() => rm(base, { recursive: true, force: true }))
  await linkAndApprove(page, await buildLiveRunProvider(base, true), pipelines)
  await linkAndApprove(page, (await buildPilot(base)).root, history)
  const panels = await openRunHistory(page, 2)
  try {
    for (const panel of panels) {
      await turnOnLiveUpdates(panel)
      await expect(panel.locator('#live')).toHaveText('Live', { timeout: 30_000 })
      await expect(panel.locator('#stage-list')).toContainText('1.20')
      await expect(panel.locator('#delivery')).toContainText('In progress')
      await expect(panel.locator('#delivery')).toContainText('0 of 1 required checks passed')
    }

    await adjustRun(page, alpha, { finished: true })
    for (const panel of panels) {
      await expect(panel.locator('#live')).toHaveText('Archived · late costs still appear here')
      await expect(panel.locator('#runs')).toContainText('completed')
      const delivery = panel.locator('#delivery')
      await expect(delivery).toContainText('Completed, and every required check passed')
      await expect(delivery).toContainText('Build · tests-pass · passed · attempt 2')
      await expect(delivery).toContainText('tested c0ffee12')
    }
    // Nobody refreshes: the adjustment has to arrive by itself.
    await adjustRun(page, alpha, { micros: '4500000' })
    for (const panel of panels) {
      await expect(panel.locator('#stage-list')).toContainText('4.50')
      await expect(panel.locator('#runs')).toContainText('4.50')
      await expect(panel.locator('#delivery')).toContainText('4.50')
      await expect(panel.locator('main')).not.toContainText('1.20')
    }
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((theme) => window.__store?.getState().updateSettings({ theme }), theme)
      for (const panel of panels) {
        // A theme change reloads the frame.
        await expect(panel.locator('html')).toHaveCSS('color-scheme', theme, { timeout: 15_000 })
        await expect(panel.locator('#stage-list')).toContainText('4.50', { timeout: 15_000 })
      }
      await capture(page, `run-history-live-${theme}`)
    }

    const [first, second] = panels
    await first.getByLabel('Project or folder').selectOption(beta)
    await expect(first.locator('#run')).toContainText('run_beta', { timeout: 15_000 })
    await expect(first.locator('#live')).toHaveText('Live')
    await expect(first.locator('#delivery')).toContainText('In progress')
    await expect(first.locator('main')).not.toContainText('run_alpha')
    await expect(first.locator('main')).not.toContainText('4.50')
    await adjustRun(page, alpha, { micros: '5100000' })
    await expect(second.locator('#stage-list')).toContainText('5.10')
    await expect(first.locator('main')).not.toContainText('5.10')
    await capture(page, 'run-history-live-project-switch')
  } finally {
    await attachLogs(page)
  }
})

test('reads a run and its delivery only on a refresh until live updates are turned on', async ({
  quirkyPage: page,
  registerPostElectronShutdownCleanup
}) => {
  test.setTimeout(180_000)
  const base = await mkdtemp(join(tmpdir(), 'run-history-refreshed-'))
  registerPostElectronShutdownCleanup(() => rm(base, { recursive: true, force: true }))
  await linkAndApprove(page, await buildLiveRunProvider(base, true), pipelines)
  await linkAndApprove(page, (await buildPilot(base)).root, history)
  const [panel, live] = await openRunHistory(page, 2)
  try {
    await expect(panel.locator('#live')).toHaveText(LIVE_UPDATES_OFF, { timeout: 30_000 })
    await expect(panel.locator('#stage-list')).toContainText('1.20')
    await expect(panel.locator('#delivery')).toContainText('1.20')
    await turnOnLiveUpdates(live)
    await expect(live.locator('#live')).toHaveText('Live', { timeout: 30_000 })

    await adjustRun(page, alpha, { micros: '4500000' })
    // The other panel shows that the change was there to follow.
    await expect(live.locator('#delivery')).toContainText('4.50')
    await expect(panel.locator('#stage-list')).toContainText('1.20')
    await expect(panel.locator('#delivery')).toContainText('1.20')
    await capture(page, 'run-history-live-updates-off')

    await panel.getByRole('button', { name: 'Refresh' }).dispatchEvent('click')
    await expect(panel.locator('#stage-list')).toContainText('4.50')
    await expect(panel.locator('#delivery')).toContainText('4.50')
    await expect(panel.locator('main')).not.toContainText('1.20')
    await expect(panel.locator('#live')).toHaveText(LIVE_UPDATES_OFF)
  } finally {
    await attachLogs(page)
  }
})

test('takes the costs out of the delivery once Pipelines stops sharing them', async ({
  quirkyPage: page,
  registerPostElectronShutdownCleanup
}) => {
  test.setTimeout(180_000)
  const base = await mkdtemp(join(tmpdir(), 'run-history-withheld-'))
  registerPostElectronShutdownCleanup(() => rm(base, { recursive: true, force: true }))
  const provider = await buildLiveRunProvider(base, true)
  await linkAndApprove(page, provider, pipelines)
  await linkAndApprove(page, (await buildPilot(base)).root, history)
  const [panel] = await openRunHistory(page, 1)
  const delivery = panel.locator('#delivery')
  try {
    await turnOnLiveUpdates(panel)
    await expect(delivery).toContainText('1.20', { timeout: 30_000 })
    // The changed right needs a new review, and nothing may stay on screen until then.
    await releaseWithout(page, provider, 'run-cost')
    await expect(delivery).toBeHidden({ timeout: 15_000 })

    await approvePlugin(page, pipelines)
    await expect(async () => {
      await panel.getByRole('button', { name: 'Refresh' }).dispatchEvent('click')
      await expect(delivery).toContainText('Costs aren’t shared with this panel.', {
        timeout: 5_000
      })
    }).toPass({ timeout: 45_000 })
    await expect(delivery).toContainText('In progress')
    await expect(delivery).not.toContainText('1.20')
    await capture(page, 'run-history-live-costs-withheld')
  } finally {
    await attachLogs(page)
  }
})

test('gives an agent in a shell the revisions that the panel shows, and only what is still shared', async ({
  electronApp,
  quirkyPage: page,
  registerPostElectronShutdownCleanup
}) => {
  test.setTimeout(240_000)
  const base = await mkdtemp(join(tmpdir(), 'run-history-agent-'))
  registerPostElectronShutdownCleanup(() => rm(base, { recursive: true, force: true }))
  const provider = await buildLiveRunProvider(base, true)
  await linkAndApprove(page, provider, pipelines)
  await linkAndApprove(page, (await buildPilot(base)).root, history)
  const [panel] = await openRunHistory(page, 1)
  const delivery = panel.locator('#delivery')
  const userDataDir = await electronApp.evaluate(({ app }) => app.getPath('userData'))
  const agent = agentIn(userDataDir)
  try {
    await turnOnLiveUpdates(panel)
    await adjustRun(page, alpha, { micros: '4500000' })
    await expect(delivery).toContainText('4.50', { timeout: 30_000 })
    const handles = await agent.handles()
    expect([...handles.keys()]).toEqual(expect.arrayContaining(['run-cost', 'run-delivery']))
    const handle = handles.get('run-delivery')
    const answer = await agent.delivery(handle)
    expect(answer.text).toContain('4500000')
    expect(answer.missing).toEqual([])
    await expect(delivery).toContainText(answer.readFrom)
    const elsewhere = await agent.call('resources_list', {}, 'folder:elsewhere')
    expect(elsewhere.code).not.toBe(0)
    expect(elsewhere.stdout).not.toContain('run-delivery')

    // Claude Code, Codex and opencode start this same bridge.
    const client = new Client({ name: 'run-history-check', version: '1' })
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [resolve('out/cli/index.js'), 'plugin', 'mcp', history, '--project', alpha],
        env: { QUIRKY_USER_DATA_PATH: userDataDir, QUIRKY_DEV_CLI_INVOCATION: '1' },
        stderr: 'pipe'
      })
    )
    try {
      const input = { handle, key: 'run_alpha', fields: ['delivery'] }
      const { content } = await client.callTool({ name: 'resources_read', arguments: input })
      expect(JSON.stringify(content)).toContain('running')
      expect(JSON.stringify(content)).not.toContain('4500000')
    } finally {
      await client.close()
    }

    await releaseWithout(page, provider, 'run-cost')
    expect((await agent.call('resources_read', { handle, key: 'run_alpha' })).json).toMatchObject({
      ok: false,
      code: 'stale_handle'
    })
    await approvePlugin(page, pipelines)
    await expect(async () => {
      expect((await agent.handles()).has('run-delivery')).toBe(true)
    }).toPass({ timeout: 45_000, intervals: [2_000, 5_000, 10_000] })
    const remaining = await agent.handles()
    expect(remaining.has('run-cost')).toBe(false)
    const withheld = await agent.delivery(remaining.get('run-delivery'))
    expect(withheld.text).not.toContain('4500000')
    expect(withheld.missing).toEqual(['cost'])
  } finally {
    await attachLogs(page)
  }
})

test('keeps the older reads when Pipelines has no live runs', async ({
  quirkyPage: page,
  registerPostElectronShutdownCleanup
}) => {
  test.setTimeout(180_000)
  const base = await mkdtemp(join(tmpdir(), 'run-history-older-'))
  registerPostElectronShutdownCleanup(() => rm(base, { recursive: true, force: true }))
  await linkAndApprove(page, await buildLiveRunProvider(base, false), pipelines)
  await linkAndApprove(page, (await buildPilot(base)).root, history)
  const [panel] = await openRunHistory(page, 1)
  try {
    await turnOnLiveUpdates(panel)
    await expect(panel.locator('#live')).toHaveText(
      'Live updates need a newer Pipelines plugin. Refresh to see changes.',
      { timeout: 30_000 }
    )
    await expect(panel.locator('#stage-list')).toContainText('1.20')
    await expect(panel.locator('#delivery')).toBeHidden()
    await adjustRun(page, alpha, { micros: '4500000' })
    await panel.getByRole('button', { name: 'Refresh' }).dispatchEvent('click')
    await expect(panel.locator('#stage-list')).toContainText('4.50')
    await capture(page, 'run-history-older-provider')
  } finally {
    await attachLogs(page)
  }
})
