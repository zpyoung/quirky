import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'

test('writes an agent config only after consent and leaves user entries on withdrawal', async ({
  electronApp,
  quirkyPage: page,
  registerPostElectronShutdownCleanup
}) => {
  const root = await mkdtemp(join(tmpdir(), 'quirky-e2e-mcp-file-'))
  registerPostElectronShutdownCleanup(() => rm(root, { recursive: true, force: true }))
  const config = join(root, 'mcp.json')
  const personal = { mcpServers: { personal: { command: '/usr/bin/true' } } }
  await writeFile(config, JSON.stringify(personal))
  await writeFile(
    join(root, 'cursor-agent'),
    '#!/bin/sh\n[ "$1" = mcp ] && [ "$2" = --help ] || exit 1\nprintf "Commands:\\n  list    List servers\\n"\n',
    { mode: 0o700 }
  )
  await electronApp.evaluate((_electron, folder) => {
    process.env.CURSOR_CONFIG_DIR = folder
    process.env.PATH = `${folder}:${process.env.PATH ?? ''}`
  }, root)
  await waitForSessionReady(page)
  await page.evaluate(async () => {
    const state = window.__store?.getState()
    if (!state) {
      throw new Error('Workspace store unavailable')
    }
    const added = await window.api.runtime.call({
      method: 'mcpServers.add',
      params: {
        config: {
          name: 'fixture-host',
          transport: 'http',
          url: 'https://example.test/mcp',
          headers: []
        }
      }
    })
    if (!added.ok) {
      throw new Error(added.error.code)
    }
    state.openSettingsTarget({ pane: 'general', sectionId: 'mcp-servers', repoId: null })
    state.openSettingsPage()
  })
  const toggle = page.getByRole('switch', { name: 'Enable file delivery for Cursor' })
  await expect(toggle).not.toBeChecked()
  await toggle.click()
  await expect(
    page.getByText(`Quirky adds its own entries to ${config}`, { exact: false })
  ).toBeVisible()
  expect(JSON.parse(await readFile(config, 'utf8'))).toEqual(personal)
  await page.getByRole('button', { name: 'Allow file updates' }).click()
  await expect(toggle).toBeChecked()
  const changed = await readFile(config, 'utf8')
  expect(changed).toContain('fixture-host-quirky-')
  expect(changed).not.toContain('https://example.test/mcp')
  await toggle.click()
  await expect(toggle).not.toBeChecked()
  expect(JSON.parse(await readFile(config, 'utf8'))).toEqual(personal)
})
