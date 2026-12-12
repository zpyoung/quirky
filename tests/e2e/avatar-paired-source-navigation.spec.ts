import { dirname, join } from 'node:path'
import type { Page } from '@stablyai/playwright-test'
import { AvatarDatabase } from '../../src/main/avatar/avatar-database'
import { createAvatarStores } from '../../src/main/avatar/avatar-stores'
import { HeimdallDatabase } from '../../src/main/fork-heimdall/database'
import { HeimdallEnrollmentStore } from '../../src/main/fork-heimdall/enrollment-store'
import { WorkstreamStore } from '../../src/main/fork-workstreams/workstream-store'
import { getActiveProfileStateLocation } from '../../src/main/persistence/profile-state/profile-state-active-location'
import type { InboxItem } from '../../src/shared/avatar/avatar-types'
import { HeimdallFleetSnapshotSchema } from '../../src/shared/fork-heimdall/fleet-types'
import type { Decision } from '../../src/shared/fork-workstreams/workstream-decision-types'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { launchHeadlessPairedRuntimeHost } from './helpers/headless-paired-runtime-host'
import type { RuntimeDesktopPairingOffer } from './helpers/paired-electron-client'
import { expect } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'
import { SUPPORTED, test } from './helpers/structured-claude-stub'

test.use({ claudeStubMode: 'avatar' })

const HOST = 'Avatar test owner'
const BYSTANDER = 'Avatar bystander host'
const WORKSTREAM_ID = 'ws_AvatarNavigation'
const WORKSTREAM_NAME = 'Paired release planning'
const WATCHER_ID = 'avatar-paired-watcher'
const WATCHER_TITLE = 'Review the paired watcher'
const DECISION_ID = 'dec_AvatarNavigation'
const QUESTION = 'Which release window should the paired team use?'
const BATCH = 'batch_avatar_paired_navigation'

function activeProfileDirectory(userData: string): string {
  const profile = getActiveProfileStateLocation(userData)
  if (!profile) {
    throw new Error('The fixture host has no active profile')
  }
  return dirname(profile.dataFile)
}

async function prepareOwnerProfile(
  profile: string,
  workspace: string,
  repoId: string
): Promise<void> {
  const at = new Date().toISOString()
  const decision: Decision = {
    id: DECISION_ID,
    number: 1,
    question: QUESTION,
    options: [],
    presented: null,
    refs: { todoIds: [], workerSessionIds: [] },
    floor: null,
    source: { kind: 'orchestrator', workerSessionId: null, requestId: null },
    state: 'awaiting-liaison',
    askId: null,
    batchId: null,
    sentAt: null,
    settlement: null,
    history: [],
    retired: false,
    createdAt: at,
    updatedAt: at
  }
  await new WorkstreamStore(join(profile, 'workstreams')).save({
    id: WORKSTREAM_ID,
    schemaVersion: 1,
    name: WORKSTREAM_NAME,
    slug: 'avatar-navigation',
    ownerHostId: 'local',
    createdAt: at,
    updatedAt: at,
    archivedAt: null,
    tracker: null,
    branchBase: 'main',
    settings: { workerCap: 4, defaultWorkerAgent: null, liaisonEnabled: false },
    home: { hostId: 'local', workspaceKey: 'folder:avatar-navigation', folderPath: workspace },
    orchestrator: {
      agent: 'claude',
      model: null,
      agentSessionId: null,
      providerSessionId: null,
      state: 'stopped',
      restarts: []
    },
    runId: 'avatar-navigation',
    members: [],
    todos: [],
    activity: [],
    decisions: [decision]
  })
  const db = new HeimdallDatabase(profile)
  try {
    // A disabled watcher is still inspectable but will not contact a review provider.
    new HeimdallEnrollmentStore(db).insert({
      watcherId: WATCHER_ID,
      kind: 'hosted-review',
      workspaceKey: `local::${workspace}`,
      executionHostId: 'local',
      repoId,
      worktreeId: null,
      workspacePath: workspace,
      schedulerOwner: 'remote_host_service',
      enabled: false,
      paused: false,
      commandRevision: 0,
      capabilities: {},
      budget: { wallClockActiveMs: null, turns: null },
      kindPayload: {
        branch: 'avatar-fixture',
        provider: 'github',
        reviewNumber: 42,
        reviewUrl: 'https://example.invalid/avatar-fixture/pull/42',
        branchUpdateMode: 'merge-base-update',
        mergeMethod: null
      },
      coordinatorIdentity: { handle: 'avatar-navigation', paneKey: 'avatar-navigation' },
      orchestrationRunId: null,
      createdAtMs: Date.now(),
      terminalAtMs: null
    })
  } finally {
    db.close()
  }
}

