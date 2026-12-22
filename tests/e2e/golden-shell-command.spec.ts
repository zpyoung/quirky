import { test, expect } from './helpers/quirky-app'
import { ensureTerminalVisible } from './helpers/store'
import {
  focusActiveTerminalInput,
  getTerminalContent,
  waitForActivePanePtyId,
  waitForActiveTerminalManager
} from './helpers/terminal'

const CSI_REPLY_RE = /997;[12]n/

test('seeded project terminal runs a typed shell command @golden', async ({ quirkyPage }) => {
  await ensureTerminalVisible(quirkyPage, 30_000)
  await waitForActiveTerminalManager(quirkyPage, 30_000)
  await waitForActivePanePtyId(quirkyPage, 30_000)
  expect(await getTerminalContent(quirkyPage)).not.toMatch(CSI_REPLY_RE)

  const marker = `quirky-e2e-alive-${Date.now()}`
  await focusActiveTerminalInput(quirkyPage)
  await quirkyPage.keyboard.type(`echo ${marker}`)
  await quirkyPage.keyboard.press('Enter')
  await expect
    .poll(async () => (await getTerminalContent(quirkyPage)).split(marker).length - 1, {
      message: 'marker should appear in both the echoed command and command output'
    })
    .toBeGreaterThanOrEqual(2)

  const finalBuffer = await getTerminalContent(quirkyPage, 8_000)
  expect(finalBuffer).not.toMatch(CSI_REPLY_RE)
})
