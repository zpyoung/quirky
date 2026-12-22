import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Page, TestInfo } from '@playwright/test'
import {
  MercuryProposalStore,
  type MercuryProposalRecord,
  type MercuryProposalStatus
} from '../../src/main/mercury-tools/mercury-proposal-store'
import { expect, test } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'

const ACTOR = { role: 'avatar' as const, profileKey: 'avatar-profile', botId: null }
const AT = Date.parse('2026-12-12T15:00:00.000Z')

function proposal(
  id: string,
  operation: string,
  target: { kind: string; id: string },
  summary: string,
  change: string[]
): MercuryProposalRecord {
  return {
    id,
    createdAt: AT,
    expiresAt: AT + 600_000,
    actor: ACTOR,
    sessionId: 'avatar-chat',
    operation,
    target,
    baseRevision: 'rev:base',
    payload: { id: target.id },
    digest: `sha256:${id}`,
    summary,
    display: [`Proposal ${id}`, '', 'Exact change:', ...change],
    retryOf: null,
    restoreOf: null,
    status: 'pending',
    outcome: null,
    decidedAt: null
  }
}

/** Settles a seeded proposal the way the proposal service would. */
function settle(
  store: MercuryProposalStore,
  record: MercuryProposalRecord,
  status: MercuryProposalStatus,
  outcome: Record<string, unknown>
): void {
  if (status === 'skipped') {
    store.transition(record.id, record.digest, 'pending', 'skipped', AT + 1_000, outcome)
    return
  }
  store.transition(record.id, record.digest, 'pending', 'approving', AT + 1_000)
  if (status === 'applied') {
    store.recordVersion({
      proposalId: record.id,
      appliedRevision: 'rev:after',
      rollback: { restore: true },
      appliedAt: AT + 1_000
    })
  }
  store.transition(record.id, record.digest, 'approving', status, AT + 1_000, outcome)
}

/** A triage plan stopped part-way by a hand edit, and an applied pipeline change on its own. */
function seed(userData: string): void {
  const store = new MercuryProposalStore(path.join(userData, 'mercury', 'quirky-proposals.db'))
  try {
    const bot = proposal(
      'mp_bot',
      'bot_create',
      { kind: 'bot', id: 'bot_triage' },
      'create the bot Triage',
      [
        'Create the bot Triage (bot_triage).',
        'Channels: home',
        'Instructions:',
        '+ Label new issues and ask for repro steps.'
      ]
    )
    const pipeline = proposal(
      'mp_pipeline',
      'pipeline_create',
      { kind: 'pipeline', id: 'triage' },
      'create the pipeline triage',
      ['Create triage.yaml:', '+ id: triage', '+ name: Triage']
    )
    const schedule = proposal(
      'mp_schedule',
      'bot_schedule',
      { kind: 'bot', id: 'bot_triage' },
      'propose a schedule for Triage',
      ['Schedule: (none) -> every morning [FREQ=DAILY;BYHOUR=9;BYMINUTE=0, UTC]']
    )
    store.insertPlan(
      {
        id: 'mpl_triage',
        createdAt: AT,
        expiresAt: AT + 600_000,
        actor: ACTOR,
        sessionId: 'avatar-chat',
        title: 'Set up issue triage for this repository',
        digest: 'sha256:plan',
        items: [
          { key: 'bot', operation: 'bot_create', proposalId: bot.id, kept: null, after: [] },
          {
            key: 'pipeline',
            operation: 'pipeline_create',
            proposalId: pipeline.id,
            kept: null,
            after: []
          },
          {
            key: 'schedule',
            operation: 'bot_schedule',
            proposalId: schedule.id,
            kept: null,
            after: ['bot']
          }
        ],
        display: ['Plan mpl_triage: Set up issue triage for this repository'],
        status: 'pending',
        decidedAt: null
      },
      [bot, pipeline, schedule]
    )
    store.transitionPlan('mpl_triage', 'pending', 'applying', AT + 1_000)
    settle(store, bot, 'applied', { revision: 'rev:after' })
    settle(store, pipeline, 'stale', {
      revision: 'rev:hand',
      freshDiff: [],
      reason: 'You created triage.yaml by hand before approving.'
    })
    settle(store, schedule, 'applied', { revision: 'rev:after' })
    store.transitionPlan('mpl_triage', 'applying', 'partial', AT + 2_000)

    const review = proposal(
      'mp_review',
      'pipeline_edit',
      { kind: 'pipeline', id: 'delivery' },
      'edit the pipeline delivery',
      [
        'Edit delivery.yaml:',
        '    gate:',
        '      kind: reviewer',
        '-     required: false',
        '+     required: true'
      ]
    )
    store.insert({ ...review, createdAt: AT + 5_000 })
    settle(store, { ...review, createdAt: AT + 5_000 }, 'applied', { revision: 'rev:after' })
  } finally {
    store.close()
  }
}