function ownerHostId(environmentId: string): string {
  return `runtime:${encodeURIComponent(environmentId)}`
}

function passedItem(
  fields: Pick<InboxItem, 'id' | 'kind' | 'source' | 'title' | 'holdKey' | 'floor'> & {
    hostId: string
  }
): InboxItem {
  const at = Date.now()
  return {
    ...fields,
    remoteItemId: `${fields.id}_owner`,
    summary: null,
    originalText: fields.title,
    deadlineAt: at + 300_000,
    state: 'batched',
    batchId: BATCH,
    createdAt: at,
    updatedAt: at,
    directNotice: null,
    settledBy: null,
    informational: false,
    blocked: true
  }
}

function passAvatarBatch(profile: string, items: InboxItem[]): void {
  const stores = createAvatarStores(new AvatarDatabase(profile))
  try {
    stores.database.write(() => {
      for (const item of items) {
        stores.inbox.save(item)
      }
      stores.log.append({
        kind: 'passed',
        target: null,
        body: { batchId: BATCH, itemIds: items.map(({ id }) => id) }
      })
    })
  } finally {
    stores.database.close()
  }
}

function prepareAvatarBatch(profile: string, environmentId: string): void {
  const hostId = ownerHostId(environmentId)
  passAvatarBatch(profile, [
    passedItem({
      hostId,
      id: 'itm_avatar_navigation_decision',
      kind: 'workstream-decision',
      source: { kind: 'workstream-decision', id: DECISION_ID, workstreamId: WORKSTREAM_ID },
      title: QUESTION,
      floor: null,
      holdKey: `wsdec:${WORKSTREAM_ID}:${DECISION_ID}`
    }),
    passedItem({
      hostId,
      id: 'itm_avatar_navigation_watcher',
      kind: 'heimdall-approval',
      source: { kind: 'watcher', id: WATCHER_ID },
      title: WATCHER_TITLE,
      floor: 'approval',
      holdKey: `heimdall:${WATCHER_ID}:review`
    })
  ])
}

async function pairOwner(
  page: Page,
  offer: RuntimeDesktopPairingOffer,
  name: string
): Promise<{ id: string; pairingRevision: number }> {
  return page.evaluate(
    async ({ pairingCode, hostName }) => {
      const store = window.__store
      if (!store) {
        throw new Error('Desktop store unavailable')
      }
      const { environment } = await window.api.runtimeEnvironments.addFromPairingCode({
        pairingCode,
        name: hostName
      })
      store.getState().setRuntimeEnvironments(await window.api.runtimeEnvironments.list())
      return {
        id: environment.id,
        pairingRevision: environment.pairingRevision ?? environment.createdAt
      }
    },
    { pairingCode: offer.pairingUrl, hostName: name }
  )
}

async function showAvatarPane(page: Page, claudeCommand: string): Promise<void> {
  await page.evaluate(async (command) => {
    const store = window.__store?.getState()
    if (!store) {
      throw new Error('Desktop store unavailable')
    }
    await store.updateSettings({
      agentCmdOverrides: { claude: command },
      avatar: { enabled: true, engine: { agent: 'claude', model: null }, fallback: null }
    })
    store.setRightSidebarTab('avatar')
    store.setRightSidebarOpen(true)
  }, claudeCommand)
}

