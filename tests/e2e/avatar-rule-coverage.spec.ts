import { dirname } from 'node:path'
import { mkdir } from 'node:fs/promises'
import { AvatarDatabase } from '../../src/main/avatar/avatar-database'
import { AvatarRuleStore } from '../../src/main/avatar/avatar-rule-store'
import { getActiveProfileStateLocation } from '../../src/main/persistence/profile-state/profile-state-active-location'
import { pairedRuntimeConnectionFromOffer } from '../../src/shared/paired-runtime-connection'
import { decodePairingOffer } from '../../src/shared/pairing'
import { sendRemoteRuntimeRequest } from '../../src/shared/remote-runtime-client'
import type { AvatarRulesResult } from '../../src/shared/rpc-contract/avatar-params'
import {
  createDesktopMobilePairingOffer,
  createRuntimeDesktopPairingOffer
} from './helpers/paired-electron-client'
import { pairMobileClient } from './helpers/paired-mobile-client'
import { expect, test } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'

test.use({
  quirkyAppExtraEnv: { QUIRKY_TELEMETRY_DISABLED: '1', QUIRKY_DIAGNOSTICS_DISABLED: '1' }
})

const COVERAGE = ['ask', 'failed'] as const
const SCOPE = { kind: 'repo', id: 'fixture-repo' } as const

