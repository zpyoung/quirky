import { buildPlugin } from '../../src/cli/plugin-build'
import { z } from 'zod'
import { randomUUID } from 'node:crypto'
import { mobilePluginPanelFrameSchema } from '../../src/shared/plugins/mobile-plugin-panel-wire'
import { pairMobileClient } from './helpers/paired-mobile-client'
import { buildPilot, pilotVersion, pilotEnv, prepareWorkstream } from './helpers/run-history-pilot'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchHeadlessPairedRuntimeHost } from './helpers/headless-paired-runtime-host'
import { launchPairedElectronClient } from './helpers/paired-electron-client'
import { expect, test } from './helpers/quirky-app'
import type { AppStore } from './helpers/runtime-types'

const pluginKey = 'quirky-samples.local-app-sample'

test('a paired desktop renders a host plugin and relays calls and pushes over its own session', async ({
  testRepoPath
}, testInfo) => {
  const fixture = await mkdtemp(join(tmpdir(), 'quirky-host-plugin-e2e-'))
  try {
    await cp(join(process.cwd(), 'examples', 'plugins', 'local-app-sample'), fixture, {
      recursive: true
    })
    const manifest = join(fixture, 'quirky-plugin.json')
    await writeFile(
      manifest,
      (await readFile(manifest, 'utf8')).replace('>=2026.1215.0', '>=2026.1201.0')
    )
    const host = await launchHeadlessPairedRuntimeHost({
      initialSettings: { pluginSystemEnabled: true, devPluginPaths: [fixture] }
    })
    try {
      const protocol = await host.client.call('plugins.protocol')
      expect(protocol.result).toMatchObject({ majors: [1, 2], reload: true })
      const plugins =
        await host.client.call<{ pluginKey: string; consentFingerprint: string | null }[]>(
          'plugins.list'
        )
      const reviewedFingerprint = plugins.result.find(
        (plugin) => plugin.pluginKey === pluginKey
      )?.consentFingerprint
      if (!reviewedFingerprint) {
        throw new Error('The host did not discover the fixture plugin')
      }
      await host.client.call('plugins.consent', {
        pluginKey,
        reviewedFingerprint,
        decision: 'approve'
      })
      await host.client.call('repo.add', { path: testRepoPath, kind: 'git' })
      await host.client.call('terminal.create', {
        worktree: `path:${testRepoPath}`,
        title: 'Plugin workspace'
      })
      const client = await launchPairedElectronClient(host.offer, testInfo, 'remote plugin panel')
      try {
        const findWorktree = () =>
          client.page.evaluate((path) => {
            const store: AppStore | undefined = window.__store
            const state = store?.getState()
            const repo = state?.repos.find((row) => row.path === path)
            return repo ? state?.worktreesByRepo[repo.id]?.[0]?.id : undefined
          }, testRepoPath)
        await expect.poll(findWorktree).toBeTruthy()
        const worktreeId = await findWorktree()
        if (!worktreeId) {
          throw new Error('The paired workspace was not found')
        }
        await client.page.evaluate(
          ({ worktreeId, environmentId }) =>
            window.__store?.getState().setActiveWorktree(worktreeId, `runtime:${environmentId}`),
          { worktreeId, environmentId: client.environmentId }
        )
        await client.page.getByRole('button', { name: 'New tab', exact: true }).first().click()
        await client.page.getByRole('menuitem', { name: 'Host plugin: Local App Sample' }).click()
        const iframe = client.page.locator('iframe[title="Local App Sample"]')
        await expect(iframe).toHaveAttribute('sandbox', 'allow-scripts')
        const panel = client.page.frameLocator('iframe[title="Local App Sample"]')
        await expect(panel.getByRole('heading', { name: 'Local App Sample' })).toBeVisible()
        await expect(panel.locator('#tick')).toContainText('id ')
        await expect(panel.locator('#status')).toContainText('"startedAt"')
        await panel.getByRole('button', { name: 'Ping worker' }).dispatchEvent('click')
        await expect(panel.locator('#pong')).toContainText('worker replied')
        await host.client.call('plugins.setEnabled', { pluginKey, enabled: false })
        await expect(iframe).toHaveCount(0)
      } finally {
        await client.dispose()
      }
    } finally {
      await host.dispose()
    }
  } finally {
    await rm(fixture, { recursive: true, force: true })
  }
})