test('opens a passed decision and watcher on their real paired owner', async ({
  quirkyPage: page,
  electronApp,
  seededRepoPath,
  claudeStub
}) => {
  test.skip(!SUPPORTED, 'the local provider stub requires a POSIX shell')
  await waitForSessionReady(page)
  const remote = await launchHeadlessPairedRuntimeHost({ pinnedServePort: true })
  try {
    const registered = await remote.client.call<{ repo: { id: string } }>('repo.add', {
      path: seededRepoPath,
      kind: 'git'
    })
    await remote.restartServeProcess({
      betweenProcesses: () =>
        prepareOwnerProfile(
          activeProfileDirectory(remote.userDataDir),
          seededRepoPath,
          registered.result.repo.id
        )
    })
    const ownerWorkstream = await remote.client.call<{ workstream: { id: string } }>(
      'workstream.get',
      { id: WORKSTREAM_ID }
    )
    expect(ownerWorkstream.result.workstream.id).toBe(WORKSTREAM_ID)
    const ownerFleet = await remote.client.call('heimdall:fleet', {})
    const ownerWatcher = HeimdallFleetSnapshotSchema.parse(ownerFleet.result).entries.find(
      ({ target }) => target.watcherId === WATCHER_ID
    )
    expect(ownerWatcher).toMatchObject({
      target: { connectionId: null, pairingRevision: null },
      entry: { enrollment: { enabled: false, schedulerOwner: 'remote_host_service' } }
    })
    const { id: environmentId, pairingRevision } = await pairOwner(page, remote.offer, HOST)
    const pairedFleet = await page.evaluate(
      ({ selector, expectedEnvironmentPairingRevision }) =>
        window.api.runtimeEnvironments.call({
          selector,
          expectedEnvironmentPairingRevision,
          method: 'heimdall:fleet',
          params: {}
        }),
      { selector: environmentId, expectedEnvironmentPairingRevision: pairingRevision }
    )
    expect(pairedFleet).toMatchObject({ ok: true })
    if (pairedFleet.ok) {
      expect(HeimdallFleetSnapshotSchema.parse(pairedFleet.result).entries).toEqual(
        expect.arrayContaining([expect.objectContaining({ target: ownerWatcher?.target })])
      )
    }
    await showAvatarPane(page, buildFakeAgentCommandOverride(claudeStub.command))
    const avatar = page.getByTestId('avatar-pane')
    // The transcript renders pass entries made after its first turn, not historical ones.
    await expect(avatar.getByText('Stub reply.', { exact: true })).toBeVisible({ timeout: 45_000 })
    prepareAvatarBatch(
      activeProfileDirectory(await electronApp.evaluate(({ app }) => app.getPath('userData'))),
      environmentId
    )

    const button = (kind: InboxItem['kind']) =>
      avatar.locator(`[data-item-kind="${kind}"]`).getByRole('button', { name: `Open on ${HOST}` })
    await expect(button('workstream-decision')).toBeVisible({ timeout: 45_000 })
    await button('workstream-decision').click()
    await expect(page.getByTestId('workstream-dashboard')).toContainText(WORKSTREAM_NAME)
    await expect(page.getByTestId('decision-detail-sheet')).toContainText(QUESTION)
    await expect
      .poll(() =>
        page.evaluate(
          (id) => window.__store?.getState().workstreamOwnerEnvironmentById[id],
          WORKSTREAM_ID
        )
      )
      .toBe(environmentId)
    const decisionSheet = page.getByTestId('decision-detail-sheet')
    await decisionSheet.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(decisionSheet).toBeHidden()
    await page.evaluate(() => window.__store?.getState().setActiveView('terminal'))

    const watcherTarget = { watcherId: WATCHER_ID, connectionId: environmentId, pairingRevision }
    await button('heimdall-approval').click()
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const state = window.__store?.getState()
            return {
              view: state?.activeView,
              target: state?.heimdallSelectedTarget,
              fleetError: state?.heimdallFleetError,
              fleetTargets: state?.heimdallFleet?.entries.map(({ target }) => target)
            }
          }),
        { timeout: 20_000 }
      )
      .toMatchObject({
        view: 'heimdall',
        target: watcherTarget
      })
    await expect(page.getByRole('heading', { name: 'Pull request #42', exact: true })).toBeVisible()
    const detail = await page.evaluate(
      (target) => window.api.heimdall.detail(target),
      watcherTarget
    )
    expect(detail.watcher).toMatchObject({ target: watcherTarget, contact: 'live' })
  } finally {
    await remote.dispose()
  }
})

