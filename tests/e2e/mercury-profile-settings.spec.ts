import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { ElectronApplication, Page, TestInfo } from '@stablyai/playwright-test'
import type {
  MercuryAccount,
  MercuryCatalogModel,
  MercuryConnection,
  MercuryConnectionSettings,
  MercuryDestination,
  MercuryProvider
} from '../../src/shared/mercury-connections'
import type { MercuryProfileStatus } from '../../src/shared/mercury-profiles'
import type { MercurySpendSummary } from '../../src/shared/mercury-spend'
import { expect, test } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'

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

async function openAvatarSettings(page: Page): Promise<void> {
  await page.evaluate(() => {
    const state = window.__store!.getState()
    state.openSettingsTarget({ pane: 'avatar', repoId: null })
    state.openSettingsPage()
  })
  const featureTip = page.getByRole('dialog', { name: 'Voice Dictation is here' })
  if (await featureTip.isVisible().catch(() => false)) {
    await page.getByRole('button', { name: 'Maybe Later' }).click()
  }
}

type MockScenario = {
  supported: boolean
  local: boolean
  active: MercuryConnection
  saved: MercuryConnection[]
  readiness?: MercuryProfileStatus['readiness']
  providerFault?: MercuryProfileStatus['providerFault']
  accountsByProvider?: Partial<Record<MercuryProvider, MercuryAccount[]>>
  modelsByProvider?: Partial<Record<MercuryProvider, MercuryCatalogModel[]>>
  delayModelsMs?: number
  busyOnConnect?: boolean
  sharedDayLimitMicros?: number | null
  sharedDayProjectedMicros?: number
  unknownCost?: boolean
}

type MockCallRecord = { method: string; params: unknown }

