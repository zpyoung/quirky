import { spawnProcess } from '@quirky/process-host'
import { execFileSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, readlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { chromium, type Page } from 'playwright-core'
import { expect, it } from 'vitest'
import { z } from 'zod'
import { createBridgeHost } from '../../mobile/src/mobile-web-shell/bridge-host'
import { readBridgeClientMessage } from '../../mobile/src/mobile-web-shell/bridge/bridge-envelope'
import type { QuirkyBridgePageChannel } from '../../mobile/src/mobile-web-shell/bridge/quirky-bridge-page-channel'
import { pageStorageEntriesForInit } from '../../mobile/src/mobile-web-shell/page-storage-keys'
import { routeViewOf } from '../../mobile/src/mobile-web-shell/page-route-policy'
import { hostStatusSchema } from '../../mobile/src/transport/host-status-reply-schema'
import { connect } from '../../mobile/src/transport/rpc-client'
import type { RpcResponse } from '../../mobile/src/transport/types'
import { fixtureFolder, fixtureGroup } from '../../src/main/issues/issues-fixtures'
import { killChildAndWait } from '../../src/main/quirkyd/quirkyd-daemon-teardown-fixture'
import { getDefaultPersistedState } from '../../src/shared/constants'
import type {
  IssueCreateResult,
  IssueDetail,
  IssueListResult,
  IssueMutationResult
} from '../../src/shared/issues/issue-types'
import { MobileWebBundleManifestSchema } from '../../src/shared/mobile-web-bundle/manifest-contract'
import { MOBILE_ISSUES_RUNTIME_CAPABILITY } from '../../src/shared/mobile-runtime-capabilities'
import { decodePairingOffer } from '../../src/shared/pairing'
import {
  QUIRKYD_MOBILE_WEB_DIR,
  QUIRKYD_MOBILE_WEB_MANIFEST,
  QUIRKYD_SERVER_ENTRY_FILENAME
} from '../../src/shared/quirkyd-artifacts'
import type { RuntimeRpcResponse } from '../../src/shared/runtime-rpc-envelope'
import { isHeadlessPairedRuntimeServeReadyLine } from '../../tests/e2e/helpers/headless-paired-runtime-serve-readiness'
import { pairMobileClient } from '../../tests/e2e/helpers/paired-mobile-client'
import { packagedNodeRuntimePath } from './build-quirkyd-node.mjs'
import {
  createBundleServer,
  readShellCsp,
  readShellDocumentHeaders
} from './mobile-web-app-render-harness.mjs'
import { currentTarget } from './server-build-target.mjs'

const FOLDER = 'paired-notes'
const OUTSIDE = 'outside-notes'
const TARGET = { project: `folder:${FOLDER}` }
const OUTSIDE_TARGET = { project: `folder:${OUTSIDE}` }
const SEED_TITLE = 'Check the fixture inventory'
const CREATED_TITLE = 'Write the fixture handover'
const OUTSIDE_TITLE = 'Leave the unrelated fixture alone'

const readySchema = z.object({
  runtimeId: z.string().min(1),
  boundEndpoint: z.string(),
  advertisedEndpoint: z.string(),
  pairing: z.object({
    available: z.literal(true),
    scope: z.literal('mobile'),
    endpoint: z.string(),
    url: z.string(),
    deviceId: z.string().min(1),
    webClientUrl: z.null()
  })
})

async function readStartupOffer(child: ChildProcessWithoutNullStreams) {
  child.stderr.resume()
  await once(child, 'spawn')
  const lines = createInterface({ input: child.stdout })
  const timer = setTimeout(() => lines.close(), 45_000)
  try {
    for await (const line of lines) {
      if (isHeadlessPairedRuntimeServeReadyLine(line)) {
        const ready = readySchema.safeParse(JSON.parse(line))
        if (!ready.success) {
          throw new Error(
            `Startup readiness did not carry a mobile offer: ${ready.error.issues.map(({ path }) => path.join('.')).join(', ')}`
          )
        }
        return ready.data
      }
    }
    throw new Error(`No quirkyd readiness (exit=${child.exitCode}, signal=${child.signalCode})`)
  } finally {
    lines.close()
    clearTimeout(timer)
    child.stdout.resume()
  }
}

type Checkpoint = 'preboot' | 'before-pairing' | 'paired' | 'before-render' | 'rendered'

function checkNamespace(
  phase: Checkpoint,
  directory: string,
  runnerNetns: string,
  pid = 0,
  port = '0'
) {
  execFileSync(
    '/usr/bin/timeout',
    [
      '20s',
      '/bin/bash',
      'config/scripts/mobile-issues-contained-netns.sh',
      'checkpoint',
      phase,
      directory,
      runnerNetns,
      String(pid),
      port
    ],
    { stdio: ['ignore', 'inherit', 'inherit'] }
  )
}

type ChannelWindow = Window & {
  quirkyBridge?: QuirkyBridgePageChannel
  deliverOriginalShellFrame?: (json: string) => Promise<void>
}

async function installChannel(page: Page, origin: string, receive: (json: string) => void) {
  await page.exposeBinding('deliverOriginalShellFrame', ({ frame }, json: string) => {
    if (frame === page.mainFrame() && new URL(frame.url()).origin === origin) {
      receive(json)
    }
  })
  await page.addInitScript(() => {
    const scope: ChannelWindow = window
    scope.quirkyBridge = {
      onmessage: null,
      postMessage: (json) => void scope.deliverOriginalShellFrame?.(json)
    }
  })
  return (data: string) =>
    page.evaluate((json) => {
      const scope: ChannelWindow = window
      scope.quirkyBridge?.onmessage?.({ data: json })
    }, data)
}

async function seedCatalog(profile: string, scratch: string) {
  const state = getDefaultPersistedState(homedir())
  const group = fixtureGroup('paired-test-group', 'Paired fixture', null)
  state.projectGroups = [group]
  state.folderWorkspaces = await Promise.all(
    [
      fixtureFolder(FOLDER, 'A Paired Notes', group.id),
      fixtureFolder(OUTSIDE, 'Z Outside Notes', group.id)
    ].map(async (folder) => {
      const folderPath = join(scratch, folder.id)
      await mkdir(folderPath)
      return { ...folder, folderPath }
    })
  )
  state.settings = { ...state.settings, agentStatusHooksEnabled: false }
  await mkdir(profile, { mode: 0o700 })
  await writeFile(join(profile, 'quirky-data.json'), JSON.stringify(state), { mode: 0o600 })
}

function requirePairedStatus(reply: RpcResponse | RuntimeRpcResponse<unknown>, runtimeId: string) {
  if (!reply.ok) {
    throw new Error('Paired status.get failed')
  }
  expect(reply._meta?.runtimeId).toBe(runtimeId)
  const status = hostStatusSchema.parse(reply.result)
  expect(status.deviceScope).toBe('mobile')
  expect(status.capabilities).toContain(MOBILE_ISSUES_RUNTIME_CAPABILITY)
  return status
}

it('reads and changes only the selected folder in packaged Tasks over the owned mobile connection', async () => {
  const outerNetns = process.env.QUIRKY_ISSUES_OUTER_NETNS
  const evidenceDir = process.env.QUIRKY_ISSUES_PAIRED_PROOF_DIR
  const checkpoints = process.env.QUIRKY_ISSUES_CHECKPOINT_DIR
  if (
    process.platform !== 'linux' ||
    !outerNetns ||
    !evidenceDir ||
    !checkpoints ||
    !process.getuid?.() ||
    (await readlink('/proc/self/ns/net')) === outerNetns
  ) {
    throw new Error('Paired Tasks requires the fixed hosted loopback-only namespace')
  }
  const scratch = await mkdtemp(join(tmpdir(), 'tasks-'))
  const profile = join(scratch, 'profile')
  const slot = resolve('out/quirkyd')
  const manifest = MobileWebBundleManifestSchema.parse(
    JSON.parse(await readFile(join(slot, QUIRKYD_MOBILE_WEB_MANIFEST), 'utf8'))
  )
  await seedCatalog(profile, scratch)
  checkNamespace('preboot', checkpoints, outerNetns)
  const child = spawnProcess({
    program: packagedNodeRuntimePath(slot, currentTarget()),
    args: [
      join(slot, QUIRKYD_SERVER_ENTRY_FILENAME),
      '--bind',
      '0.0.0.0',
      '--port',
      '0',
      '--pairing-address',
      '127.0.0.1',
      '--mobile-pairing',
      '--refuse-public',
      '--require-e2ee-v2',
      '--json'
    ],
    cwd: scratch,
    env: {
      NODE_ENV: 'production',
      PATH: process.env.PATH,
      LANG: process.env.LANG,
      HOME: process.env.HOME,
      TMPDIR: process.env.TMPDIR,
      XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
      GIT_CONFIG_NOSYSTEM: '1',
      QUIRKY_USER_DATA: profile,
      QUIRKY_BACKGROUND_LAUNCH: '1'
    },
    timeoutMs: null
  })
  try {
    const ready = await readStartupOffer(child)
    const bound = /^ws:\/\/0\.0\.0\.0:([1-9]\d{0,4})$/.exec(ready.boundEndpoint)
    const port = bound?.[1]
    if (!port || Number(port) > 65535 || !child.pid) {
      throw new Error('Source-built quirkyd did not publish the expected bound endpoint and PID')
    }
    const advertised = `ws://127.0.0.1:${port}`
    if (ready.advertisedEndpoint !== advertised || ready.pairing.endpoint !== advertised) {
      throw new Error('Readiness did not advertise only the observed port on loopback')
    }
    const pid = child.pid
    checkNamespace('before-pairing', checkpoints, outerNetns, pid, port)
    const offer = (() => {
      try {
        return decodePairingOffer(ready.pairing.url)
      } catch {
        throw new Error('Invalid startup pairing offer')
      }
    })()
    if (
      offer.scope !== 'mobile' ||
      offer.endpoint !== advertised ||
      offer.pairedDeviceId !== ready.pairing.deviceId ||
      offer.relay !== undefined
    ) {
      throw new Error('Startup offer is not a direct loopback mobile offer for this owner')
    }
    const phone = pairMobileClient({ pairingUrl: ready.pairing.url })
    const client = connect(offer.endpoint, offer.deviceToken, offer.publicKeyB64)
    try {
      const [probe, shellProbe] = await Promise.all([
        phone.request('status.get'),
        client.sendRequest('status.get', {}, { timeoutMs: 15_000, budgetSpansConnect: true })
      ])
      requirePairedStatus(probe, ready.runtimeId)
      const status = requirePairedStatus(shellProbe, ready.runtimeId)
      checkNamespace('paired', checkpoints, outerNetns, pid, port)
      const lastConnected = client.getLastConnectedAt()
      if (lastConnected === null) {
        throw new Error('No authenticated shell connection timestamp')
      }
      const seed = async (target: typeof TARGET, title: string) => {
        const create = await phone.call<IssueCreateResult>('issues.create', {
          target,
          kind: 'task',
          title
        })
        if (create.kind !== 'created') {
          throw new Error('Fixture filing unexpectedly matched an existing issue')
        }
        return (
          await phone.call<IssueMutationResult>('issues.update', {
            target,
            id: create.issue.id,
            ifRevision: create.issue.revision,
            status: 'triage'
          })
        ).issue
      }
      const { server, origin } = await createBundleServer({
        outDir: join(slot, QUIRKYD_MOBILE_WEB_DIR),
        cspHeader: await readShellCsp(),
        documentHeaders: await readShellDocumentHeaders(),
        handleRequest: undefined,
        transformChunk: undefined
      })
      try {
        const browser = await chromium.launch({
          headless: true,
          args: ['--no-proxy-server'],
          env: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
            TMPDIR: process.env.TMPDIR,
            XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
            LANG: process.env.LANG
          }
        })
        try {
          const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
          page.setDefaultTimeout(12_000)
          const failures: string[] = []
          await page.route('**/*', (request) => {
            if (new URL(request.request().url()).origin === origin) {
              return request.continue()
            }
            failures.push('The page requested another origin')
            return request.abort()
          })
          page.on('pageerror', (error) => failures.push(error.message))
          const writes: { method: string; params: unknown }[] = []
          const pathname = `/h/${encodeURIComponent(ready.pairing.deviceId)}/tasks`
          const storage: Record<string, string> = {}
          const post = await installChannel(page, origin, (json) => {
            const frame = readBridgeClientMessage(json)
            if (frame.ok && frame.message.type === 'request') {
              const { method, params } = frame.message
              if (method === 'issues.create' || method === 'issues.update') {
                writes.push({ method, params })
              }
            }
            bridge.receive(json)
          })
          const bridge = createBridgeHost({
            client,
            post,
            sessionId: randomUUID(),
            buildId: manifest.buildId,
            sessionEstablished: false,
            route: { pathname, params: { taskSource: 'quirky-issues' } },
            ...routeViewOf(manifest.routes, pathname),
            host: {
              id: ready.pairing.deviceId,
              name: status.machineName ?? ready.runtimeId,
              endpoint: offer.endpoint,
              lastConnected
            },
            readClientIdentity: () => offer.deviceToken,
            readStorage: () => {
              const { entries, oversize } = pageStorageEntriesForInit(storage)
              return { storage: entries, storageOversize: oversize }
            },
            onStorageWrite: (key, value) => {
              if (value === null) {
                delete storage[key]
              } else {
                storage[key] = value
              }
            },
            onNavigate: () => failures.push('Unexpected native route handoff'),
            onNavigateBack: () => 'nothing-to-pop',
            onExternalLink: () => failures.push('Unexpected external-link handoff'),
            onHaptic: () => {},
            serveNativeVerb: async (verb) => {
              failures.push(`Unexpected device verb: ${verb}`)
              throw new Error('This case does not exercise device verbs')
            },
            onPageFault: (error) => failures.push(error.message),
            onRouteRefused: (issue) => failures.push(issue),
            onDiagnostic: (diagnostic) => failures.push(diagnostic.kind),
            onPageReady: () => {},
            onPagePainted: () => {},
            onPageBackClaim: () => {},
            onPageLocation: () => {},
            onRouteParamClear: () => {}
          })
          try {
            checkNamespace('before-render', checkpoints, outerNetns, pid, port)
            const initial = await seed(TARGET, SEED_TITLE)
            const outside = await seed(OUTSIDE_TARGET, OUTSIDE_TITLE)
            const refused = await client.sendRequest(
              'issues.update',
              { target: TARGET, id: initial.id, ifRevision: initial.revision, status: 'todo' },
              { envelope: { executionHost: 'runtime:unreachable-fixture-owner' } }
            )
            expect(refused.ok ? 'accepted' : refused.error.code).toBe('remote_runtime_unavailable')
            expect(refused._meta?.runtimeId).toBe(ready.runtimeId)
            const { issue: afterRefusal } = await phone.call<IssueDetail>('issues.get', {
              target: TARGET,
              id: initial.id
            })
            expect(afterRefusal).toEqual(initial)
            await page.goto(origin)
            await page
              .getByRole('button', { name: 'Choose project. Current scope: A Paired Notes' })
              .waitFor()
            await page.getByRole('button', { name: new RegExp(SEED_TITLE) }).waitFor()
            expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe(
              `${pathname}?taskSource=quirky-issues`
            )
            expect(await page.getByText(OUTSIDE_TITLE).count()).toBe(0)
            await page.getByRole('radio', { name: 'Triage' }).click()
            await page.getByRole('button', { name: SEED_TITLE, exact: true }).waitFor()
            await page.getByRole('button', { name: 'Move to Todo' }).click()
            await page.getByText('Triage is clear.', { exact: true }).waitFor()
            const { issue: moved, activity } = await phone.call<IssueDetail>('issues.get', {
              target: TARGET,
              id: initial.id
            })
            expect(moved).toMatchObject({
              uid: initial.uid,
              status: 'todo',
              revision: initial.revision + 1
            })
            expect(
              activity.filter((event) => event.type === 'status' && event.to?.status === 'todo')
            ).toHaveLength(1)
            await page.screenshot({ path: join(evidenceDir, 'paired-issues-triaged.png') })
            await page.getByRole('button', { name: 'New issue' }).click()
            await page.getByRole('textbox', { name: 'Issue title' }).fill(CREATED_TITLE)
            await page.getByRole('button', { name: 'Create issue' }).click()
            await page.getByRole('heading', { name: CREATED_TITLE }).waitFor()
            const [selected, untouched] = await Promise.all([
              phone.call<IssueListResult>('issues.list', { target: TARGET }),
              phone.call<IssueListResult>('issues.list', { target: OUTSIDE_TARGET })
            ])
            expect(selected.issues).toHaveLength(2)
            expect(selected.issues).toContainEqual(
              expect.objectContaining({ title: CREATED_TITLE, status: 'backlog' })
            )
            expect(untouched.issues).toEqual([outside])
            expect(writes).toMatchObject([
              {
                method: 'issues.update',
                params: {
                  target: TARGET,
                  id: initial.id,
                  ifRevision: initial.revision,
                  status: 'todo'
                }
              },
              { method: 'issues.create', params: { target: TARGET, title: CREATED_TITLE } }
            ])
            expect(failures).toEqual([])
            checkNamespace('rendered', checkpoints, outerNetns, pid, port)
            await page.screenshot({ path: join(evidenceDir, 'paired-issues-created.png') })
            console.log(
              `Verified mobile-scope encrypted owner, normal remote refusal and packaged Tasks build ${manifest.buildId}`
            )
          } catch (cause) {
            if (failures.length > 0) {
              throw new Error(`Packaged Tasks: ${failures.join('; ')}`, { cause })
            }
            throw cause
          } finally {
            bridge.dispose()
          }
        } finally {
          await browser.close()
        }
      } finally {
        server.close()
      }
    } finally {
      client.close()
      phone.dispose()
    }
  } finally {
    if (child.pid) {
      await killChildAndWait(child)
    }
  }
})
