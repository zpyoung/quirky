import { expect, test } from './helpers/quirky-app'
import type { Page } from '@stablyai/playwright-test'

type MeterFixture = {
  level: number
  isSpeaking: boolean
  isClipping: boolean
}

async function setDictationVisualState(
  page: Page,
  state: 'listening' | 'stopping',
  meter: MeterFixture,
  tentative = ''
): Promise<void> {
  await page.evaluate(
    ({ dictationState, transcript }) => {
      const store = window.__store
      if (!store) {
        throw new Error('Expected the E2E store to be exposed')
      }
      store.setState({
        dictationState,
        liveText: { committed: '', tentative: transcript, speechPending: false }
      })
    },
    { dictationState: state, transcript: tentative }
  )
  await page.waitForFunction(() => Boolean(window.__dictationMeterE2E))
  await page.evaluate((dictationMeter) => {
    window.__dictationMeterE2E?.publish(dictationMeter)
  }, meter)
}

async function pauseForRecordedProof(page: Page): Promise<void> {
  if (process.env.QUIRKY_E2E_RECORD_VIDEO === '1') {
    await page.waitForTimeout(700)
  }
}

test('dictation grapes react across the visible recording lifecycle', async ({ quirkyPage }) => {
  const quiet = { level: 0, isSpeaking: false, isClipping: false }
  await setDictationVisualState(quirkyPage, 'listening', quiet)

  const indicator = quirkyPage.getByTestId('dictation-indicator')
  const status = indicator.getByRole('status')
  await expect(indicator).toBeVisible()
  const grapes = indicator.getByTestId('dictation-grapes')
  const firstGrape = grapes.locator('span').first()
  await expect(status).toHaveText('Listening…')
  await expect(grapes.locator('span')).toHaveCount(9)
  await expect(indicator.getByRole('button', { name: 'Finish' })).toBeVisible()
  await quirkyPage.emulateMedia({ reducedMotion: 'reduce' })
  await expect(firstGrape).toHaveCSS('transition-property', 'none')
  const quietTransform = await firstGrape.evaluate((node) => getComputedStyle(node).transform)
  await quirkyPage.emulateMedia({ reducedMotion: 'no-preference' })
  await pauseForRecordedProof(quirkyPage)

  const speaking = {
    level: 0.76,
    isSpeaking: true,
    isClipping: false
  }
  await setDictationVisualState(quirkyPage, 'listening', speaking)
  await expect(firstGrape).not.toHaveCSS('transform', quietTransform)
  await pauseForRecordedProof(quirkyPage)

  const clipping = { ...speaking, level: 1, isClipping: true }
  await setDictationVisualState(quirkyPage, 'listening', clipping)
  await expect(status).toHaveText('Too loud')
  await expect(grapes).toHaveClass(/text-destructive/)
  await pauseForRecordedProof(quirkyPage)

  await setDictationVisualState(
    quirkyPage,
    'listening',
    speaking,
    'The visualizer follows every word without covering the workspace.'
  )
  await expect(
    quirkyPage.getByText('The visualizer follows every word without covering the workspace.')
  ).toBeVisible()
  await expect(status).toHaveText('Listening…')
  await pauseForRecordedProof(quirkyPage)

  await setDictationVisualState(quirkyPage, 'stopping', quiet)
  await expect(status).toHaveText('Finishing…')
  await expect(indicator.getByRole('button', { name: 'Finish' })).toHaveCount(0)
  await pauseForRecordedProof(quirkyPage)
})