async function installMercuryRuntimeMock(
  app: ElectronApplication,
  scenario: MockScenario
): Promise<() => Promise<void>> {
  await app.evaluate(({ ipcMain }, cfg) => {
    type InvokeHandler = (
      event: unknown,
      args: { method?: string; params?: Record<string, unknown> }
    ) => unknown
    const registry = Reflect.get(ipcMain, '_invokeHandlers')
    if (!(registry instanceof Map)) {
      throw new Error('Missing runtime:call IPC handler registry')
    }
    const original: InvokeHandler | undefined = registry.get('runtime:call')
    if (typeof original !== 'function') {
      throw new Error('Missing runtime:call IPC handler')
    }

    const calls: MockCallRecord[] = []
    let revision = 1
    let active: MercuryConnection = { ...cfg.active }
    let saved: MercuryConnection[] = cfg.saved.map((entry) => ({ ...entry }))
    let readiness: MercuryProfileStatus['readiness'] = cfg.readiness ?? { state: 'ready' }
    let providerFault: MercuryProfileStatus['providerFault'] = cfg.providerFault ?? null
    let sharedDayLimit: number | null = cfg.sharedDayLimitMicros ?? null
    let profileDayLimit: number | null = null
    let turnLimitMicros: number | null = null
    let unattended = false
    let spendRevision = 1
    let unknownCost = cfg.unknownCost ?? false
    const accountsByProvider: Record<string, MercuryAccount[]> = {
      'openai-codex': [],
      nous: [],
      'minimax-oauth': [],
      'qwen-oauth': [],
      'xai-oauth': [],
      ...cfg.accountsByProvider
    }

    const sameDest = (a: MercuryDestination, b: MercuryDestination): boolean =>
      a.provider === b.provider &&
      (a.accountId ?? '') === (b.accountId ?? '') &&
      (a.endpoint ?? '') === (b.endpoint ?? '') &&
      (a.group ?? '') === (b.group ?? '')

    const buildConnection = (): MercuryConnectionSettings => ({
      active,
      saved,
      revision,
      supported: cfg.supported,
      local: cfg.local,
      limitApplies: sharedDayLimit !== null || profileDayLimit !== null || turnLimitMicros !== null
    })

    const buildAvatarProfile = (): MercuryProfileStatus => ({
      profileKey: 'avatar-test-profile',
      role: 'avatar',
      botId: null,
      engine: 'mercury',
      model: 'claude-sonnet-5-5',
      storeGeneration: 1,
      paused: false,
      archivedAt: null,
      consent: { acceptedAt: Date.now(), revision: 1 },
      credential: {
        present: readiness.state === 'ready',
        fingerprint: readiness.state === 'ready' ? 'abcd1234' : null,
        updatedAt: Date.now()
      },
      readiness,
      providerFault,
      soul: null,
      connection: buildConnection()
    })

    const buildSpendSummary = (): MercurySpendSummary => ({
      currency: 'USD',
      provider: 'anthropic',
      priceVersion: 'test-2026-12',
      shared: [
        {
          period: 'day',
          windowStart: 0,
          windowEnd: 86_400_000,
          limitMicros: sharedDayLimit,
          settledMicros: cfg.sharedDayProjectedMicros ?? 0,
          projectedMicros: cfg.sharedDayProjectedMicros ?? 0,
          uncertainMicros: 0,
          uncertainCalls: 0
        },
        {
          period: 'week',
          windowStart: 0,
          windowEnd: 604_800_000,
          limitMicros: null,
          settledMicros: 0,
          projectedMicros: 0,
          uncertainMicros: 0,
          uncertainCalls: 0
        },
        {
          period: 'month',
          windowStart: 0,
          windowEnd: 2_592_000_000,
          limitMicros: null,
          settledMicros: 0,
          projectedMicros: 0,
          uncertainMicros: 0,
          uncertainCalls: 0
        }
      ],
      profiles: [
        {
          profileKey: 'avatar-test-profile',
          mode: 'hard',
          billing: active.billing,
          unknownCost,
          controls: {
            paused: false,
            unattended,
            turnLimitMicros,
            hardRequired: true,
            revision: spendRevision
          },
          periods: [
            {
              period: 'day',
              windowStart: 0,
              windowEnd: 86_400_000,
              limitMicros: profileDayLimit,
              settledMicros: 0,
              projectedMicros: 0,
              uncertainMicros: 0,
              uncertainCalls: 0
            },
            {
              period: 'week',
              windowStart: 0,
              windowEnd: 604_800_000,
              limitMicros: null,
              settledMicros: 0,
              projectedMicros: 0,
              uncertainMicros: 0,
              uncertainCalls: 0
            },
            {
              period: 'month',
              windowStart: 0,
              windowEnd: 2_592_000_000,
              limitMicros: null,
              settledMicros: 0,
              projectedMicros: 0,
              uncertainMicros: 0,
              uncertainCalls: 0
            }
          ],
          unattendedReady:
            active.billing.kind === 'flat'
              ? unattended
              : unattended && (sharedDayLimit !== null || profileDayLimit !== null)
        }
      ]
    })

    let busyOnConnect = cfg.busyOnConnect ?? false
    Reflect.set(globalThis, '__mercuryMockOriginal', original)
    Reflect.set(globalThis, '__mercuryMockCalls', calls)
    Reflect.set(globalThis, '__mercuryMockControl', {
      addAccount: (provider: MercuryProvider, account: MercuryAccount) => {
        accountsByProvider[provider] = [...(accountsByProvider[provider] ?? []), account]
      },
      setBusy: (next: boolean) => {
        busyOnConnect = next
      }
    })

    const ok = (result: unknown) => ({ ok: true as const, result })
    const fail = (code: string, message: string) => ({
      ok: false as const,
      error: { code, message }
    })

    ipcMain.removeHandler('runtime:call')
    ipcMain.handle('runtime:call', async (event, args) => {
      const method = args?.method ?? ''
      const params: {
        provider?: MercuryProvider
        id?: string
        destination?: MercuryDestination
        connection?: MercuryConnection
        target?: { role: string } | null
        amountMicros?: number | null
        unattended?: boolean
        turnLimitMicros?: number | null
      } = args?.params ?? {}
      if (
        !method.startsWith('mercuryProfiles.') &&
        !method.startsWith('mercuryMigration.') &&
        !method.startsWith('mercurySpend.')
      ) {
        return original(event, args)
      }
      calls.push({ method, params })

      switch (method) {
        case 'mercuryProfiles.list':
          return ok({
            runtime: { available: true },
            consentRevision: 1,
            profiles: [buildAvatarProfile()]
          })
        case 'mercuryMigration.status':
          return ok({
            stage: 'preview',
            previewEnrolled: true,
            decision: 'migrated',
            decidedAt: Date.now(),
            offer: false,
            defaultEngine: 'claude',
            blockers: [],
            slots: [],
            lastRun: null
          })
        case 'mercuryProfiles.accounts': {
          const provider = String(params.provider ?? '')
          return ok(accountsByProvider[provider] ?? [])
        }
        case 'mercuryProfiles.beginLogin': {
          const provider = String(params.provider ?? '')
          if (provider === 'qwen-oauth') {
            return fail('invalid_argument', 'Qwen uses the qwen CLI rather than device login.')
          }
          return ok({
            id: `login-${provider}`,
            url: 'https://auth.example.test/device',
            code: 'ABCD-1234'
          })
        }
        case 'mercuryProfiles.finishLogin': {
          const id = String(params.id ?? '')
          const provider = id.replace(/^login-/, '')
          const created: MercuryAccount = { id: 'acct-new', label: 'Connected · personal' }
          accountsByProvider[provider] = [...(accountsByProvider[provider] ?? []), created]
          return ok(created)
        }
        case 'mercuryProfiles.cancelLogin':
          return ok(undefined)
        case 'mercuryProfiles.models': {
          if (cfg.delayModelsMs) {
            await new Promise<void>((resolve) => setTimeout(resolve, cfg.delayModelsMs))
          }
          const dest = params.destination
          if (!dest) {
            throw new Error('Missing destination')
          }
          return ok(cfg.modelsByProvider?.[dest.provider] ?? [])
        }
        case 'mercuryProfiles.connect': {
          if (busyOnConnect) {
            return fail('failed_precondition', 'Avatar is busy with an active turn.')
          }
          const next = params.connection
          if (!next) {
            throw new Error('Missing connection')
          }
          active = next
          saved = [...saved.filter((entry) => !sameDest(entry, next)), next]
          revision += 1
          readiness = { state: 'ready' }
          providerFault = null
          unknownCost = next.billing.kind === 'token' && !next.billing.rates
          return ok(buildAvatarProfile())
        }
        case 'mercuryProfiles.disconnect': {
          const dest = params.destination
          if (!dest) {
            throw new Error('Missing destination')
          }
          saved = saved.filter((entry) => !sameDest(entry, dest))
          revision += 1
          if (sameDest(active, dest)) {
            readiness = { state: 'blocked', reason: 'credential-missing' }
          }
          return ok(buildAvatarProfile())
        }
        case 'mercurySpend.summary':
          return ok(buildSpendSummary())
        case 'mercurySpend.setLimit': {
          const target = params.target
          const amount = params.amountMicros ?? null
          if (target === null) {
            sharedDayLimit = amount
          } else {
            profileDayLimit = amount
          }
          return ok(buildSpendSummary())
        }
        case 'mercurySpend.setControls': {
          if (typeof params.unattended === 'boolean') {
            unattended = params.unattended
          }
          if (params.turnLimitMicros !== undefined) {
            turnLimitMicros = params.turnLimitMicros
          }
          spendRevision += 1
          return ok(buildSpendSummary().profiles[0])
        }
        default:
          return original(event, args)
      }
    })
  }, scenario)

  return async () => {
    await app.evaluate(({ ipcMain }) => {
      const savedOriginal = Reflect.get(globalThis, '__mercuryMockOriginal')
      if (typeof savedOriginal === 'function') {
        ipcMain.removeHandler('runtime:call')
        ipcMain.handle('runtime:call', (event, ...args) => savedOriginal(event, ...args))
        Reflect.deleteProperty(globalThis, '__mercuryMockOriginal')
      }
    })
  }
}

