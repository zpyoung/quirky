import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { ElectronApplication, Page, TestInfo } from '@stablyai/playwright-test'
import { AvatarDatabase } from '../../src/main/avatar/avatar-database'
import { AvatarInboxStore } from '../../src/main/avatar/avatar-inbox-store'
import { getActiveProfileStateLocation } from '../../src/main/persistence/profile-state/profile-state-active-location'
import type { AvatarRule, InboxItem } from '../../src/shared/avatar/avatar-types'
import type { NeedsYouResolution } from '../../src/shared/needs-you/needs-you-types'
import {
  createRuntimeDesktopPairingOffer,
  launchPairedElectronClient
} from './helpers/paired-electron-client'
import { expect, test } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'

const isolatedEnv = { QUIRKY_TELEMETRY_DISABLED: '1', QUIRKY_DIAGNOSTICS_DISABLED: '1' }
test.use({ quirkyAppExtraEnv: isolatedEnv })

const RULE_ID = 'arule_recent_collision'
const HOST_TITLE = 'Owner A finished its review'
const HOST_RULE = 'Keep the owner A review summary'
const VIEWER_TITLE = 'Owner B finished its review'
const VIEWER_RULE = 'Keep the owner B review summary'
const BLANK_TITLE = 'Rule without a label'
const LEGACY_TITLE = 'Rule without a recorded ID'
const USER_TITLE = 'Which draft should we keep?'
const AVATAR_TITLE = 'Avatar answered without a rule'
const SOURCE_TITLE = 'Source withdrew the request'

function seedRecent(userDataDir: string, title: string, label: string, controls = false): void {
  const profile = getActiveProfileStateLocation(userDataDir)
  if (!profile) {
    throw new Error('Recent fixture has no active profile')
  }
  const db = new AvatarDatabase(dirname(profile.dataFile))
  const inbox = new AvatarInboxStore(db)
  const now = Date.now()
  const rule = (id: string, text: string): AvatarRule => ({
    id,
    text,
    kind: 'judgment',
    action: null,
    scope: { kind: 'global', id: null },
    coversKinds: ['ask'],
    state: 'active',
    createdBy: 'user',
    createdAt: now,
    confirmedAt: now,
    removedAt: null
  })
  function saveRule(entry: AvatarRule): void {
    db.write((database) => {
      database
        .prepare('INSERT INTO avatar_rules (id, rule_json, state, updated_ms) VALUES (?, ?, ?, ?)')
        .run(entry.id, JSON.stringify(entry), entry.state, now)
    })
  }
  function saveItem(id: string, title: string, resolution: Omit<NeedsYouResolution, 'at'>): void {
    const item: InboxItem = {
      id,
      kind: 'ask',
      source: { kind: 'ask', id },
      title,
      originalText: title,
      floor: null,
      blocked: true,
      informational: false,
      holdKey: `ask:${id}`,
      directNotice: null,
      hostId: 'local',
      remoteItemId: null,
      summary: null,
      deadlineAt: 0,
      state: resolution.by === 'rule' ? 'settled' : 'resolved',
      batchId: null,
      settledBy: resolution.ruleId ? { ruleId: resolution.ruleId, actions: [] } : null,
      createdAt: now,
      updatedAt: now,
      resolution: { ...resolution, at: now }
    }
    inbox.save(item)
  }
  try {
    saveRule(rule(RULE_ID, label))
    saveItem('itm_collision', title, { by: 'rule', ruleId: RULE_ID })
    if (controls) {
      saveRule(rule('arule_blank', '   '))
      saveItem('itm_blank', BLANK_TITLE, { by: 'rule', ruleId: 'arule_blank' })
      saveItem('itm_legacy', LEGACY_TITLE, { by: 'rule' })
      saveItem('itm_you', USER_TITLE, {
        by: 'you',
        surface: 'desktop',
        reason: 'answered',
        answerLabel: 'Keep draft two'
      })
      saveItem('itm_avatar', AVATAR_TITLE, { by: 'avatar', reason: 'answered' })
      saveItem('itm_source', SOURCE_TITLE, { by: 'source', reason: 'withdrawn' })
    }
  } finally {
    db.close()
  }
}

function row(page: Page, title: string) {
  return page
    .getByTestId('needs-you-panel')
    .getByRole('listitem')
    .filter({
      has: page.getByText(title, { exact: true })
    })
}

function chip(page: Page, title: string) {
  return row(page, title).locator('[data-needs-you-answerer]')
}

async function openRecent(page: Page): Promise<void> {
  await page.locator('[data-rail-tool="needs-you"]').click()
  await page
    .getByTestId('needs-you-panel')
    .getByRole('tab', { name: 'Recent', exact: true })
    .click()
}

