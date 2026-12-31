import type { ElectronApplication, Page } from '@stablyai/playwright-test'
import type { MercuryProfileReadiness } from '../../src/shared/mercury-profiles'
import { expect } from './helpers/quirky-app'
import {
  avatarPane,
  captureAvatarWorkspace,
  configureAvatarWorkspace,
  expectAvatarReady,
  installAvatarProvider,
  openAvatarWorkspace,
  test
} from './helpers/avatar-workspace'

const NARROW = { width: 640, height: 1000 }

type Stop =
  | { downReason: 'crashed' }
  | { downReason: 'no-eligible-engine'; readiness: MercuryProfileReadiness }

/**
 * Reports the local Avatar as stopped until it is started again. CI has no provider key, so only
 * these answers are replaced; every other call reaches the real host.
 */
async function stopAvatar(app: ElectronApplication, stop: Stop): Promise<void> {
  await app.evaluate(({ ipcMain }, stop) => {
    type Reply = { ok: boolean; result?: Record<string, unknown> }
    const handlers = Reflect.get(ipcMain, '_invokeHandlers')
    const original = handlers instanceof Map ? handlers.get('runtime:call') : undefined
    if (typeof original !== 'function') {
      throw new Error('Missing runtime:call IPC handler')
    }
    let down = true
    ipcMain.removeHandler('runtime:call')
    ipcMain.handle(
      'runtime:call',
      async (event, args: { method: string; params?: { enabled?: boolean } }) => {
        const reply: Reply = await original(event, args)
        if (args.method === 'avatar.setEnabled' && args.params?.enabled) {
          down = false
        }
        if (!down || !reply.ok) {
          return reply
        }
        if (args.method === 'avatar.state') {
          const session = {
            ...Object(reply.result?.session),
            status: 'down',
            downReason: stop.downReason,
            sessionId: 'stopped-claude-chat',
            tabId: null,
            homeWorkspaceKey: null
          }
          return { ...reply, result: { ...reply.result, session } }
        }
        if (args.method === 'mercuryProfiles.list' && 'readiness' in stop) {
          const { readiness } = stop
          const profiles = Array.isArray(reply.result?.profiles) ? reply.result.profiles : []
          return {
            ...reply,
            result: {
              ...reply.result,
              profiles: profiles.map((profile) =>
                profile.role === 'avatar' ? { ...profile, engine: 'mercury', readiness } : profile
              )
            }
          }
        }
        return reply
      }
    )
  }, stop)
}

const onMercury = (readiness: MercuryProfileReadiness): Stop => ({
  downReason: 'no-eligible-engine',
  readiness
})

const banner = (page: Page) => avatarPane(page).getByTestId('avatar-down-banner')

for (const theme of ['light', 'dark'] as const) {
  test(`says why Mercury can't run the avatar (${theme})`, async ({
    quirkyPage: page,
    electronApp,
    claudeStub
  }, testInfo) => {
    await installAvatarProvider(claudeStub)
    await configureAvatarWorkspace(page, claudeStub, { theme })
    await stopAvatar(electronApp, onMercury({ state: 'blocked', reason: 'connection-required' }))
    await openAvatarWorkspace(page)
    await expect(banner(page).getByRole('button', { name: 'Open settings' })).toBeVisible()
    await expect(banner(page)).toContainText(
      "Mercury can't run the avatar. Reconnect the selected provider in Avatar settings."
    )
    await captureAvatarWorkspace(page, testInfo, `avatar-mercury-down-${theme}-regular-populated`)
    await page.setViewportSize(NARROW)
    await expect(banner(page)).toBeVisible()
    await captureAvatarWorkspace(page, testInfo, `avatar-mercury-down-${theme}-narrow-populated`)
  })
}

test('keeps a long Mercury reason readable, and the keyboard opens Avatar settings', async ({
  quirkyPage: page,
  electronApp,
  claudeStub
}, testInfo) => {
  await installAvatarProvider(claudeStub)
  await configureAvatarWorkspace(page, claudeStub)
  await stopAvatar(electronApp, onMercury({ state: 'blocked', reason: 'credential-rejected' }))
  await openAvatarWorkspace(page)
  await page.setViewportSize(NARROW)
  const settings = banner(page).getByRole('button', { name: 'Open settings' })
  await expect(settings).toBeVisible()
  await expect(banner(page)).toContainText(
    'The provider rejected this connection. Reconnect it in Avatar settings.'
  )
  await captureAvatarWorkspace(page, testInfo, 'avatar-mercury-down-dark-narrow-long')
  await avatarPane(page)
    .getByRole('button', { name: /^Rules/ })
    .focus()
  await expect(async () => {
    await page.keyboard.press('Tab')
    await expect(settings).toBeFocused({ timeout: 250 })
  }).toPass({ timeout: 10_000 })
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('avatar-settings')).toBeVisible()
})

test('restarts by keyboard once the Mercury profile is ready', async ({
  quirkyPage: page,
  electronApp,
  claudeStub
}, testInfo) => {
  await installAvatarProvider(claudeStub)
  await configureAvatarWorkspace(page, claudeStub)
  await stopAvatar(electronApp, onMercury({ state: 'ready' }))
  await openAvatarWorkspace(page)
  const restart = banner(page).getByRole('button', { name: 'Restart' })
  await expect(restart).toBeVisible()
  await expect(banner(page)).toContainText(
    "Mercury is ready, but the avatar isn't running, so loops and agents are reaching you directly."
  )
  await captureAvatarWorkspace(page, testInfo, 'avatar-mercury-down-dark-regular-ready')
  await restart.focus()
  await page.keyboard.press('Enter')
  await expect(banner(page)).toHaveCount(0)
  await expectAvatarReady(page)
})

test('shows the stopped banner this one matches', async ({
  quirkyPage: page,
  electronApp,
  claudeStub
}, testInfo) => {
  await installAvatarProvider(claudeStub)
  await configureAvatarWorkspace(page, claudeStub)
  await stopAvatar(electronApp, { downReason: 'crashed' })
  await openAvatarWorkspace(page)
  await expect(banner(page).getByRole('button', { name: 'Restart' })).toBeVisible()
  await captureAvatarWorkspace(page, testInfo, 'avatar-restart-banner')
})
