import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { TuiAgent } from '../../src/shared/tui-agent'
import { GOLDEN_STUB_AGENTS } from './helpers/golden-stub-agent'
import { expect, test } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'

test('shows the usable default without saving a fallback or launching an agent', async ({
  quirkyPage: page
}, testInfo) => {
  await waitForSessionReady(page)
  await page.evaluate(async () => {
    const store = window.__store!
    await store.getState().updateSettingsOrThrow({
      activeRuntimeEnvironmentId: null,
      defaultTuiAgent: 'codex',
      defaultAgentOpensChat: false,
      disabledTuiAgents: []
    })
    store.setState({ detectedAgentIds: ['claude'] })
    store.getState().openSettingsPage()
    store.getState().openSettingsTarget({ pane: 'agents', repoId: null })
  })
  const section = page.locator('section[data-settings-row]').filter({
    has: page.getByRole('heading', { name: 'Default Agent', exact: true })
  })
  const auto = section.getByRole('button', { name: 'Auto', exact: true })
  const codex = section.getByRole('button', { name: 'Codex', exact: true })
  const claude = section.getByRole('button', { name: 'Claude', exact: true })
  const fallback = section.getByText('Automatic choice: Claude', { exact: true })
  const none = section.getByText('No enabled agents detected on this host.', { exact: true })
  const readSavedDefault = () =>
    page.evaluate(async () => (await window.api.settings.get()).defaultTuiAgent)
  const inventory = GOLDEN_STUB_AGENTS.map(({ id }) => id)
  const updateAvailability = (detected: TuiAgent[], disabled: TuiAgent[] = []) =>
    page.evaluate(
      async ({ detected, disabled }) => {
        const store = window.__store!
        await store.getState().updateSettingsOrThrow({ disabledTuiAgents: disabled })
        store.setState({ detectedAgentIds: detected })
      },
      { detected, disabled }
    )
  const capture = async (name: string) => {
    await section.scrollIntoViewIfNeeded()
    const cdp = await page.context().newCDPSession(page)
    try {
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
      const screenshot = testInfo.outputPath('appearance-screenshots', `${name}.png`)
      await mkdir(path.dirname(screenshot), { recursive: true })
      await writeFile(screenshot, Buffer.from(data, 'base64'))
    } finally {
      await cdp.detach()
    }
  }

  await test.step('the saved agent was not detected', async () => {
    await expect(fallback).toBeVisible()
    await expect(auto).toHaveAttribute('aria-pressed', 'false')
    await expect(claude).toHaveAttribute('aria-pressed', 'false')
    await expect(codex).toHaveCount(0)
    expect(await readSavedDefault()).toBe('codex')
  })
  await test.step('the saved agent is detected, then disabled', async () => {
    await updateAvailability(inventory)
    await expect(codex).toHaveAttribute('aria-pressed', 'true')
    await expect(fallback).toHaveCount(0)
    await updateAvailability(inventory, ['codex'])
    await expect(fallback).toBeVisible()
    await expect(codex).toHaveCount(0)
    expect(await readSavedDefault()).toBe('codex')
    await capture('default-agent-disabled')
  })
  await test.step('the saved agent is removed from the host inventory', async () => {
    await updateAvailability(inventory)
    await expect(codex).toHaveAttribute('aria-pressed', 'true')
    await updateAvailability(['claude'])
    await expect(fallback).toBeVisible()
    expect(await readSavedDefault()).toBe('codex')
  })
  await test.step('the host has no usable agents', async () => {
    await updateAvailability(['claude'], ['claude'])
    await expect(none).toBeVisible()
    await expect(claude).toHaveCount(0)
    await updateAvailability([])
    await expect(none).toBeVisible()
    await expect(fallback).toHaveCount(0)
    await expect(auto).toHaveAttribute('aria-pressed', 'false')
    expect(await readSavedDefault()).toBe('codex')
    await capture('default-agent-none')
  })
  await test.step('the saved agent returns; only an explicit Auto click changes the preference', async () => {
    await updateAvailability(inventory)
    await expect(codex).toHaveAttribute('aria-pressed', 'true')
    await updateAvailability(['claude'])
    await expect(fallback).toBeVisible()
    await auto.click()
    await expect(auto).toHaveAttribute('aria-pressed', 'true')
    await expect(fallback).toBeVisible()
    expect(await readSavedDefault()).toBeNull()
  })
})
