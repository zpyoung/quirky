import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { cp, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, test } from './helpers/quirky-app'
import { runProcess } from '@quirky/process-host'
import { buildPlugin } from '../../src/cli/plugin-build'
import { signedReleaseBytes } from '../../src/main/plugins/plugin-signed-release'
import type { PluginManageResult } from '../../src/shared/rpc-contract/plugins-params'
import {
  launchHeadlessPairedRuntimeHost,
  type HeadlessPairedRuntimeHost
} from './helpers/headless-paired-runtime-host'
import {
  buildPilot,
  linkPilot,
  pilotVersion,
  pilotEnv,
  pilotPipeline,
  prepareWorkstream
} from './helpers/run-history-pilot'

const executablePath = process.env.QUIRKY_MAC_PACKAGED_EXECUTABLE
const key = 'lab.run-history'
const url = 'https://fixture.invalid/run-history.git'
const branch = 'releases'
type Row = {
  pluginKey: string
  revision?: string
  generation?: string
  failedRevision?: string
  consentFingerprint?: string
  tracking?: { paused: boolean }
}

async function git(cwd: string, ...args: string[]) {
  const result = await runProcess({
    program: 'git',
    args: ['-c', 'user.name=Pilot', '-c', 'user.email=pilot@example.invalid', ...args],
    cwd,
    timeoutMs: 30000
  })
  if (result.code !== 0) {
    throw new Error(result.stderr)
  }
  return result.stdout.trim()
}
async function entries(host: HeadlessPairedRuntimeHost) {
  return (await host.client.call<Row[]>('plugins.list')).result
}
async function approve(host: HeadlessPairedRuntimeHost, pluginKey = key) {
  const row = (await entries(host)).find((p) => p.pluginKey === pluginKey)
  expect(row?.consentFingerprint).toBeTruthy()
  await host.client.call('plugins.consent', {
    pluginKey,
    reviewedFingerprint: row?.consentFingerprint,
    decision: 'approve'
  })
}
const invoke = async (host: HeadlessPairedRuntimeHost) =>
  (await host.client.call('plugins.invokeCommand', { pluginKey: key, commandId: 'history.list' }))
    .result
async function binaryHash(executablePath: string) {
  return createHash('sha256')
    .update(await readFile(executablePath))
    .digest('hex')
}

test.use({
  quirkyAppExtraEnv: pilotEnv,
  profileSetup: { prepare: (directory) => prepareWorkstream(directory, false) }
})

