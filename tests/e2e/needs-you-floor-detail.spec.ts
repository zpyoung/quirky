import { dirname } from 'node:path'
import type { Locator, Page } from '@stablyai/playwright-test'
import { readNeedsYouFrame } from '../../mobile/src/needs-you/needs-you-reply-schema'
import { RuntimeClient } from '../../src/cli/runtime-client'
import { AvatarDatabase } from '../../src/main/avatar/avatar-database'
import { AvatarInboxStore } from '../../src/main/avatar/avatar-inbox-store'
import { decisionOfferInput } from '../../src/main/avatar/avatar-offer-inputs'
import { newDecision } from '../../src/main/fork-workstreams/workstream-decision-records'
import {
  WorkstreamStore,
  workstreamDirectoryForDataFile
} from '../../src/main/fork-workstreams/workstream-store'
import { getActiveProfileStateLocation } from '../../src/main/persistence/profile-state/profile-state-active-location'
import type { InboxItem } from '../../src/shared/avatar/avatar-types'
import type { WorkspaceKey } from '../../src/shared/folder-workspace-types'
import type { Decision } from '../../src/shared/fork-workstreams/workstream-decision-types'
import { workstreamDecisionRequestParams } from '../../src/shared/fork-workstreams/workstream-rpc-contract'
import type { Workstream } from '../../src/shared/fork-workstreams/workstream-types'
import type { FloorReviewDetails } from '../../src/shared/needs-you/needs-you-floor-details'
import type { NeedsYouSnapshotResult } from '../../src/shared/rpc-contract/needs-you-params'
import { worktreeWorkspaceKey } from '../../src/shared/workspace-scope'
import {
  createDesktopMobilePairingOffer,
  createRuntimeDesktopPairingOffer,
  launchPairedElectronClient
} from './helpers/paired-electron-client'
import { pairMobileClient } from './helpers/paired-mobile-client'
import { expect, test } from './helpers/quirky-app'
import { attachRepoAndOpenTerminal, createRestartSession } from './helpers/quirky-restart'
import { waitForSessionReady } from './helpers/store'

const isolatedEnv = { QUIRKY_TELEMETRY_DISABLED: '1', QUIRKY_DIAGNOSTICS_DISABLED: '1' }
test.use({ screenshot: 'off', trace: 'off' })
const FULL = 'Use the indigo label for the sample card?'
const PARTIAL = 'Use the violet label for the sample card?'
const LEGACY = 'Use the orange label for the sample card?'
const MISMATCH = 'Use the green label for the sample card?'
const ENDED = 'Use the gray label for the sample card?'
const CONTEXT = 'Evidence: an unclassified note from the fixture.'
const INTERNAL_OPTION = 'Private option description from the fixture.'
const STALE = 'Retired floor metadata copied by an older build.'
const FULL_DETAILS = {
  why: 'The sample palette has two similar labels.',
  evidence: 'Read literally: <strong>sample</strong> and [fixture](https://example.invalid).',
  consequence: 'Only the sample card label would change.',
  recovery: 'Choose the original sample label.'
}
const PARTIAL_DETAILS = { recovery: 'Keep a copy of the sample label.' }