test('Rules confirms exactly the displayed coverage, and leaving Rules discards the selection', async ({
  quirkyPage: page,
  electronApp
}, testInfo) => {
  await waitForSessionReady(page)
  await page.setViewportSize({ width: 1200, height: 850 })
  await page.evaluate(() => {
    const store = window.__store?.getState()
    const settings = store?.settings
    if (!store || !settings) {
      throw new Error('Fixture settings are not loaded')
    }
    return store.updateSettings({
      avatar: { enabled: false, engine: { agent: 'claude', model: null }, fallback: null },
      notifications: { ...settings.notifications, enabled: false }
    })
  })
  const folderPath = testInfo.outputPath('Scope Label Fixture')
  await mkdir(folderPath, { recursive: true })
  const project = await page.evaluate(async (path) => {
    const added = await window.api.repos.add({ path, kind: 'folder' })
    if ('error' in added) {
      throw new Error(added.error)
    }
    const setups = await window.api.projects.listHostSetups()
    const setup = setups.find(
      ({ repoId, hostId }) => repoId === added.repo.id && hostId === 'local'
    )
    const projects = await window.api.projects.list()
    const project = projects.find(({ id }) => id === setup?.projectId)
    if (!project) {
      throw new Error('Fixture has no registered folder project')
    }
    return { id: project.id, name: project.displayName }
  }, folderPath)
  const userData = await electronApp.evaluate(({ app }) => app.getPath('userData'))
  const profile = getActiveProfileStateLocation(userData)
  if (!profile) {
    throw new Error('Fixture has no active profile')
  }
  const db = new AvatarDatabase(dirname(profile.dataFile))
  const rules = new AvatarRuleStore(db)
  const propose = (
    text: string,
    kinds: 'both' | 'none' = 'both',
    scope: AvatarRulesResult['rules'][number]['scope'] = SCOPE
  ) =>
    rules.add(
      {
        text,
        kind: 'judgment',
        action: null,
        scope,
        coversKinds: kinds === 'both' ? [...COVERAGE] : []
      },
      'avatar'
    )
  try {
    const full = propose('Give routine questions and failures a second look')
    const narrow = propose('Use the standard triage checklist')
    const empty = propose('Record the preference without handling items')
    const unbound = propose('Keep the tone concise', 'none')
    const phoneRule = propose('Try the phone confirmation')
    const projectScope = { kind: 'project', id: project.id } as const
    const noOwnerScope = { kind: 'project', id: 'project:retired-fixture' } as const
    const named = propose('Keep this folder checklist', 'none', projectScope)
    const unresolved = propose('Use the old project checklist', 'none', noOwnerScope)
    const phone = pairMobileClient(await createDesktopMobilePairingOffer(page))
    try {
      const read = async (id: string) =>
        (await phone.call<AvatarRulesResult>('avatar.rules')).rules.find((rule) => rule.id === id)
      const openRules = async () => {
        const pane = page.getByTestId('avatar-pane')
        if (!(await pane.isVisible())) {
          await page.locator('[data-rail-tool="avatar"]').click()
        }
        await expect(pane.getByRole('textbox', { name: 'Message the avatar' })).toBeDisabled()
        await pane.getByRole('button', { name: /^Rules \(/ }).click()
        await expect(page.getByTestId('avatar-rules-view')).toBeVisible()
      }
      const row = (text: string) => page.getByTestId('avatar-rule-row').filter({ hasText: text })
      const kind = (text: string, name: string) =>
        row(text).getByRole('button', { name, exact: true })
      const confirm = (text: string) =>
        row(text).getByRole('button', { name: 'Confirm', exact: true })
      const snapshot = (name: string) =>
        page.getByTestId('avatar-rules-view').screenshot({
          path: testInfo.outputPath('appearance-screenshots', name),
          animations: 'disabled'
        })

      await openRules()
      await page
        .getByTestId('avatar-rules-view')
        .getByRole('button', { name: 'Avatar', exact: true })
        .click()
      await expect(
        page.getByTestId('avatar-pane').getByRole('textbox', { name: 'Message the avatar' })
      ).toBeDisabled()
      await page.getByTestId('avatar-pane').screenshot({
        path: testInfo.outputPath('appearance-screenshots', 'avatar-no-exact-session.png'),
        animations: 'disabled'
      })
      await openRules()
      await expect(kind(full.text, 'Question')).toHaveAttribute('aria-pressed', 'true')
      await expect(row(named.text).getByTestId('avatar-rule-scope')).toHaveText(
        `project: ${project.name}`
      )
      await expect(row(unresolved.text).getByTestId('avatar-rule-scope')).toHaveText(
        'project unavailable'
      )
      const ownerSnapshot = await phone.call<AvatarRulesResult>('avatar.rules')
      expect(ownerSnapshot.projectScopeNames).toEqual({ [project.id]: project.name })
      expect(await read(named.id)).toEqual(named)
      expect(await read(unresolved.id)).toEqual(unresolved)
      await row(unresolved.text).scrollIntoViewIfNeeded()
      await snapshot('avatar-project-scope-labels.png')
      await row(full.text).scrollIntoViewIfNeeded()
      await expect(kind(full.text, 'Failed')).toHaveAttribute('aria-pressed', 'true')
      await expect(row(unbound.text)).toContainText('Ask the avatar to suggest it again')
      await expect(row(unbound.text).getByTestId('avatar-rule-coverage-picker')).toHaveCount(0)
      await snapshot('avatar-rules-complete.png')
      await kind(narrow.text, 'Failed').click()
      await expect(kind(narrow.text, 'Failed')).toHaveAttribute('aria-pressed', 'false')
      await snapshot('avatar-rules-narrowed.png')
      await page
        .getByTestId('avatar-rules-view')
        .getByRole('button', { name: 'Avatar', exact: true })
        .click()
      await expect(page.getByTestId('avatar-rules-view')).toBeHidden()
      expect(await read(narrow.id)).toEqual(narrow)
      await openRules()
      await expect(kind(narrow.text, 'Failed')).toHaveAttribute('aria-pressed', 'true')

      await confirm(full.text).click()
      await expect(row(full.text).getByTestId('avatar-rule-coverage')).toHaveText(
        'Can settle:QuestionFailed'
      )
      expect(await read(full.id)).toMatchObject({
        state: 'active',
        coversKinds: COVERAGE,
        scope: SCOPE
      })
      await kind(narrow.text, 'Failed').click()
      await confirm(narrow.text).click()
      await expect(row(narrow.text).getByTestId('avatar-rule-coverage')).toHaveText(
        'Can settle:Question'
      )
      expect(await read(narrow.id)).toMatchObject({
        state: 'active',
        coversKinds: ['ask'],
        scope: SCOPE
      })
      await kind(empty.text, 'Question').click()
      await kind(empty.text, 'Failed').click()
      await expect(row(empty.text)).toContainText(
        'With nothing chosen, this rule can’t settle anything.'
      )
      await confirm(empty.text).click()
      await expect(row(empty.text)).toContainText('Ask the avatar to suggest it again')
      expect(await read(empty.id)).toMatchObject({ state: 'active', coversKinds: [], scope: SCOPE })
      await snapshot('avatar-rules-saved.png')

      const check = (params: object) => phone.request('avatar.ruleConfirm', params)
      const rejected = { ok: false, error: { data: { reason: 'rule_scope' } } }
      expect(await check({ ruleId: phoneRule.id })).toMatchObject(rejected)
      expect(await check({ ruleId: phoneRule.id, coversKinds: ['loop-paused'] })).toMatchObject(
        rejected
      )
      expect(
        await check({
          ruleId: phoneRule.id,
          coversKinds: ['ask'],
          scope: { kind: 'global', id: null }
        })
      ).toMatchObject(rejected)
      const runtimeOffer = await createRuntimeDesktopPairingOffer(page)
      const runtime = pairedRuntimeConnectionFromOffer(decodePairingOffer(runtimeOffer.pairingUrl))
      expect(
        await sendRemoteRuntimeRequest(
          runtime,
          'avatar.ruleConfirm',
          { ruleId: phoneRule.id, coversKinds: ['ask'] },
          15_000
        )
      ).toMatchObject({
        ok: false,
        error: { data: { reason: 'caller_not_allowed' } }
      })
      expect(await read(phoneRule.id)).toEqual(phoneRule)
      expect(await check({ ruleId: phoneRule.id, coversKinds: ['failed'] })).toMatchObject({
        ok: true,
        result: {
          rule: { id: phoneRule.id, state: 'active', coversKinds: ['failed'], scope: SCOPE }
        }
      })
      expect(await check({ ruleId: phoneRule.id, coversKinds: [...COVERAGE] })).toMatchObject(
        rejected
      )
      expect(await read(phoneRule.id)).toMatchObject({
        state: 'active',
        coversKinds: ['failed'],
        scope: SCOPE
      })
    } finally {
      phone.dispose()
    }
  } finally {
    db.close()
  }
})
