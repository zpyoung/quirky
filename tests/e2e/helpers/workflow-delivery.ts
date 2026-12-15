import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { stat, mkdir, cp, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { runProcess } from '@quirky/process-host'
import { expect } from './quirky-app'
import { launchHeadlessPairedRuntimeHost } from './headless-paired-runtime-host'
import { linkPilot, pilotVersion } from './run-history-pilot'
import { buildPlugin } from '../../../src/cli/plugin-build'
import type { Page } from '@stablyai/playwright-test'

import { pairedRuntimeConnectionFromOffer } from '../../../src/shared/paired-runtime-connection'
import { decodePairingOffer } from '../../../src/shared/pairing'
import { sendRemoteRuntimeRequest } from '../../../src/shared/remote-runtime-client'
import {
  createStructuredAgentSessionId,
  structuredAgentSessionCreateParams
} from '../../../src/shared/structured-agent-session-create'
import {
  createStructuredAgentSessionOperationId,
  structuredAgentSessionPayloadFingerprint
} from '../../../src/shared/structured-agent-session-mutation'
import { MOBILE_RUNTIME_CLIENT_CAPABILITIES } from '../../../mobile/src/transport/mobile-runtime-client-capabilities'
import type {
  WorkflowRoute,
  WorkflowSnapshot
} from '../../../src/shared/rpc-contract/agent-session-workflow-params'
import type { AgentSessionHistoryResult } from '../../../src/shared/agent-session-wire'
import { buildFakeAgentCommandOverride } from './fake-agent-command-override'
import type { ClaudeStub } from './structured-claude-stub'

const cli = resolve('out/cli/index.js')
const exe = process.env.QUIRKY_MAC_PACKAGED_EXECUTABLE!
const key = 'lab.review'
const binary = async (path: string) =>
  createHash('sha256')
    .update(await readFile(path))
    .digest('hex')
async function run(cwd: string, program: string, args: string[], profile?: string) {
  const result = await runProcess({
    program,
    args,
    cwd,
    env: {
      ...process.env,
      ...(profile ? { QUIRKY_USER_DATA_PATH: profile, QUIRKY_DEV_CLI_INVOCATION: '1' } : {})
    },
    timeoutMs: 90000
  })
  if (result.code !== 0) {
    throw new Error([program, ...args, result.stdout, result.stderr].join(' '))
  }
  return result.stdout.trim()
}
async function git(cwd: string, ...args: string[]) {
  return run(cwd, 'git', [
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    ...args
  ])
}
async function plugin(cwd: string, profile: string, ...args: string[]) {
  return JSON.parse(await run(cwd, process.execPath, [cli, 'plugin', ...args, '--json'], profile))
}

type WorkflowProjectManifest = { workflowPanels?: { entry: string }[] }

async function readWorkflowManifest(root: string): Promise<WorkflowProjectManifest> {
  return JSON.parse(await readFile(join(root, 'quirky-plugin.json'), 'utf8'))
}

async function copyWorkflowProject(source: string, root: string): Promise<WorkflowProjectManifest> {
  const manifest = await readWorkflowManifest(source)
  const paths = ['src', 'package.json', 'package-lock.json']
  if (existsSync(join(source, 'tsconfig.json'))) {
    paths.push('tsconfig.json')
  }
  await mkdir(root, { recursive: true })
  await Promise.all([
    ...paths.map((path) => cp(join(source, path), join(root, path), { recursive: true })),
    cp(resolve('out/packages/plugin-sdk'), join(root, 'sdk'), { recursive: true }),
    // A local link cannot impersonate the publisher of the bundled plugin.
    writeFile(
      join(root, 'quirky-plugin.json'),
      JSON.stringify({ ...manifest, publisher: 'lab', id: 'review' })
    )
  ])
  return manifest
}

function linkedWorkflowRow(page: Page) {
  return page.evaluate(
    async (key) => (await window.api.plugins.list()).find((p) => p.pluginKey === key),
    key
  )
}

export async function linkWorkflowPanel(name: string, page: Page) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'workflow-panel-')))
  const root = join(base, 'project')
  const close = () => rm(base, { recursive: true, force: true })
  try {
    const manifest = await copyWorkflowProject(resolve('plugins', name), root)
    const entry = manifest.workflowPanels?.[0]?.entry
    if (!entry) {
      throw new Error('Expected a workflow panel entry')
    }
    const panel = join(root, 'src', 'ui', entry)
    const source = await readFile(panel, 'utf8')
    await run(root, 'npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'])
    const first = await buildPlugin(root, pilotVersion)
    await linkPilot(page, root)
    return {
      key,
      revision: first.hash,
      source,
      async replacePanel(html: string) {
        await writeFile(panel, html)
        const { hash } = await buildPlugin(root, pilotVersion)
        await expect
          .poll(async () => (await linkedWorkflowRow(page))?.revision, { timeout: 30000 })
          .toBe(hash)
        return hash
      },
      close
    }
  } catch (error) {
    await close()
    throw error
  }
}

