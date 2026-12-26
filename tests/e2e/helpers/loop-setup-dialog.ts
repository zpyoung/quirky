import { mkdir } from 'node:fs/promises'
import { expect, type Locator, type Page, type TestInfo } from '@stablyai/playwright-test'
import type { LoopSnapshot } from '../../../src/shared/fork-loops/loop-types'
import type { FakeLoopAgent } from './idle-loop-agent'

export async function setAppearance(page: Page, theme: 'dark' | 'light'): Promise<void> {
  await page.evaluate(
    (value) => window.__store?.getState().updateSettingsOrThrow({ theme: value, uiLanguage: 'en' }),
    theme
  )
  const root = expect(page.locator('html'))
  await (theme === 'dark' ? root : root.not).toHaveClass(/\bdark\b/)
}

export async function captureThemes(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await mkdir(testInfo.outputPath('appearance-screenshots'), { recursive: true })
  for (const theme of ['dark', 'light'] as const) {
    await setAppearance(page, theme)
    await page.screenshot({
      path: testInfo.outputPath('appearance-screenshots', `${name}-${theme}.png`),
      animations: 'disabled'
    })
  }
}

export async function press(control: Locator, key: string): Promise<void> {
  await control.focus()
  await control.press(key)
}

export async function enter(form: Locator, label: string, text: string): Promise<void> {
  const field = form.getByLabel(label, { exact: true })
  await field.focus()
  await field.pressSequentially(text)
}

export async function choose(form: Locator, label: string, option: string): Promise<void> {
  await press(form.getByRole('combobox', { name: label }), 'Enter')
  await press(form.page().getByRole('option', { name: option, exact: true }), 'Enter')
}

/** Makes the app start `agent` for Claude, and for Codex when it stands in for that too. */
export async function setFakeLoopAgent(page: Page, agent: FakeLoopAgent): Promise<void> {
  await page.evaluate(
    ({ claude, codex }) =>
      window.__store?.getState().updateSettingsOrThrow({
        uiLanguage: 'en',
        defaultTuiAgent: 'claude',
        agentCmdOverrides: { claude, ...(codex === undefined ? {} : { codex }) }
      }),
    { claude: agent.command, codex: agent.codexCommand }
  )
}

export async function openLoopSetup(page: Page, worktreeId: string): Promise<Locator> {
  await page.evaluate(
    (id) => window.__store?.getState().openLoopSetup({ worktreeId: id }),
    worktreeId
  )
  const dialog = page.getByRole('dialog', { name: 'New loop' })
  await expect(dialog).toBeVisible()
  return dialog
}

/** Types the prompt, whose editor isn't a field that `fill` or `inputValue` can use. */
export async function enterPrompt(dialog: Locator, prompt: string): Promise<void> {
  await dialog.getByRole('textbox', { name: 'Prompt', exact: true }).focus()
  await dialog.page().keyboard.type(prompt)
  // an unnamed loop is called after its prompt, so this shows that the dialog took it
  await expect(dialog.getByRole('textbox', { name: 'Name', exact: true })).toHaveAttribute(
    'placeholder',
    prompt
  )
}

/** Opens the tab a loop works in and returns its rail. A tab's name can start with its status. */
export async function openLoopRail(page: Page, worktreeId: string): Promise<Locator> {
  const rail = page.getByRole('complementary', { name: 'Loop', exact: true })
  // a fresh session or another agent moves the loop to a new tab, also while this looks for it
  await expect(async () => {
    const { tab } = await shownLoop(page, worktreeId)
    await page
      .locator(`[data-testid="sortable-tab"][data-tab-id="${tab?.tabId}"]`)
      .click({ timeout: 5_000 })
    await expect(rail).toBeVisible({ timeout: 5_000 })
  }).toPass({ timeout: 60_000 })
  return rail
}

/** Starts what the dialog holds and returns the loop's rail. */
export async function startLoopFromSetup(
  page: Page,
  dialog: Locator,
  worktreeId: string
): Promise<Locator> {
  await press(dialog.getByRole('button', { name: 'Start loop' }), 'Enter')
  await expect(dialog).toBeHidden({ timeout: 60_000 })
  // a new loop opens its tab in the background
  return openLoopRail(page, worktreeId)
}

/** The rail of the tab a loop ends up in; a fresh session or another agent moves it to a new tab. */
export async function railOnceLoopIs(
  page: Page,
  worktreeId: string,
  state: LoopSnapshot['state']
): Promise<Locator> {
  await expect
    .poll(async () => (await shownLoop(page, worktreeId)).state, { timeout: 420_000 })
    .toBe(state)
  return openLoopRail(page, worktreeId)
}

/** The loop of a worktree as the app shows it. */
export async function shownLoop(page: Page, worktreeId: string): Promise<LoopSnapshot> {
  const loop = await page.evaluate(
    (id) =>
      Object.values(window.__store?.getState().loopsById ?? {}).find(
        ({ worktreeId: owner }) => owner === id
      ),
    worktreeId
  )
  if (!loop) {
    throw new Error('The app shows no loop for this worktree')
  }
  return loop
}
