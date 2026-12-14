// The avatar's own steps in the signed journeys: turning it on through your switch and seeing the
// host run it, its briefing as the only call so far, and closing host notices over its chat.
import type { Locator, Page } from '@stablyai/playwright-test'
import { MERCURY_SUPERVISOR_AGENT } from '../../../src/shared/mercury-profiles'
import { expect } from '../helpers/quirky-app'
import type { JourneyMessagesProvider } from './journey-messages-provider'
import { call } from './signed-migration-steps'

/** Your switch turns the avatar on, and the host itself is seen running its chat on Mercury. */
export async function turnAvatarOn(page: Page): Promise<void> {
  const enabled = page.locator('#avatar-enabled')
  if (!(await enabled.isChecked())) {
    await expect(enabled).toBeEnabled({ timeout: 15_000 })
    await enabled.click()
    await expect
      .poll(() => avatarSwitchState(page, enabled), {
        timeout: 30_000,
        message: 'turning the avatar on'
      })
      .toBe('on')
  }
  // the saved switch is not the proof: the host itself runs the avatar's chat on Mercury
  await expect
    .poll(
      async () => {
        const state = await call(page, 'avatar.state', {})
        const session =
          typeof state === 'object' && state !== null ? Reflect.get(state, 'session') : null
        return typeof session === 'object' && session !== null
          ? { status: Reflect.get(session, 'status'), engine: Reflect.get(session, 'engine') }
          : null
      },
      { timeout: 60_000, message: 'the avatar runs on Mercury' }
    )
    .toEqual({ status: 'running', engine: MERCURY_SUPERVISOR_AGENT })
}

/** Your switch turns the avatar off, and the host itself reports it down, so no engine runs it. */
export async function turnAvatarOff(page: Page): Promise<void> {
  const enabled = page.locator('#avatar-enabled')
  if (await enabled.isChecked()) {
    await enabled.click()
    await expect
      .poll(() => avatarSwitchState(page, enabled), {
        timeout: 30_000,
        message: 'turning the avatar off'
      })
      .toBe('off')
  }
  await expect
    .poll(
      async () => {
        const state = await call(page, 'avatar.state', {})
        const session =
          typeof state === 'object' && state !== null ? Reflect.get(state, 'session') : null
        return typeof session === 'object' && session !== null
          ? Reflect.get(session, 'status')
          : null
      },
      { timeout: 60_000, message: 'the avatar is down' }
    )
    .toBe('down')
}

/**
 * Waits until the only call the provider has seen is the avatar's briefing, the first turn your
 * switch sent when it turned the avatar on, answered without any tool. What the scenario causes
 * from here is counted after it. Compares a summary only, never a request's text or key.
 */
export async function expectOnlyAvatarBriefing(provider: JourneyMessagesProvider): Promise<void> {
  await expect
    .poll(
      () =>
        provider.requests.map((request) => ({
          briefing: request.typed.startsWith(AVATAR_BRIEFING_OPENING),
          scenario: request.scenario,
          toolResults: request.toolResults.length
        })),
      { timeout: 60_000, message: 'only the avatar briefing reached the provider' }
    )
    .toEqual([{ briefing: true, scenario: null, toolResults: 0 }])
}

const AVATAR_BRIEFING_OPENING = "You are the user's avatar:"

/** Waits until a profile's Memory and skills has its owner's answer, not the loading or down text. */
export async function learningLoaded(learning: Locator): Promise<void> {
  await expect(learning.getByTestId('mercury-learning-features')).toBeVisible({ timeout: 120_000 })
  await expect(learning.getByTestId('mercury-learning-down')).toHaveCount(0)
}

/** 'on', or what Settings and the avatar itself say when it isn't: the alert you would read and
 *  the avatar's status, engine and down reason, never any key or message. */
async function avatarSwitchState(page: Page, enabled: Locator): Promise<string> {
  if (await enabled.isChecked()) {
    return 'on'
  }
  const alert = page.getByTestId('avatar-settings').getByRole('alert')
  const said = (await alert.count()) > 0 ? ((await alert.first().textContent()) ?? '') : null
  const state = await call(page, 'avatar.state', {}).catch((error: unknown) => String(error))
  const session = typeof state === 'object' && state !== null ? Reflect.get(state, 'session') : null
  const avatar =
    typeof session === 'object' && session !== null
      ? {
          status: Reflect.get(session, 'status'),
          engine: Reflect.get(session, 'engine'),
          downReason: Reflect.get(session, 'downReason')
        }
      : state
  return JSON.stringify({ switch: 'off', alert: said, avatar })
}

/** Notices the runner's host raises over the chat, which you'd close with their own × button. */
const HOST_NOTICES = ['Phone paired', 'macOS is blocking Quirky notifications']

/** Closes each host notice showing, as you would, and waits until it is gone. */
export async function dismissHostNotices(page: Page): Promise<void> {
  for (const title of HOST_NOTICES) {
    const notice = page.locator('[data-sonner-toast]').filter({ hasText: title })
    for (const shown of await notice.all()) {
      if (await shown.isVisible().catch(() => false)) {
        await shown.getByRole('button', { name: 'Close toast' }).click()
      }
    }
    await expect(notice).toHaveCount(0, { timeout: 15_000 })
  }
}
