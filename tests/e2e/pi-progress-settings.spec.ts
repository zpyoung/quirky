// The Pi-Bolt progress rungs in Chat settings: off by default, climbed from the top
// switch down, and cleared together from the top switch off. Observation, advice and
// bounded recovery are separate settings; none of them may default on.

import { capture } from './helpers/plugin-agent-chat-steps'
import { expect, test } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'

test('Pi-Bolt progress settings start off and climb by rung', async ({ quirkyPage }, testInfo) => {
  await waitForSessionReady(quirkyPage)
  await quirkyPage.evaluate(() => {
    const store = window.__store?.getState()
    store?.openSettingsTarget({
      pane: 'chat',
      repoId: null,
      sectionId: 'chat-progress-observation'
    })
    store?.openSettingsPage()
  })
  const observe = quirkyPage.getByRole('switch', { name: 'Toggle Pi-Bolt progress observation' })
  const advise = quirkyPage.getByRole('switch', { name: 'Toggle Pi-Bolt progress advice' })
  const recover = quirkyPage.getByRole('switch', {
    name: 'Toggle Pi-Bolt bounded recovery escalation'
  })
  await expect(observe).toBeVisible({ timeout: 10_000 })
  await expect(observe).not.toBeChecked()
  await expect(advise).not.toBeChecked()
  await expect(recover).not.toBeChecked()
  await capture(quirkyPage, testInfo, 'pi-progress-defaults-off')

  await recover.click()
  await expect(recover).toBeChecked()
  await expect(observe).toBeChecked()
  await expect(advise).toBeChecked()
  await expect
    .poll(async () => {
      const settings = await quirkyPage.evaluate(async () => window.api.settings.get())
      return [
        settings.piBoltProgressObservation,
        settings.piBoltProgressAdvice,
        settings.piBoltProgressRecovery
      ]
    })
    .toEqual([true, true, true])
  await capture(quirkyPage, testInfo, 'pi-progress-recovery-on')

  await observe.click()
  await expect(observe).not.toBeChecked()
  await expect(advise).not.toBeChecked()
  await expect(recover).not.toBeChecked()
  await expect
    .poll(async () => {
      const settings = await quirkyPage.evaluate(async () => window.api.settings.get())
      return [
        settings.piBoltProgressObservation,
        settings.piBoltProgressAdvice,
        settings.piBoltProgressRecovery
      ]
    })
    .toEqual([false, false, false])
})
