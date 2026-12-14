import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { buildPlugin, createPlugin } from '../../src/cli/plugin-build'
import { expect, test } from './helpers/quirky-app'
import { linkPilot, pilotVersion } from './helpers/run-history-pilot'

test('opens and reuses a notebook through an approved panel shortcut and revokes it on disable', async ({
  quirkyPage: page,
  registerPostElectronShutdownCleanup
}) => {
  test.setTimeout(120000)
  const base = await mkdtemp(join(tmpdir(), 'notebook-shortcut-'))
  registerPostElectronShutdownCleanup(() => rm(base, { recursive: true, force: true }))
  const root = await createPlugin(base, 'notebook', 'lab')
  const modules = join(root, 'node_modules')
  await mkdir(join(modules, '@quirky'), { recursive: true })
  await symlink(join(root, 'sdk'), join(modules, '@quirky', 'plugin-sdk'), 'dir')
  await symlink(resolve('node_modules/esbuild'), join(modules, 'esbuild'), 'dir')
  const manifestPath = join(root, 'quirky-plugin.json')
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  manifest.requires['panels.shortcuts'] = 1
  manifest.contributes.commands.push({
    id: 'compose',
    title: 'Write a note',
    context: 'worktree',
    openPanel: 'home'
  })
  manifest.contributes.keybindings = [{ command: 'compose', key: 'Mod+Alt+J' }]
  await writeFile(manifestPath, JSON.stringify(manifest))
  await writeFile(
    join(root, 'src', 'ui', 'home.html'),
    `<!-- quirky:inline theme.css -->
<main class="quirky-panel"><h1>Notebook</h1><p role="status"></p></main>
<!-- quirky:inline home.js -->`
  )
  await writeFile(
    join(root, 'src', 'ui', 'home.js'),
    `
    import {onPanelCommand} from '@quirky/plugin-sdk/panel'
    let count = 0
    onPanelCommand(id => {
      if (id === 'compose') document.querySelector('p').textContent = 'Draft ' + (++count)
    })
  `
  )
  await buildPlugin(root, pilotVersion)
  await linkPilot(page, root)
  const chord = () =>
    page.evaluate(
      (mac) =>
        !document.body.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'j',
            code: 'KeyJ',
            ctrlKey: !mac,
            metaKey: mac,
            altKey: true,
            bubbles: true,
            cancelable: true
          })
        ),
      process.platform === 'darwin'
    )
  expect(await chord()).toBe(false)
  const key = 'lab.notebook'
  await page.evaluate(async (pluginKey) => {
    const entry = (await window.api.plugins.list()).find((p) => p.pluginKey === pluginKey)
    if (!entry?.consentFingerprint) {
      throw new Error(entry?.error ?? 'Missing notebook')
    }
    await window.api.plugins.consent({
      pluginKey,
      reviewedFingerprint: entry.consentFingerprint,
      decision: 'approve'
    })
  }, key)
  await expect.poll(chord).toBe(true)
  const frame = page.frameLocator('iframe[title="notebook"]')
  await expect(frame.getByRole('status')).toHaveText('Draft 1', { timeout: 15000 })
  expect(await chord()).toBe(true)
  await expect(frame.getByRole('status')).toHaveText('Draft 2')
  await expect(page.locator('iframe[title="notebook"]')).toHaveCount(1)
  const cdp = await page.context().newCDPSession(page)
  try {
    const dir = test.info().outputPath('appearance-screenshots')
    await mkdir(dir, { recursive: true })
    await cdp.send('Page.captureScreenshot', { format: 'png' })
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    await writeFile(join(dir, 'notebook-shortcuts.png'), Buffer.from(data, 'base64'))
  } finally {
    await cdp.detach()
  }
  await page.evaluate(
    (pluginKey) => window.api.plugins.setEnabled({ pluginKey, enabled: false }),
    key
  )
  await expect(page.locator('iframe[title="notebook"]')).toHaveCount(0)
  expect(await chord()).toBe(false)
})