async function historyHost(base: string, pairingScope: 'mobile' | 'runtime') {
  const { root } = await buildPilot(base)
  if (pairingScope === 'mobile') {
    const worker = join(root, 'src', 'worker.ts')
    const source = await readFile(worker, 'utf8')
    await writeFile(
      worker,
      source
        .replace(
          'return ctx.pipelines.runs.list',
          'const begin=performance.now(); return ctx.pipelines.runs.list'
        )
        .replace(
          'cursor: cursor(input) })',
          'cursor: cursor(input) }).then(page => ({...page, hostQueryMs:performance.now()-begin}))'
        )
    )
    await buildPlugin(root, pilotVersion)
  }
  const host = await launchHeadlessPairedRuntimeHost({
    pairingScope,
    extraEnv: pilotEnv,
    pinnedServePort: true,
    initialSettings: { pluginSystemEnabled: true, devPluginPaths: [root] },
    prepareProfile: (dir) => prepareWorkstream(dir, true)
  })
  try {
    const { result } =
      await host.client.call<{ pluginKey: string; consentFingerprint: string | null }[]>(
        'plugins.list'
      )
    const fingerprint = result.find(
      (entry) => entry.pluginKey === 'lab.run-history'
    )?.consentFingerprint
    if (!fingerprint) {
      throw new Error('Run History was not discovered')
    }
    await host.client.call('plugins.consent', {
      pluginKey: 'lab.run-history',
      reviewedFingerprint: fingerprint,
      decision: 'approve'
    })
    const snapshot = await host.client.call('workstream.get', { id: 'ws_pilot' })
    expect(snapshot.result).toMatchObject({
      workstream: {
        id: 'ws_pilot',
        anchorRepoId: 'demo-project',
        pipelineRun: { id: 'prun_pilot' }
      }
    })
    const history = await host.client.call('plugins.invokeCommand', {
      pluginKey: 'lab.run-history',
      commandId: 'history.list'
    })
    expect(history.result).toMatchObject({ coverage: 'history', runs: [{ runId: 'prun_pilot' }] })
    return host
  } catch (error) {
    await host.dispose()
    throw error
  }
}

test('a paired phone reads Run History over one leased connection and cannot save preferences', async () => {
  const base = await mkdtemp(join(tmpdir(), 'history-mobile-'))
  try {
    const host = await historyHost(base, 'mobile')
    const phone = pairMobileClient(host.offer)
    try {
      const socket = await phone.openSocket()
      const request = async (id: string, method: string, params: unknown) => {
        socket.send(id, method, params)
        const frame = () => socket.frames.find((f) => f.id === id)
        await expect.poll(frame, { timeout: 15000, intervals: [5] }).toMatchObject({ ok: true })
        return frame()?.result
      }
      expect(await request('catalog', 'plugins.mobile.catalog', {})).toContainEqual(
        expect.objectContaining({ pluginKey: 'lab.run-history', id: 'history' })
      )
      const handle = randomUUID()
      const ready = mobilePluginPanelFrameSchema.parse(
        await request('open', 'plugins.mobile.panelOpen', {
          handle,
          pluginKey: 'lab.run-history',
          panelId: 'history'
        })
      )
      if (ready.type !== 'ready') {
        throw new Error('Mobile panel did not open')
      }
      const call = (id: string) =>
        request(id, 'plugins.mobile.panelAction', {
          handle,
          sessionToken: ready.sessionToken,
          action: 'commands.invoke',
          params: { id }
        })
      const start = performance.now()
      const result = await call('history.list')
      const roundTripMs = performance.now() - start
      const queryMs = z
        .object({
          outcome: z.object({ value: z.object({ result: z.object({ hostQueryMs: z.number() }) }) })
        })
        .parse(result).outcome.value.result.hostQueryMs
      console.log(
        JSON.stringify({ queryMs, roundTripMs, transportAndDispatchMs: roundTripMs - queryMs })
      )
      expect(result, JSON.stringify(result)).toMatchObject({
        outcome: {
          ok: true,
          value: { result: { coverage: 'history', runs: [{ runId: 'prun_pilot' }] } }
        }
      })
      expect(await call('history.save')).toMatchObject({
        outcome: { ok: false, code: 'capability_denied' }
      })
      await request('close', 'plugins.mobile.panelClose', { handle })
    } finally {
      phone.dispose()
      await host.dispose()
    }
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('a paired desktop reads the headless host history before and after a restart', async ({
  testRepoPath
}, testInfo) => {
  test.setTimeout(180000)
  const base = await mkdtemp(join(tmpdir(), 'history-paired-'))
  try {
    const host = await historyHost(base, 'runtime')
    try {
      await host.client.call('repo.add', { path: testRepoPath, kind: 'git' })
      await host.client.call('terminal.create', {
        worktree: `path:${testRepoPath}`,
        title: 'History workspace'
      })
      const client = await launchPairedElectronClient(host.offer, testInfo, 'paired Run History')
      try {
        await expect
          .poll(() =>
            client.page.evaluate(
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
        await client.page.getByRole('button', { name: 'New tab', exact: true }).first().click()
        await client.page.getByRole('menuitem', { name: 'Host plugin: Run History' }).click()
        const panel = client.page.frameLocator('iframe[title="Run History"]')
        await expect(panel.getByText('review · open')).toBeVisible()
        await host.restartServeProcess()
        await expect(panel.getByText('review · open')).toBeVisible({ timeout: 45000 })
        await panel.getByText('Refresh', { exact: true }).click()
        await expect(panel.getByText('prun_pilot', { exact: true })).toBeVisible()
      } finally {
        await client.dispose()
      }
    } finally {
      await host.dispose()
    }
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})