async function getMockCalls(app: ElectronApplication): Promise<MockCallRecord[]> {
  return app.evaluate(() => {
    const recorded = Reflect.get(globalThis, '__mercuryMockCalls')
    return Array.isArray(recorded) ? recorded : []
  })
}

test.describe('Mercury profile settings', () => {
  test.beforeEach(async ({ quirkyPage }) => {
    await waitForSessionReady(quirkyPage)
  })

  test('keeps Mercury unselectable until a signed, approved release can run here', async ({
    quirkyPage
  }, testInfo) => {
    await openAvatarSettings(quirkyPage)
    const profile = quirkyPage.getByTestId('mercury-profile-avatar')
    await profile.scrollIntoViewIfNeeded()
    await expect(profile).toBeVisible({ timeout: 15_000 })
    const engine = quirkyPage.locator('#avatar-engine')
    await expect(engine).toContainText('Claude')
    await expect(profile).toContainText('Join the Mercury preview on this host to move to Mercury.')

    const preview = quirkyPage.getByRole('switch', { name: 'Try Mercury (preview)' })
    await preview.click()
    await expect(preview).toBeChecked({ timeout: 15_000 })
    await expect(profile).toContainText(
      'No signed Mercury release this Quirky can run is available yet.'
    )
    await engine.click()
    const mercury = quirkyPage.getByRole('option', { name: 'Mercury (preview)' })
    await expect(mercury).toHaveAttribute('aria-disabled', 'true')
    await capture(quirkyPage, testInfo, 'mercury-profile-settings')
    await quirkyPage.keyboard.press('Escape')
    await expect(quirkyPage.getByRole('listbox')).toHaveCount(0)

    await expect(engine).toContainText('Claude')
    await expect(profile.getByTestId('mercury-profile-readiness')).toHaveCount(0)
    await expect(profile.getByRole('switch', { name: 'Allow API charges' })).toHaveCount(0)
  })

  test('covers grouped providers, exact model, review/consent, Qwen CLI, device login, flat vs unknown spend and opt-in', async ({
    electronApp,
    quirkyPage
  }, testInfo) => {
    const anthropicConn: MercuryConnection = {
      provider: 'anthropic',
      model: 'claude-sonnet-5-5',
      protocol: 'messages',
      billing: {
        kind: 'token',
        rates: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 }
      }
    }
    const restore = await installMercuryRuntimeMock(electronApp, {
      supported: true,
      local: true,
      active: anthropicConn,
      saved: [anthropicConn],
      modelsByProvider: {
        anthropic: [
          {
            id: 'claude-sonnet-5-5',
            protocol: 'messages',
            rates: anthropicConn.billing.kind === 'token' ? anthropicConn.billing.rates : undefined
          }
        ],
        openrouter: [{ id: 'openai/gpt-5.4', protocol: 'chat' }],
        'openai-codex': [{ id: 'gpt-5.4', protocol: 'responses' }],
        'qwen-oauth': [{ id: 'qwen3-coder-plus', protocol: 'chat' }],
        custom: [{ id: 'llama3.2', protocol: 'chat' }]
      }
    })

    try {
      await openAvatarSettings(quirkyPage)
      const controls = quirkyPage.getByTestId('mercury-connection-controls')
      await expect(controls).toBeVisible({ timeout: 15_000 })
      await expect(controls.getByTestId('mercury-connection-active')).toContainText(
        'Anthropic · claude-sonnet-5-5'
      )

      // 1. Grouped provider picker + exact model ID + unknown cost without limit + review/consent
      await controls.getByTestId('mercury-connection-provider').click()
      await expect(quirkyPage.getByRole('option', { name: 'OpenRouter' })).toBeVisible()
      await expect(quirkyPage.getByRole('option', { name: 'ChatGPT / Codex' })).toBeVisible()
      await expect(quirkyPage.getByRole('option', { name: 'Qwen' })).toBeVisible()
      await expect(quirkyPage.getByRole('option', { name: 'Local / custom' })).toBeVisible()
      await quirkyPage.getByRole('option', { name: 'OpenRouter' }).click()

      await expect(controls.getByTestId('mercury-connection-cost')).toContainText(
        'Cost unknown. Rates are needed only when a limit applies.'
      )
      await expect(controls.getByTestId('mercury-connection-rates')).toHaveCount(0)

      await controls.locator('#mercury-connection-key').fill('or-test-key-12345')
      await controls.getByTestId('mercury-connection-model').click()
      await quirkyPage.getByRole('option', { name: 'Enter model ID…' }).click()
      await controls.locator('#mercury-connection-exact-model').fill('moonshotai/kimi-k2')

      await controls.getByTestId('mercury-connection-review-btn').click()
      const dialog = quirkyPage.getByTestId('mercury-connection-review-dialog')
      await expect(dialog).toBeVisible()
      await expect(dialog).toContainText('Use OpenRouter · moonshotai/kimi-k2?')
      await expect(dialog).toContainText('Queued messages stay on hold until you review them.')
      await dialog.evaluate(async (node) => {
        await Promise.all(node.getAnimations().map((animation) => animation.finished))
      })
      await capture(quirkyPage, testInfo, 'mercury-provider-review')
      const confirmBtn = dialog.getByRole('button', { name: 'Confirm connection' })
      await expect(confirmBtn).toBeDisabled()
      await dialog.getByRole('checkbox').click()
      await expect(confirmBtn).toBeEnabled()
      await confirmBtn.click()

      await expect(controls.getByTestId('mercury-connection-active')).toContainText(
        'OpenRouter · moonshotai/kimi-k2',
        { timeout: 15_000 }
      )
      // Unknown cost never displays as $0.00
      const avatarSpend = controls.getByTestId('mercury-spend-avatar-test-profile')
      await expect(avatarSpend).toContainText('Cost unknown')
      await expect(avatarSpend.getByTestId('mercury-spend-period-day')).not.toContainText('$0.00')

      // Setting a shared limit reveals rates input on token-billed model without published rates
      const sharedDay = quirkyPage
        .getByTestId('mercury-spend-shared')
        .getByTestId('mercury-spend-period-day')
      await sharedDay.getByRole('textbox', { name: 'Today' }).fill('5')
      await sharedDay.getByRole('button', { name: 'Set limit' }).click()
      await expect(controls.getByTestId('mercury-connection-rates')).toBeVisible({
        timeout: 15_000
      })

      // 2. Device login flow for ChatGPT / Codex (empty state -> beginLogin -> finishLogin -> review)
      await controls.getByTestId('mercury-connection-provider').click()
      await quirkyPage.getByRole('option', { name: 'ChatGPT / Codex' }).click()
      await expect(controls.getByTestId('mercury-connection-empty')).toContainText(
        'No saved account'
      )
      await controls.getByRole('button', { name: 'Sign in to ChatGPT / Codex' }).click()
      await expect(controls.getByTestId('mercury-connection-active')).not.toContainText(
        'ChatGPT / Codex'
      )
      await expect(
        controls.getByText('Account connected. Review changes before using it.')
      ).toBeVisible({
        timeout: 15_000
      })
      await controls.getByTestId('mercury-connection-review-btn').click()
      await dialog.getByRole('checkbox').click()
      await dialog.getByRole('button', { name: 'Confirm connection' }).click()
      await expect(controls.getByTestId('mercury-connection-active')).toContainText(
        'ChatGPT / Codex · gpt-5.4',
        { timeout: 15_000 }
      )

      // Flat billing waives dollar limits and STILL shows unattended opt-in switch
      await expect(avatarSpend).toContainText('No per-token pricing')
      const unattendedSwitch = avatarSpend.getByRole('switch', {
        name: 'Allow work you didn’t send'
      })
      await expect(unattendedSwitch).toBeVisible()
      await expect(unattendedSwitch).toBeEnabled()
      await capture(quirkyPage, testInfo, 'mercury-provider-subscription')
      await unattendedSwitch.click()
      await expect(unattendedSwitch).toBeChecked({ timeout: 15_000 })

      // 3. Qwen CLI flow: empty state -> check Qwen CLI (never calls beginLogin!) -> disconnect
      await controls.getByTestId('mercury-connection-provider').click()
      await quirkyPage.getByRole('option', { name: 'Qwen' }).click()
      await expect(controls.getByTestId('mercury-connection-empty')).toContainText(
        'No Qwen CLI account'
      )
      await electronApp.evaluate(() => {
        const control = Reflect.get(globalThis, '__mercuryMockControl')
        if (control && typeof control === 'object') {
          const addAccount = Reflect.get(control, 'addAccount')
          if (typeof addAccount === 'function') {
            addAccount('qwen-oauth', {
              id: 'qwen-cli-user',
              label: 'qwen-cli-user (CLI)'
            })
          }
        }
      })
      await controls.getByRole('button', { name: 'Check Qwen CLI' }).click()
      await expect(controls.locator('#mercury-connection-account')).toBeVisible({ timeout: 15_000 })
      const calls = await getMockCalls(electronApp)
      expect(
        calls.some(
          (c) =>
            c.method === 'mercuryProfiles.beginLogin' &&
            typeof c.params === 'object' &&
            c.params !== null &&
            Reflect.get(c.params, 'provider') === 'qwen-oauth'
        )
      ).toBe(false)

      // 4. Local / custom endpoint URL change resets billing & key; saved identities switch back
      await controls.getByTestId('mercury-connection-provider').click()
      await quirkyPage.getByRole('option', { name: 'Local / custom' }).click()
      await controls.getByTestId('mercury-connection-billing-kind').click()
      await quirkyPage.getByRole('option', { name: 'No per-token pricing' }).click()
      await controls.locator('#mercury-connection-key').fill('local-secret')
      await controls.locator('#mercury-connection-endpoint').fill('http://127.0.0.1:8080/v1')
      await expect(controls.locator('#mercury-connection-key')).toHaveValue('')
      await expect(controls.getByTestId('mercury-connection-cost')).toContainText(
        'Choose how this endpoint bills before connecting.'
      )

      // Saved connections strip lets us jump back to Anthropic and disconnect
      await controls
        .getByTestId('mercury-connection-saved')
        .getByRole('button', {
          name: /Anthropic/
        })
        .click()
      await controls.getByRole('button', { name: 'Disconnect' }).click()
      await expect(controls.getByText('Disconnected.')).toBeVisible({ timeout: 15_000 })
    } finally {
      await restore()
    }
  })

  test('covers loading, error recovery, quota reset, busy, update fallback and remote read-only states', async ({
    electronApp,
    quirkyPage
  }) => {
    // 1. Error (expired sign-in + quota reset) + Loading + Busy
    const restoreBusyError = await installMercuryRuntimeMock(electronApp, {
      supported: true,
      local: true,
      active: {
        provider: 'openai-codex',
        accountId: 'acct-work',
        model: 'gpt-5.4',
        protocol: 'responses',
        billing: { kind: 'flat' }
      },
      saved: [],
      readiness: {
        state: 'blocked',
        reason: 'credit-exhausted',
        retryAt: Date.now() + 3_600_000
      },
      accountsByProvider: {
        'openai-codex': [{ id: 'acct-work', label: 'Work' }]
      },
      modelsByProvider: {
        'openai-codex': [{ id: 'gpt-5.4', protocol: 'responses' }]
      },
      delayModelsMs: 400,
      busyOnConnect: true
    })

    try {
      await openAvatarSettings(quirkyPage)
      const controls = quirkyPage.getByTestId('mercury-connection-controls')
      await expect(controls.getByTestId('mercury-connection-loading')).toContainText(
        'Looking up models available to your ChatGPT / Codex connection…',
        { timeout: 15_000 }
      )
      await expect(controls.getByTestId('mercury-connection-error')).toContainText(
        'ChatGPT / Codex quota reached',
        { timeout: 15_000 }
      )
      await expect(controls.getByTestId('mercury-connection-error')).toContainText('Resets at')

      await controls.getByTestId('mercury-connection-review-btn').click()
      const dialog = quirkyPage.getByTestId('mercury-connection-review-dialog')
      await dialog.getByRole('checkbox').click()
      await dialog.getByRole('button', { name: 'Confirm connection' }).click()
      await expect(controls.getByTestId('mercury-connection-busy')).toContainText(
        'Avatar is working.'
      )
    } finally {
      await restoreBusyError()
    }

    // 2. Unsupported host (`supported: false`): upgrade advice + legacy Anthropic controls usable
    const restoreUpdate = await installMercuryRuntimeMock(electronApp, {
      supported: false,
      local: true,
      active: {
        provider: 'anthropic',
        model: 'claude-sonnet-5-5',
        protocol: 'messages',
        billing: { kind: 'token' }
      },
      saved: []
    })

    try {
      await quirkyPage.evaluate(() => window.__store!.getState().closeSettingsPage())
      await openAvatarSettings(quirkyPage)
      const profile = quirkyPage.getByTestId('mercury-profile-avatar')
      await expect(profile.getByTestId('mercury-connection-update-required')).toContainText(
        'Mercury update required',
        { timeout: 15_000 }
      )
      await expect(profile.getByLabel('Anthropic API key')).toBeVisible()
      await expect(profile.getByRole('switch', { name: 'Allow API charges' })).toBeVisible()
    } finally {
      await restoreUpdate()
    }

    // 3. Remote client (`supported: true, local: false`): safe summary only, no secret/URL edits
    const restoreRemote = await installMercuryRuntimeMock(electronApp, {
      supported: true,
      local: false,
      active: {
        provider: 'custom',
        endpoint: 'http://localhost:11434/v1',
        model: 'llama3.2',
        protocol: 'chat',
        billing: { kind: 'flat' }
      },
      saved: []
    })

    try {
      await quirkyPage.evaluate(() => window.__store!.getState().closeSettingsPage())
      await openAvatarSettings(quirkyPage)
      const remote = quirkyPage.getByTestId('mercury-connection-remote-summary')
      await expect(remote).toContainText('Local / custom · llama3.2', { timeout: 15_000 })
      await expect(remote).toContainText('can only be changed on the computer running Avatar')
      await expect(quirkyPage.getByTestId('mercury-connection-controls')).toHaveCount(0)
    } finally {
      await restoreRemote()
    }
  })
})