async function seedFloorDecisions(
  userDataDir: string,
  folderPath: string,
  workspaceKey: WorkspaceKey
): Promise<void> {
  const profile = getActiveProfileStateLocation(userDataDir)
  if (!profile) {
    throw new Error('Floor fixture has no active profile')
  }
  const now = Date.now()
  const createdAt = new Date(now).toISOString()
  const workstream: Workstream & { decisions: Decision[] } = {
    id: 'ws_FloorFixture',
    schemaVersion: 1,
    name: 'Sample palette',
    slug: 'sample-palette',
    ownerHostId: 'local',
    createdAt,
    updatedAt: createdAt,
    archivedAt: null,
    tracker: null,
    branchBase: 'fixture/samples',
    settings: { workerCap: 4, defaultWorkerAgent: null },
    home: { hostId: 'local', workspaceKey, folderPath },
    orchestrator: {
      agent: 'claude',
      model: null,
      agentSessionId: null,
      providerSessionId: null,
      state: 'stopped',
      restarts: []
    },
    runId: 'run_floor_fixture',
    members: [],
    todos: [],
    activity: [],
    decisions: []
  }
  const db = new AvatarDatabase(dirname(profile.dataFile))
  const inbox = new AvatarInboxStore(db)
  function seed(
    id: string,
    question: string,
    floor: 'irreversible' | 'scope-change',
    floorDetails?: FloorReviewDetails,
    mode: 'open' | 'wrong-workspace' | 'ended' = 'open'
  ): void {
    const params = workstreamDecisionRequestParams.parse({
      question,
      options: [{ id: 'keep', label: 'Keep current label', description: INTERNAL_OPTION }],
      floor,
      ...(floorDetails ? { floorDetails: { ...floorDetails, description: INTERNAL_OPTION } } : {})
    })
    const decision = newDecision(workstream, params, {
      decisionId: `dec_${id}`,
      floor,
      toLiaison: false,
      askId: null,
      batchId: null,
      createdAt
    })
    if (mode === 'ended') {
      decision.state = 'settled'
    }
    workstream.decisions.push(decision)
    const offer = decisionOfferInput({
      workstreamId: workstream.id,
      worktreeId: mode === 'wrong-workspace' ? 'folder:unrelated' : workspaceKey,
      decision,
      question,
      canMove: true
    })
    const item: InboxItem = {
      ...offer,
      id: `itm_${id}`,
      hostId: 'local',
      remoteItemId: null,
      state: mode === 'ended' ? 'resolved' : 'direct',
      summary: null,
      deadlineAt: 0,
      batchId: null,
      settledBy: null,
      createdAt: now,
      updatedAt: now,
      ...(id === 'legacy' || id === 'partial' ? { context: CONTEXT } : {})
    }
    if (id === 'legacy' || mode === 'ended') {
      const oldItem = { ...item, floorDetails: { evidence: STALE } }
      inbox.save(oldItem)
    } else {
      inbox.save(item)
    }
  }
  try {
    seed('full', FULL, 'irreversible', { ...FULL_DETAILS, why: `  ${FULL_DETAILS.why}  ` })
    seed('partial', PARTIAL, 'scope-change', PARTIAL_DETAILS)
    seed('legacy', LEGACY, 'scope-change')
    seed('mismatch', MISMATCH, 'scope-change', FULL_DETAILS, 'wrong-workspace')
    seed('ended', ENDED, 'scope-change', FULL_DETAILS, 'ended')
    await new WorkstreamStore(workstreamDirectoryForDataFile(profile.dataFile)).save(workstream)
  } finally {
    db.close()
  }
}

async function openReview(page: Page, title: string): Promise<Locator> {
  const panel = page.getByTestId('needs-you-panel')
  const card = panel.locator('[data-needs-you-floor-detail]')
  if (!(await panel.isVisible())) {
    await page.locator('[data-rail-tool="needs-you"]').click()
  }
  if (await card.isVisible()) {
    await card.getByRole('button', { name: 'All items' }).click()
  }
  const row = panel.getByRole('listitem').filter({ has: page.getByText(title, { exact: true }) })
  await row.getByRole('button', { name: 'Review before deciding' }).click()
  await expect(card.getByRole('heading', { name: title })).toBeVisible()
  return card
}

function detailTerm(card: Locator, label: string): Locator {
  return card.locator('dl > div').filter({ has: card.page().getByText(label, { exact: true }) })
}

