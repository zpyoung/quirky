import { test, expect } from './helpers/quirky-app'
import { ensureTerminalVisible, waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import {
  execInTerminal,
  focusActiveTerminalInput,
  getTerminalContent,
  waitForActivePanePtyId,
  waitForActiveTerminalManager
} from './helpers/terminal'

test('terminal search counts real matches and repeat find selects the query', async ({
  quirkyPage
}, testInfo) => {
  await waitForSessionReady(quirkyPage)
  await waitForActiveWorktree(quirkyPage)
  await ensureTerminalVisible(quirkyPage)
  await waitForActiveTerminalManager(quirkyPage, 30_000)
  const ptyId = await waitForActivePanePtyId(quirkyPage)
  for (let line = 0; line < 3; line++) {
    await execInTerminal(quirkyPage, ptyId, 'echo quirky-search-proof')
  }
  await expect
    .poll(
      async () =>
        (await getTerminalContent(quirkyPage))
          .split(/\r?\n/)
          .filter((line) => line.trim() === 'quirky-search-proof').length
    )
    .toBe(3)
  await focusActiveTerminalInput(quirkyPage)
  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'
  await quirkyPage.keyboard.press(`${modifier}+f`)
  const search = quirkyPage.locator('[data-terminal-search-root]')
  const input = search.locator('input')
  await expect(input).toBeFocused()
  await search.getByTitle('Regex', { exact: true }).click()
  const query = '^quirky-search-proof$'
  await input.fill(query)
  await expect(search).toContainText(/[1-3]\/3/)
  const initialCount = await search.innerText()
  await input.press('Enter')
  await expect.poll(() => search.innerText()).not.toBe(initialCount)
  await quirkyPage.screenshot({ path: testInfo.outputPath('search-results.png') })

  let current = Number(/([1-3])\/3/.exec(await search.innerText())?.[1])
  const expectStep = async (offset: 1 | -1): Promise<void> => {
    current = ((current - 1 + offset + 3) % 3) + 1
    await expect(search).toContainText(`${current}/3`)
  }
  // A full lap backwards, so one step wraps from the first match to the last.
  for (let step = 0; step < 3; step++) {
    await input.press('Shift+Enter')
    await expectStep(-1)
  }
  await input.press(`${modifier}+g`)
  await expectStep(1)
  await input.press(`${modifier}+Shift+g`)
  await expectStep(-1)
  await focusActiveTerminalInput(quirkyPage)
  await quirkyPage.keyboard.press(`${modifier}+g`)
  await expectStep(1)
  await quirkyPage.keyboard.press(`${modifier}+Shift+g`)
  await expectStep(-1)
  // Enter continues from the match the shortcuts left selected.
  await input.press('Enter')
  await expectStep(1)
  await input.press('ArrowLeft')
  await quirkyPage.keyboard.press(`${modifier}+f`)
  await expect(input).toBeFocused()
  await expect
    .poll(() =>
      input.evaluate((element: HTMLInputElement) => ({
        start: element.selectionStart,
        end: element.selectionEnd
      }))
    )
    .toEqual({ start: 0, end: query.length })
  await quirkyPage.screenshot({ path: testInfo.outputPath('search-query-selected.png') })
  await input.fill('no-such-search-result-314159')
  await expect(search).toContainText('No results')
  await input.press('Escape')
  await expect(search).toBeHidden()
})