test('one frozen host runs two checkouts and a second profile installs identical signed releases', async ({
  electronApp
}) => {
  test.setTimeout(300000)
  const base = await realpath(await mkdtemp(join(tmpdir(), 'quirky-pilots-')))
  const hosts: HeadlessPairedRuntimeHost[] = []
  try {
    const history = await buildPilot(base)
    const follow = await buildPilot(base, 'follow-ups')
    for (const { root } of [history, follow]) {
      await git(root, 'init', '--quiet', '-b', 'main')
      await git(root, 'add', 'src', 'package.json', 'test.mjs', 'quirky-plugin.json', 'sdk')
      await git(root, 'commit', '--quiet', '-m', 'Independent pilot source')
    }
    const release = join(base, 'release')
    await mkdir(release)
    await git(release, 'init', '--quiet', '-b', branch)
    const keys = generateKeyPairSync('ed25519')
    const publicKey = keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
    async function publish(build: typeof history.first, signer = keys.privateKey) {
      await cp(build.path, release, { recursive: true })
      await git(release, 'add', '.')
      await git(release, 'commit', '--quiet', '-m', build.hash)
      const commit = await git(release, 'rev-parse', 'HEAD')
      const data = signedReleaseBytes({ pluginKey: key, url, branch, commit, hash: build.hash })
      await git(
        release,
        'notes',
        '--ref=quirky-releases',
        'add',
        '-m',
        sign(null, data, signer).toString('base64'),
        commit
      )
      return commit
    }
    const firstCommit = await publish(history.first)
    const config = join(base, 'gitconfig')
    await git(base, 'config', '--file', config, `url.${pathToFileURL(release).href}.insteadOf`, url)
    const launch = async (devPluginPaths: string[]) => {
      const host = await launchHeadlessPairedRuntimeHost({
        executablePath,
        pinnedServePort: true,
        extraEnv: { ...pilotEnv, GIT_CONFIG_GLOBAL: config, QUIRKY_BACKGROUND_LAUNCH: '1' },
        initialSettings: { pluginSystemEnabled: true, devPluginPaths },
        prepareProfile: (dir) => prepareWorkstream(dir, true)
      })
      hosts.push(host)
      return host
    }
    const author = await launch([history.root, follow.root])
    const appInfo = await author.app.evaluate(({ app }) => ({
      path: process.execPath,
      packaged: app.isPackaged,
      version: app.getVersion()
    }))
    expect(appInfo.packaged).toBe(Boolean(executablePath))
    const binary = await binaryHash(appInfo.path)
    expect(await electronApp.evaluate(() => process.execPath)).toBe(appInfo.path)
    const desktop = await electronApp.firstWindow({ timeout: 90000 })
    await desktop.waitForFunction(() => Boolean(window.api?.plugins))
    await linkPilot(desktop, history.root)
    const liveRunId = await desktop.evaluate(
      async ({ pluginKey, definition }) => {
        const plugin = (await window.api.plugins.list()).find((p) => p.pluginKey === pluginKey)
        if (!plugin?.consentFingerprint) {
          throw new Error('Missing desktop consent')
        }
        await window.api.plugins.consent({
          pluginKey,
          reviewedFingerprint: plugin.consentFingerprint,
          decision: 'approve'
        })
        await window.api.workstreams.pipelineSaveDefinition({ id: definition.id, definition })
        const { workstream } = await window.api.workstreams.pipelineApply({
          id: 'ws_pilot',
          pipelineId: definition.id
        })
        return workstream.pipelineRun?.id
      },
      { pluginKey: key, definition: pilotPipeline }
    )
    expect(liveRunId).toBeTruthy()
    const checkDesktop = async (revision: string, build?: number, failedRevision?: string) => {
      await expect
        .poll(
          () =>
            desktop.evaluate(async (pluginKey) => {
              const row = (await window.api.plugins.list()).find((p) => p.pluginKey === pluginKey)
              return { revision: row?.revision, failedRevision: row?.failedRevision }
            }, key),
          { timeout: 20000 }
        )
        .toEqual({ revision, failedRevision })
      const result = await desktop.evaluate(
        (pluginKey) => window.api.plugins.invokeCommand({ pluginKey, commandId: 'history.list' }),
        key
      )
      expect(result).toMatchObject({
        runs: [{ runId: liveRunId, status: 'running' }],
        ...(build ? { build } : {})
      })
      const current = await desktop.evaluate(
        async () => (await window.api.workstreams.get({ id: 'ws_pilot' })).workstream.pipelineRun
      )
      expect(current).toMatchObject({ id: liveRunId, status: 'running' })
    }
    await checkDesktop(history.first.hash)
    const stable = async (host: HeadlessPairedRuntimeHost) => {
      const { result } = await host.client.call('workstream.get', { id: 'ws_pilot' })
      expect(result).toMatchObject({
        workstream: {
          pipelineRun: {
            id: 'prun_pilot',
            stages: { review: { sessions: [{ sessionId: 'session_pilot' }] } }
          }
        }
      })
    }
    await stable(author)
    await approve(author)
    await approve(author, 'lab.follow-ups')
    const active = async (host = author) => (await entries(host)).find((p) => p.pluginKey === key)
    const live = { runs: [{ runId: 'prun_pilot', status: 'running' }] }
    expect(await invoke(author)).toMatchObject(live)
    const control = (await entries(author)).find((p) => p.pluginKey === 'lab.follow-ups')
    expect(
      (
        await author.client.call('plugins.invokeCommand', {
          pluginKey: 'lab.follow-ups',
          commandId: 'queue.list'
        })
      ).result
    ).toEqual([])
    const worker = join(history.root, 'src', 'worker.ts')
    const source = await readFile(worker, 'utf8')
    const change = async (n: number) => {
      await writeFile(
        worker,
        source.replace(
          'cursor: cursor(input) })',
          `cursor: cursor(input) }).then(page => ({ ...page, build: ${n} }))`
        )
      )
      return buildPlugin(history.root, pilotVersion)
    }
    const second = await change(2)
    await expect.poll(async () => (await active())?.revision, { timeout: 20000 }).toBe(second.hash)
    expect(await invoke(author)).toMatchObject({ ...live, build: 2 })
    await checkDesktop(second.hash, 2)
    await writeFile(worker, 'export default {prepare(){}}')
    const broken = await buildPlugin(history.root, pilotVersion)
    await expect
      .poll(async () => (await active())?.failedRevision, { timeout: 20000 })
      .toBe(broken.hash)
    expect(await invoke(author)).toMatchObject({ ...live, build: 2 })
    expect((await entries(author)).find((p) => p.pluginKey === 'lab.follow-ups')?.generation).toBe(
      control?.generation
    )
    await stable(author)
    await checkDesktop(second.hash, 2, broken.hash)
    const recovered = await change(2)
    expect(recovered.hash).toBe(second.hash)
    await checkDesktop(recovered.hash, 2)
    const consumer = await launch([])
    expect(await consumer.app.evaluate(() => process.execPath)).toBe(appInfo.path)
    const sourcePin = { kind: 'git', url, ref: firstCommit }
    const preview = (
      await consumer.client.call<PluginManageResult>('plugins.manage', {
        action: 'preview',
        source: sourcePin
      })
    ).result
    expect(preview).toMatchObject({ hash: history.first.hash, commit: firstCommit })
    await consumer.client.call('plugins.manage', {
      action: 'apply',
      pluginKey: key,
      source: sourcePin,
      expectedGeneration: null,
      hash: preview.hash
    })
    await approve(consumer)
    expect(await invoke(consumer)).toMatchObject(live)
    const manage = async (action: string, args: Record<string, unknown> = {}) =>
      consumer.client.call('plugins.manage', {
        action,
        pluginKey: key,
        expectedGeneration: (await active(consumer))?.generation ?? null,
        ...args
      })
    await manage('track', { publicKey, branch })
    await approve(consumer)
    const offline = join(base, 'disconnected')
    await rename(release, offline)
    try {
      await expect(manage('update')).rejects.toThrow()
      expect(await active(consumer)).toMatchObject({
        revision: history.first.hash,
        tracking: { paused: true }
      })
      expect(await invoke(consumer)).toMatchObject(live)
    } finally {
      await rename(offline, release)
    }
    await manage('update')
    expect((await active(consumer))?.tracking).toMatchObject({ paused: false })
    const secondCommit = await publish(second)
    expect((await active(consumer))?.revision).toBe(history.first.hash)
    await manage('update')
    expect((await active(consumer))?.revision).toBe(second.hash)
    await expect.poll(() => invoke(consumer)).toMatchObject({ ...live, build: 2 })
    const third = await change(3)
    await checkDesktop(third.hash, 3)
    await publish(third, generateKeyPairSync('ed25519').privateKey)
    await expect(manage('update')).rejects.toThrow()
    expect(await active(consumer)).toMatchObject({
      revision: second.hash,
      tracking: { paused: true }
    })
    await consumer.restartServeProcess()
    expect(await invoke(consumer)).toMatchObject({ ...live, build: 2 })
    await manage('rollback')
    await approve(consumer)
    expect((await active(consumer))?.revision).toBe(history.first.hash)
    expect(await invoke(consumer)).toMatchObject(live)
    await stable(author)
    await stable(consumer)
    await checkDesktop(third.hash, 3)
    expect(await binaryHash(appInfo.path)).toBe(binary)
    console.log(
      JSON.stringify({
        binary,
        liveRunId,
        hostVersion: appInfo.version,
        runId: live.runs[0]!.runId,
        sessionId: 'session_pilot',
        packaged: appInfo.packaged,
        firstCommit,
        secondCommit,
        first: history.first.hash,
        second: second.hash,
        rejected: broken.hash,
        control: follow.first.hash
      })
    )
  } finally {
    await Promise.allSettled(hosts.map((h) => h.dispose()))
    await rm(base, { recursive: true, force: true })
  }
})