async function pinned(
  root: string,
  release: { path: string; hash: string },
  stub: ClaudeStub,
  name: string
) {
  const url = 'https://fixture.invalid/review.git'
  await git(release.path, 'init', '-q', '-b', 'main')
  await git(release.path, 'add', '.')
  await git(release.path, 'commit', '-qm', release.hash)
  const commit = await git(release.path, 'rev-parse', 'HEAD')
  const config = join(root, 'gitconfig')
  await git(
    root,
    'config',
    '--file',
    config,
    `url.${pathToFileURL(release.path).href}.insteadOf`,
    url
  )
  const host = await launchHeadlessPairedRuntimeHost({
    executablePath: exe,
    pinnedServePort: true,
    extraEnv: { GIT_CONFIG_GLOBAL: config, QUIRKY_BACKGROUND_LAUNCH: '1' },
    initialSettings: {
      pluginSystemEnabled: true,
      agentCmdOverrides: { claude: buildFakeAgentCommandOverride(stub.command) }
    }
  })
  try {
    const path = await host.app.evaluate(() => process.execPath)
    expect(await binary(path)).toBe(await binary(exe))
    expect(await plugin(root, host.userDataDir, 'install', `${url}#${commit}`)).toMatchObject({
      commit,
      hash: release.hash
    })
    const row = (await plugin(root, host.userDataDir, 'status', key)).result
    await host.client.call('plugins.consent', {
      pluginKey: key,
      reviewedFingerprint: row.consentFingerprint,
      decision: 'approve'
    })
    expect((await plugin(root, host.userDataDir, 'status', key)).result.revision).toBe(release.hash)
    const workspace = join(root, 'plain-folder')
    await mkdir(workspace)
    const spec = JSON.parse(await readFile(join('plugins', name, 'fixture.json'), 'utf8'))
    await writeFile(
      join(stub.launchLog, '..', 'workflow.json'),
      JSON.stringify({ ...spec.probe, cli, sequence: [], reset: true })
    )
    await host.client.call('repo.add', { path: workspace, kind: 'folder' })
    const connection = pairedRuntimeConnectionFromOffer(decodePairingOffer(host.offer.pairingUrl))
    async function paired<T>(method: string, params: unknown): Promise<T> {
      const response = await sendRemoteRuntimeRequest<T>(
        connection,
        method,
        params,
        30000,
        undefined,
        undefined,
        MOBILE_RUNTIME_CLIENT_CAPABILITIES
      )
      if (!response.ok) {
        throw new Error(response.error.message)
      }
      return response.result
    }
    const catalog = await paired<WorkflowRoute[]>('plugins.workflowCatalog', {})
    const route = catalog.find((row) => row.pluginKey === key)
    if (!route || route.revision !== release.hash) {
      throw new Error('Pinned workflow not available on paired runtime')
    }
    const sessionId = createStructuredAgentSessionId('claude', randomUUID)
    expect(
      await paired(
        'agentSession.create',
        structuredAgentSessionCreateParams({
          sessionId,
          agent: 'claude',
          worktree: `path:${workspace}`,
          randomUuid: randomUUID
        })
      )
    ).toMatchObject({ ok: true })
    const history = await paired<AgentSessionHistoryResult>('agentSession.history', {
      sessionId,
      direction: 'tail',
      limit: 1
    })
    const fields = {
      pluginKey: key,
      generation: route.generation,
      workflowId: route.workflow.id,
      expectedRevision: 0,
      stepId: null,
      event: { kind: 'start', text: 'Export a table' }
    }
    const method = 'agentSession.workflow.act'
    await paired(method, {
      ...fields,
      envelope: {
        sessionId,
        clientOperationId: createStructuredAgentSessionOperationId(randomUUID),
        expectedRuntimeFence: history.page.fence,
        payloadFingerprint: structuredAgentSessionPayloadFingerprint({ sessionId, fields, method })
      }
    })
    const read = () => paired<WorkflowSnapshot>('agentSession.workflow.read', { sessionId })
    await expect.poll(read, { timeout: 30000 }).toMatchObject({
      view: {
        attention: spec.probe.input.title,
        blocks: expect.arrayContaining([
          expect.objectContaining({ id: spec.nextFirst, layout: spec.nextLayout })
        ])
      }
    })
    const before = await read()
    if (before.suspended) {
      throw new Error('Pinned workflow was suspended')
    }
    expect(before.view.blocks.map((b) => b.id).filter((id) => spec.nextOrder.includes(id))).toEqual(
      spec.nextOrder
    )
    await host.restartServeProcess()
    await expect
      .poll(read, { timeout: 30000 })
      .toMatchObject({ instanceId: before.instanceId, revision: before.revision, suspended: false })
    expect((await plugin(root, host.userDataDir, 'status', key)).result.revision).toBe(release.hash)
    return { commit, sessionId }
  } finally {
    await host.dispose()
  }
}