test('Floor review shows only the current owner’s explicit decision details', async ({
  testRepoPath
}, testInfo) => {
  test.setTimeout(150_000)
  const session = createRestartSession(testInfo, isolatedEnv)
  const first = await session.launch()
  let activeApp = first.app
  try {
    const worktreeId = await attachRepoAndOpenTerminal(first.page, testRepoPath)
    await session.close(first.app)
    await seedFloorDecisions(session.userDataDir, testRepoPath, worktreeWorkspaceKey(worktreeId))
    const { app, page: owner } = await session.launch()
    activeApp = app
    await waitForSessionReady(owner)

    const full = await openReview(owner, FULL)
    for (const [term, text] of [
      ['Why it asks', FULL_DETAILS.why],
      ['Evidence', FULL_DETAILS.evidence],
      ['What changes', FULL_DETAILS.consequence],
      ['Recovery', FULL_DETAILS.recovery]
    ]) {
      await expect(detailTerm(full, term).locator('dd')).toHaveText(text)
    }
    await expect(full.getByRole('link')).toHaveCount(0)
    await expect(full.locator('dd strong')).toHaveCount(0)
    await expect(full.getByRole('button', { name: 'Keep current label' })).toBeVisible()
    const ownerWindow = await app.browserWindow(owner)
    expect(await ownerWindow.evaluate((win) => [win.isVisible(), win.isFocused()])).toEqual([
      false,
      false
    ])

    const partial = await openReview(owner, PARTIAL)
    await expect(detailTerm(partial, 'Why it asks').locator('dd')).toHaveText(
      'Always comes to you · changes scope'
    )
    await expect(detailTerm(partial, 'Recovery').locator('dd')).toHaveText(PARTIAL_DETAILS.recovery)
    await expect(detailTerm(partial, 'Context').locator('dd')).toHaveText(CONTEXT)
    await expect(detailTerm(partial, 'Evidence')).toHaveCount(0)
    await expect(detailTerm(partial, 'What changes')).toHaveCount(0)

    const legacy = await openReview(owner, LEGACY)
    await expect(detailTerm(legacy, 'Context').locator('dd')).toHaveText(CONTEXT)
    await expect(legacy.locator('dt')).toHaveText(['Why it asks', 'What it wrote', 'Context'])
    await expect(legacy).not.toContainText(STALE)
    const mismatch = await openReview(owner, MISMATCH)
    await expect(mismatch.locator('dt')).toHaveText(['Why it asks', 'What it wrote'])
    await expect(mismatch).not.toContainText(FULL_DETAILS.why)

    const cli = new RuntimeClient(session.userDataDir, 20_000, null, null)
    const { result } = await cli.call<NeedsYouSnapshotResult>('needsYou.snapshot', {})
    expect(result.items.find((item) => item.title === FULL)).toBeDefined()
    expect(result.items.some((item) => 'floorDetails' in item)).toBe(false)
    const recent = await owner.evaluate(() =>
      window.api.runtime.call({ method: 'needsYou.recent', params: {} })
    )
    expect(recent).toMatchObject({
      ok: true,
      result: { items: expect.arrayContaining([expect.objectContaining({ title: ENDED })]) }
    })
    expect(JSON.stringify(recent)).not.toContain(STALE)
    expect(JSON.stringify(recent)).not.toContain(FULL_DETAILS.why)

    const paired = await launchPairedElectronClient(
      await createRuntimeDesktopPairingOffer(owner),
      testInfo,
      'Floor owner',
      { extraEnv: isolatedEnv }
    )
    try {
      const card = await openReview(paired.page, FULL)
      await expect(card.locator('dt')).toHaveText(['Why it asks', 'What it wrote'])
      await expect(detailTerm(card, 'Why it asks').locator('dd')).toHaveText(
        'Always comes to you · can’t be undone'
      )
      await expect(card.getByRole('button', { name: 'Keep current label' })).toBeVisible()
      const remote = await paired.page.evaluate(
        (selector) =>
          window.api.runtimeEnvironments.call({
            selector,
            method: 'needsYou.snapshot',
            params: {}
          }),
        paired.environmentId
      )
      expect(remote).toMatchObject({
        ok: true,
        result: { items: expect.arrayContaining([expect.objectContaining({ title: FULL })]) }
      })
      expect(JSON.stringify(remote)).not.toContain('floorDetails')
      expect(JSON.stringify(remote)).not.toContain(INTERNAL_OPTION)
      const pairedWindow = await paired.app.browserWindow(paired.page)
      expect(await pairedWindow.evaluate((win) => [win.isVisible(), win.isFocused()])).toEqual([
        false,
        false
      ])
    } finally {
      await paired.dispose()
    }

    const phone = pairMobileClient(await createDesktopMobilePairingOffer(owner))
    try {
      const snapshot = await phone.call<NeedsYouSnapshotResult>('needsYou.snapshot')
      expect(snapshot.items.find((item) => item.title === FULL)?.floorDetails).toEqual(FULL_DETAILS)
      expect(JSON.stringify(snapshot)).not.toContain(INTERNAL_OPTION)
      const errors: string[] = []
      let streamedDetails: FloorReviewDetails | undefined
      await phone.subscribe<unknown>(
        'needsYou.subscribe',
        {},
        {
          onResponse: (reply) => {
            if (!reply.ok) {
              errors.push(reply.error.message)
              return
            }
            const frame = readNeedsYouFrame(reply.result)
            if (frame?.type === 'item' && frame.item.title === FULL) {
              streamedDetails = frame.item.floorDetails
            }
          },
          onError: (error) => errors.push(error.message)
        }
      )
      await expect
        .poll(() => ({ errors, streamedDetails }))
        .toEqual({ errors: [], streamedDetails: FULL_DETAILS })
    } finally {
      phone.dispose()
    }
  } finally {
    await session.dispose(activeApp)
  }
})