async function captureHidden(
  app: ElectronApplication,
  page: Page,
  testInfo: TestInfo,
  name: string
) {
  const window = await app.browserWindow(page)
  expect(await window.evaluate((win) => [win.isVisible(), win.isFocused()])).toEqual([false, false])
  await mkdir(testInfo.outputPath('appearance-screenshots'), { recursive: true })
  const cdp = await page.context().newCDPSession(page)
  try {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    await writeFile(
      testInfo.outputPath('appearance-screenshots', name),
      Buffer.from(data, 'base64')
    )
  } finally {
    await cdp.detach()
  }
  expect(await window.evaluate((win) => [win.isVisible(), win.isFocused()])).toEqual([false, false])
}

test('Recent names only rules in the row owner’s permitted Avatar catalog', async ({
  electronApp,
  quirkyPage: owner
}, testInfo) => {
  test.setTimeout(120_000)
  await waitForSessionReady(owner)
  const profile = await electronApp.evaluate(({ app }) => app.getPath('userData'))
  seedRecent(profile, HOST_TITLE, HOST_RULE, true)
  const snapshots = await owner.evaluate(() =>
    Promise.all([
      window.api.runtime.call({ method: 'needsYou.recent', params: {} }),
      window.api.runtime.call({ method: 'avatar.rules', params: {} })
    ])
  )
  expect(snapshots).toMatchObject([
    {
      ok: true,
      result: {
        items: expect.arrayContaining([
          expect.objectContaining({
            title: HOST_TITLE,
            resolution: expect.objectContaining({ by: 'rule', ruleId: RULE_ID })
          })
        ])
      }
    },
    {
      ok: true,
      result: {
        rules: expect.arrayContaining([expect.objectContaining({ id: RULE_ID, text: HOST_RULE })])
      }
    }
  ])
  await openRecent(owner)
  await expect(chip(owner, HOST_TITLE)).toHaveText(`Avatar · ${HOST_RULE}`)
  await expect(chip(owner, BLANK_TITLE)).toHaveText('Avatar · rule')
  await expect(chip(owner, LEGACY_TITLE)).toHaveText('Avatar · rule')
  await expect(row(owner, USER_TITLE).getByText('Keep draft two', { exact: true })).toBeVisible()
  await expect(chip(owner, USER_TITLE)).toHaveText('You · desktop')
  await expect(chip(owner, AVATAR_TITLE)).toHaveText('Avatar')
  await expect(row(owner, SOURCE_TITLE).getByText('Withdrawn', { exact: true })).toBeVisible()
  await expect(chip(owner, SOURCE_TITLE)).toHaveCount(0)

  const paired = await launchPairedElectronClient(
    await createRuntimeDesktopPairingOffer(owner),
    testInfo,
    'Recent owner A',
    { extraEnv: isolatedEnv }
  )
  try {
    seedRecent(paired.userDataDir, VIEWER_TITLE, VIEWER_RULE)
    await openRecent(paired.page)
    await expect(chip(paired.page, VIEWER_TITLE)).toHaveText(`Avatar · ${VIEWER_RULE}`)
    await expect(chip(paired.page, HOST_TITLE)).toHaveText('Avatar · rule')
    await expect(paired.page.getByText(HOST_RULE, { exact: false })).toHaveCount(0)
    await expect(chip(paired.page, HOST_TITLE)).not.toHaveAttribute('title')
    await expect(chip(paired.page, VIEWER_TITLE)).toBeInViewport()
    await expect(chip(paired.page, HOST_TITLE)).toBeInViewport()
    await captureHidden(paired.app, paired.page, testInfo, 'recent-rule-owner-collision.png')
  } finally {
    await paired.dispose()
  }

  for (const [locale, prefix, generic] of [
    ['es', 'Avatar', 'regla'],
    ['fr', 'Avatar', 'règle'],
    ['ja', 'アバター', 'ルール'],
    ['ko', '아바타', '규칙'],
    ['zh', '化身', '规则']
  ] as const) {
    await test.step(`rule labels in ${locale}`, async () => {
      await owner.evaluate(
        (uiLanguage) => window.__store!.getState().updateSettingsOrThrow({ uiLanguage }),
        locale
      )
      await expect(chip(owner, HOST_TITLE)).toHaveText(`${prefix} · ${HOST_RULE}`)
      await expect(chip(owner, BLANK_TITLE)).toHaveText(`${prefix} · ${generic}`)
    })
  }
  await expect(chip(owner, HOST_TITLE)).toBeInViewport()
  await captureHidden(electronApp, owner, testInfo, 'recent-rule-localized.png')

  const removed = await owner.evaluate(
    (ruleId) =>
      window.api.runtime.call({
        method: 'avatar.ruleRemove',
        params: { ruleId }
      }),
    RULE_ID
  )
  expect(removed).toMatchObject({ ok: true })
  await owner.evaluate(() => window.__store!.getState().updateSettingsOrThrow({ uiLanguage: 'en' }))
  const panel = owner.getByTestId('needs-you-panel')
  await panel.getByRole('tab', { name: 'Needs you', exact: true }).click()
  await panel.getByRole('tab', { name: 'Recent', exact: true }).click()
  await expect(chip(owner, HOST_TITLE)).toHaveText('Avatar · rule')
  await expect(panel.getByText(HOST_RULE, { exact: false })).toHaveCount(0)
})