export async function linkWorkflow(name: string, profile: string, page: Page) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'workflow-kit-')))
  const original = join(base, 'original')
  const root = join(base, 'linked')
  const candidate = join(base, 'candidate')
  const host = await binary(exe)
  const source = join(process.env.RUNNER_TEMP!, 'frozen', 'original', name)
  const originalSpec: { instruction: string; nextInstruction?: string } = JSON.parse(
    await readFile(join(source, 'fixture.json'), 'utf8')
  )
  await copyWorkflowProject(source, original)
  await copyWorkflowProject(resolve('plugins', name), candidate)
  await git(original, 'init', '-q', '-b', 'main')
  await git(original, 'add', '.')
  await git(original, 'commit', '-qm', 'Original source')
  await git(original, 'worktree', 'add', '-q', '-b', 'candidate', root)
  for (const path of [root, candidate]) {
    await run(path, 'npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'])
  }
  const first = await plugin(root, profile, 'pack')
  expect(await plugin(root, profile, 'link', '.')).toMatchObject({
    hash: first.hash,
    pluginKey: key
  })
  const release = await plugin(candidate, profile, 'pack')
  expect(release.hash).not.toEqual(first.hash)
  const [originalHasPanel, replacementHasPanel] = await Promise.all(
    [first.path, release.path].map(async (path) =>
      Boolean((await readWorkflowManifest(path)).workflowPanels?.length)
    )
  )
  const controller = new AbortController()
  let diagnostics = ''
  const watch = runProcess({
    onStderr: (chunk) => {
      diagnostics = (diagnostics + chunk.toString()).slice(-8192)
    },
    program: process.execPath,
    args: [cli, 'plugin', 'dev'],
    cwd: root,
    signal: controller.signal,
    timeoutMs: 240000
  }).catch(() => null)
  const row = () => linkedWorkflowRow(page)
  const revision = async () => (await row())?.revision
  let reloadMs = 0,
    markerMs = 0,
    marker = 0
  return {
    key,
    originalHasPanel,
    replacementHasPanel,
    originalInstruction: originalSpec.nextInstruction ?? originalSpec.instruction,
    async swap() {
      const start = Date.now()
      await cp(join(candidate, 'src'), join(root, 'src'), { recursive: true })
      await cp(join(candidate, 'quirky-plugin.json'), join(root, 'quirky-plugin.json'))
      await expect.poll(revision, { timeout: 30000, intervals: [50] }).toBe(release.hash)
      marker = (await stat(join(root, '.quirky', 'ready.json'))).mtimeMs
      markerMs = Date.now() - marker
      reloadMs = Date.now() - start
    },
    async recover(
      sessionId: string,
      dir: string,
      stub: ClaudeStub,
      firstCommand: number,
      firstResponse: number
    ) {
      const worker = join(root, 'src', 'worker.ts')
      const good = await readFile(worker, 'utf8')
      const ready = join(root, '.quirky', 'ready.json')
      const previousMarker = await readFile(ready, 'utf8')
      diagnostics = ''
      await writeFile(worker, 'export default {prepare(')
      await expect.poll(() => diagnostics, { timeout: 25000 }).toMatch(/build failed|\[error\]/i)
      expect(await readFile(ready, 'utf8')).toBe(previousMarker)
      expect(await revision()).toBe(release.hash)
      await writeFile(worker, 'export default {prepare(){throw Error("Rejected candidate")}}')
      await expect.poll(async () => (await row())?.failedRevision, { timeout: 25000 }).toBeTruthy()
      expect(await revision()).toBe(release.hash)
      await writeFile(worker, good)
      await expect.poll(async () => (await row())?.failedRevision, { timeout: 25000 }).toBeFalsy()
      expect((await plugin(root, profile, 'status', key)).result.revision).toBe(release.hash)
      await plugin(root, profile, 'rollback', key)
      await expect.poll(revision).toBe(first.hash)
      await plugin(root, profile, 'resume', key)
      await expect.poll(revision).toBe(release.hash)
      await plugin(root, profile, 'unlink', key)
      await expect.poll(row).toBeUndefined()
      const consumer = await pinned(base, release, stub, name)
      expect(await binary(exe)).toBe(host)
      const report = {
        sessionId,
        host,
        consumer,
        markerMs,
        markerToCommandMs: firstCommand - marker,
        markerToResponseMs: firstResponse - marker,
        pluginKey: key,
        revision: release.hash,
        rollback: first.hash,
        reloadMs,
        source: await git(process.cwd(), 'rev-parse', 'HEAD'),
        sdk: JSON.parse(await readFile('out/packages/plugin-sdk/package.json', 'utf8')).version,
        requires: JSON.parse(await readFile(join(root, 'quirky-plugin.json'), 'utf8')).requires
      }
      await writeFile(join(dir, `${name}-delivery.json`), JSON.stringify(report, null, 2))
      console.log(report)
    },
    async close() {
      controller.abort()
      await watch
      for (const path of [base, first.path, release.path]) {
        await rm(path, { recursive: true, force: true })
      }
    }
  }
}
