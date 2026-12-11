import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, type Page } from 'playwright-core'
import { expect, it } from 'vitest'
import { createBridgeHost } from '../../mobile/src/mobile-web-shell/bridge-host'
import { readBridgeClientMessage } from '../../mobile/src/mobile-web-shell/bridge/bridge-envelope'
import type { QuirkyBridgePageChannel } from '../../mobile/src/mobile-web-shell/bridge/quirky-bridge-page-channel'
import { pageStorageEntriesForInit } from '../../mobile/src/mobile-web-shell/page-storage-keys'
import { routeViewOf } from '../../mobile/src/mobile-web-shell/page-route-policy'
import { connect } from '../../mobile/src/transport/rpc-client'
import type {
  IssueCreateResult,
  IssueDetail,
  IssueListResult,
  IssueMutationResult
} from '../../src/shared/issues/issue-types'
import { MobileWebBundleManifestSchema } from '../../src/shared/mobile-web-bundle/manifest-contract'
import {
  QUIRKYD_MOBILE_WEB_DIR,
  QUIRKYD_MOBILE_WEB_MANIFEST
} from '../../src/shared/quirkyd-artifacts'
import { pairMobileClient } from '../../tests/e2e/helpers/paired-mobile-client'
import {
  OUTSIDE_TARGET,
  requirePairedStatus,
  slot,
  TARGET,
  withPairedIssuesOwner
} from './mobile-issues-paired-owner'
import {
  createBundleServer,
  readShellCsp,
  readShellDocumentHeaders
} from './mobile-web-app-render-harness.mjs'

const SEED_TITLE = 'Check the fixture inventory'
const CREATED_TITLE = 'Write the fixture handover'
const OUTSIDE_TITLE = 'Leave the unrelated fixture alone'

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

it('reads and changes only the selected folder in packaged Tasks over the owned mobile connection', async () => {
  const evidenceDir = process.env.QUIRKY_ISSUES_PAIRED_PROOF_DIR
  if (!evidenceDir) {
    throw new Error('Missing packaged Tasks proof directory')
  }
  const manifest = MobileWebBundleManifestSchema.parse(
    JSON.parse(await readFile(join(slot, QUIRKYD_MOBILE_WEB_MANIFEST), 'utf8'))
  )
  await withPairedIssuesOwner('initial', async (owner) => {
    const { checkpoint, deviceId, offer, pairingUrl, runtimeId } = owner
    const phone = pairMobileClient({ pairingUrl })
    const client = connect(offer.endpoint, offer.deviceToken, offer.publicKeyB64)
    try {
      const [probe, shellProbe] = await Promise.all([
        phone.request('status.get'),
        client.sendRequest('status.get', {}, { timeoutMs: 15_000, budgetSpansConnect: true })
      ])
      requirePairedStatus(probe, runtimeId)
      const status = requirePairedStatus(shellProbe, runtimeId)
      checkpoint('paired')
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
          const pathname = `/h/${encodeURIComponent(deviceId)}/tasks`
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
              id: deviceId,
              name: status.machineName ?? runtimeId,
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
            checkpoint('before-render')
            const initial = await seed(TARGET, SEED_TITLE)
            const outside = await seed(OUTSIDE_TARGET, OUTSIDE_TITLE)
            const refused = await client.sendRequest(
              'issues.update',
              { target: TARGET, id: initial.id, ifRevision: initial.revision, status: 'todo' },
              { envelope: { executionHost: 'runtime:unreachable-fixture-owner' } }
            )
            expect(refused.ok ? 'accepted' : refused.error.code).toBe('remote_runtime_unavailable')
            expect(refused._meta?.runtimeId).toBe(runtimeId)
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
            checkpoint('rendered')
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
  })
})