test('refuses another owner, missing and unpaired sources without opening anything locally', async ({
  quirkyPage: page,
  electronApp,
  seededRepoPath,
  claudeStub
}) => {
  test.skip(!SUPPORTED, 'the local provider stub requires a POSIX shell')
  test.setTimeout(180_000)
  await waitForSessionReady(page)
  const owner = await launchHeadlessPairedRuntimeHost({ pinnedServePort: true })
  const bystander = await launchHeadlessPairedRuntimeHost()
  try {
    const registered = await owner.client.call<{ repo: { id: string } }>('repo.add', {
      path: seededRepoPath,
      kind: 'git'
    })
    await owner.restartServeProcess({
      betweenProcesses: () =>
        prepareOwnerProfile(
          activeProfileDirectory(owner.userDataDir),
          seededRepoPath,
          registered.result.repo.id
        )
    })
    const ownerEnvironment = await pairOwner(page, owner.offer, HOST)
    // The bystander is a second paired owner that holds none of the items.
    const bystanderEnvironment = await pairOwner(page, bystander.offer, BYSTANDER)
    expect(bystanderEnvironment.id).not.toBe(ownerEnvironment.id)
    await showAvatarPane(page, buildFakeAgentCommandOverride(claudeStub.command))
    const avatar = page.getByTestId('avatar-pane')
    await expect(avatar.getByText('Stub reply.', { exact: true })).toBeVisible({ timeout: 45_000 })

    const bystanderHost = ownerHostId(bystanderEnvironment.id)
    const ownerHost = ownerHostId(ownerEnvironment.id)
    const retiredHost = ownerHostId('env_retired_pairing')
    const cases: {
      title: string
      host: string
      allowedWorkstreamOwners: (string | null)[]
      item: InboxItem
    }[] = [
      {
        title: 'Another paired owner (decision)',
        host: BYSTANDER,
        allowedWorkstreamOwners: [null],
        item: passedItem({
          hostId: bystanderHost,
          id: 'itm_wrong_owner_decision',
          kind: 'workstream-decision',
          source: { kind: 'workstream-decision', id: DECISION_ID, workstreamId: WORKSTREAM_ID },
          title: 'Another paired owner (decision)',
          floor: null,
          holdKey: `wsdec:${WORKSTREAM_ID}:${DECISION_ID}`
        })
      },
      {
        title: 'Missing decision on the right owner',
        host: HOST,
        allowedWorkstreamOwners: [null, ownerEnvironment.id],
        item: passedItem({
          hostId: ownerHost,
          id: 'itm_missing_decision',
          kind: 'workstream-decision',
          source: { kind: 'workstream-decision', id: 'dec_missing', workstreamId: WORKSTREAM_ID },
          title: 'Missing decision on the right owner',
          floor: null,
          holdKey: `wsdec:${WORKSTREAM_ID}:dec_missing`
        })
      },
      {
        title: 'Missing workstream on the right owner',
        host: HOST,
        allowedWorkstreamOwners: [null, ownerEnvironment.id],
        item: passedItem({
          hostId: ownerHost,
          id: 'itm_missing_workstream',
          kind: 'workstream-decision',
          source: { kind: 'workstream-decision', id: DECISION_ID, workstreamId: 'ws_missing' },
          title: 'Missing workstream on the right owner',
          floor: null,
          holdKey: `wsdec:ws_missing:${DECISION_ID}`
        })
      },
      {
        title: 'Pairing no longer present (watcher)',
        host: 'paired host',
        allowedWorkstreamOwners: [null],
        item: passedItem({
          hostId: retiredHost,
          id: 'itm_retired_pairing_watcher',
          kind: 'heimdall-approval',
          source: { kind: 'watcher', id: WATCHER_ID },
          title: 'Pairing no longer present (watcher)',
          floor: 'approval',
          holdKey: `heimdall:${WATCHER_ID}:retired`
        })
      },
      {
        title: 'Another paired owner (watcher)',
        host: BYSTANDER,
        allowedWorkstreamOwners: [null],
        item: passedItem({
          hostId: bystanderHost,
          id: 'itm_wrong_owner_watcher',
          kind: 'heimdall-approval',
          source: { kind: 'watcher', id: WATCHER_ID },
          title: 'Another paired owner (watcher)',
          floor: 'approval',
          holdKey: `heimdall:${WATCHER_ID}:review`
        })
      }
    ]
    passAvatarBatch(
      activeProfileDirectory(await electronApp.evaluate(({ app }) => app.getPath('userData'))),
      cases.map(({ item }) => item)
    )
    await page.evaluate(() => window.__store?.getState().setActiveView('terminal'))

    const navigation = () =>
      page.evaluate((workstreamId) => {
        const state = window.__store?.getState()
        return {
          view: state?.activeView,
          watcher: state?.heimdallSelectedTarget?.watcherId ?? null,
          workstreamOwner: state?.workstreamOwnerEnvironmentById[workstreamId] ?? null
        }
      }, WORKSTREAM_ID)
    for (const { title, host, allowedWorkstreamOwners } of cases) {
      const row = avatar.getByTestId('avatar-batch-item').filter({ hasText: title })
      await expect(row).toBeVisible({ timeout: 45_000 })
      await row.getByRole('button', { name: /^Open on / }).click()
      await expect(row.getByText(`Could not open this item on ${host}.`)).toBeVisible({
        timeout: 30_000
      })
      await expect(page.getByTestId('workstream-dashboard')).toBeHidden()
      await expect(page.getByTestId('decision-detail-sheet')).toBeHidden()
      const after = await navigation()
      expect(after, title).toMatchObject({ view: 'terminal', watcher: null })
      // Reading the real owner's workstream may record that owner; no other host may be recorded.
      expect(allowedWorkstreamOwners, title).toContain(after.workstreamOwner)
    }
  } finally {
    await bystander.dispose()
    await owner.dispose()
  }
})