async function capture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  try {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    const screenshot = testInfo.outputPath('appearance-screenshots', `${name}.png`)
    await mkdir(path.dirname(screenshot), { recursive: true })
    await writeFile(screenshot, Buffer.from(data, 'base64'))
    await testInfo.attach(name, { path: screenshot, contentType: 'image/png' })
  } finally {
    await cdp.detach()
  }
}

test.describe('Mercury changes in Avatar settings', () => {
  test('shows plan progress, where each change landed and its exact before and after', async ({
    electronApp,
    quirkyPage
  }, testInfo) => {
    await waitForSessionReady(quirkyPage)
    seed(await electronApp.evaluate(({ app }) => app.getPath('userData')))
    await quirkyPage.evaluate(() => {
      const state = window.__store!.getState()
      state.openSettingsTarget({ pane: 'avatar', repoId: null })
      state.openSettingsPage()
    })
    const featureTip = quirkyPage.getByRole('dialog', { name: 'Voice Dictation is here' })
    if (await featureTip.isVisible().catch(() => false)) {
      await quirkyPage.getByRole('button', { name: 'Maybe Later' }).click()
    }
    const section = quirkyPage.getByTestId('mercury-changes-setting')
    await section.scrollIntoViewIfNeeded()
    await expect(section).toBeVisible({ timeout: 15_000 })
    const entries = section.getByTestId('mercury-change-entry')
    await expect(entries).toHaveCount(2, { timeout: 15_000 })

    // the newest change first: a standalone pipeline edit that can be restored
    const edit = entries.nth(0)
    await expect(edit).toHaveAttribute('data-kind', 'proposal')
    await expect(edit.getByRole('button', { name: 'Restore' })).toBeVisible()
    // no settings pane lists pipelines, so the pipeline is named without a link
    await expect(edit.getByText('Pipeline delivery', { exact: true })).toBeVisible()
    await expect(edit.getByRole('button', { name: 'Pipeline delivery' })).toHaveCount(0)
    // its card header already names it, so the one item row doesn't repeat the title or status
    await expect(edit.getByText('edit the pipeline delivery')).toHaveCount(1)
    await expect(edit.locator('[data-status="applied"]')).toHaveCount(1)

    const plan = entries.nth(1)
    await expect(plan).toHaveAttribute('data-kind', 'plan')
    await expect(plan.getByText('Set up issue triage for this repository')).toBeVisible()
    await expect(plan.locator('[data-status="partial"]')).toHaveText('Partly applied')
    const items = plan.getByTestId('mercury-change-item')
    await expect(items).toHaveCount(3)
    await expect(items.nth(0).locator('[data-status="applied"]')).toHaveText('Applied')
    await expect(items.nth(1).locator('[data-status="stale"]')).toHaveText('Changed since proposed')
    await expect(
      items.nth(1).getByText('You created triage.yaml by hand before approving.')
    ).toBeVisible()
    await expect(items.nth(1).getByRole('button', { name: 'Retry' })).toBeVisible()
    await expect(items.nth(0).getByRole('button', { name: 'Bot bot_triage' })).toBeVisible()

    await edit.getByRole('button', { name: 'Show the change' }).click()
    const lines = edit.getByTestId('mercury-change-lines')
    await expect(lines).toContainText('-     required: false')
    await expect(lines).toContainText('+     required: true')
    await items.nth(1).getByRole('button', { name: 'Show the change' }).click()
    await expect(items.nth(1).getByTestId('mercury-change-lines')).toContainText('+ id: triage')

    await quirkyPage.evaluate(async () => {
      await window.__store!.getState().updateSettingsOrThrow({ theme: 'dark' })
    })
    await capture(quirkyPage, testInfo, 'mercury-changes-dark')
    await quirkyPage.evaluate(async () => {
      await window.__store!.getState().updateSettingsOrThrow({ theme: 'light' })
    })
    await expect(section).toBeVisible()
    await capture(quirkyPage, testInfo, 'mercury-changes-light')
  })
})
