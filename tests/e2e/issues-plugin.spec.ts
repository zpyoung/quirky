import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { runProcess } from '@quirky/process-host'
import { getQuirkyProfileDirectory } from '../../src/main/quirky-profiles/profile-storage-paths'
import { DEFAULT_LOCAL_QUIRKY_PROFILE_ID } from '../../src/shared/quirky-profiles'
import { buildPlugin, createPlugin } from '../../src/cli/plugin-build'
import { test, expect } from './helpers/quirky-app'
import { linkPilot, pilotVersion } from './helpers/run-history-pilot'

const project = resolve('plugins/issues')
const key = 'quirky.issues'
const present = existsSync(join(project, 'quirky-plugin.json'))
test.skip(!present, 'Optional tracker package is absent')
test.use({
  quirkyAppExtraEnv: {
    QUIRKY_PLUGIN_PROJECT_SCOPES: JSON.stringify({ [key]: ['folder:archive'] })
  },
  profileSetup: {
    prepare: async (directory) => {
      if (!present) {
        return
      }
      const profile = getQuirkyProfileDirectory(DEFAULT_LOCAL_QUIRKY_PROFILE_ID, directory)
      await mkdir(join(profile, 'issues'), { recursive: true })
      const rehearsal = await runProcess({
        program: process.execPath,
        cwd: project,
        env: process.env,
        timeoutMs: 30000,
        args: [
          '--input-type=module',
          '-e',
          `
        import {DatabaseSync} from 'node:sqlite'
        import {readFileSync,renameSync} from 'node:fs'
        import {join} from 'node:path'
        import {setup} from './src/import/setup.mjs'
        const profile=process.argv[1]
        const source=join(profile,'issues')
        const db=new DatabaseSync(join(source,'issues.db'))
        db.exec(readFileSync('src/import/v1.sql','utf8'))
        db.exec("PRAGMA user_version=1; INSERT INTO projects(project_key,prefix) VALUES('folder:archive','ARC')")
        db.close()
        const {approval}=await setup({profile})
        await setup({profile,approval,action:'apply'})
        renameSync(source,join(profile,'old-offline'))
      `,
          profile
        ]
      })
      if (rehearsal.code !== 0) {
        throw new Error(rehearsal.stderr)
      }
    }
  }
})

test('links the issue tracker, edits a detached project and retains an unsent comment on reload', async ({
  quirkyPage: page,
  registerPostElectronShutdownCleanup
}) => {
  test.setTimeout(150000)
  const base = await mkdtemp(join(tmpdir(), 'issue-panel-'))
  registerPostElectronShutdownCleanup(() => rm(base, { recursive: true, force: true }))
  const frame = page.frameLocator('iframe[title="Issues"]')
  try {
    const root = await createPlugin(base, 'issues', 'quirky')
    await cp(project, root, {
      recursive: true,
      filter: (path) => !/(^|\/)(node_modules|sdk|\.quirky)$/.test(path)
    })
    const modules = join(root, 'node_modules')
    await mkdir(join(modules, '@quirky'), { recursive: true })
    await symlink(join(root, 'sdk'), join(modules, '@quirky', 'plugin-sdk'), 'dir')
    await symlink(resolve('node_modules/esbuild'), join(modules, 'esbuild'), 'dir')
    for (const name of ['zod', 'yaml']) {
      await cp(resolve('node_modules', name), join(modules, name), {
        recursive: true,
        dereference: true
      })
    }
    const first = await buildPlugin(root, pilotVersion)
    await linkPilot(page, root)
    await page.evaluate(() => {
      const state = window.__store?.getState()
      state?.openSettingsTarget({ pane: 'plugins', repoId: null })
      state?.openSettingsPage()
    })
    await page.getByRole('tab', { name: /^Installed/ }).click()
    const row = page.locator('[data-plugin-key="quirky.issues"]')
    await row.getByRole('button', { name: 'Review & enable' }).click()
    await page
      .getByRole('dialog', { name: 'Review permissions' })
      .getByRole('button', { name: 'Enable plugin' })
      .click()
    await expect(row).toContainText('Enabled')
    await page.evaluate(() => {
      const state = window.__store?.getState()
      state?.closeSettingsPage()
      state?.openModal('worktree-palette')
    })
    const palette = page
      .getByRole('dialog')
      .filter({ has: page.getByRole('heading', { name: 'Jump to...' }) })
    await palette.getByRole('combobox').fill('Open Issues')
    await palette
      .locator('[data-value="quick-action:plugin-panel:plugin:quirky.issues/tracker"]')
      .click()
    // Native pointer coordinates in hidden Electron can miss a sandboxed frame.
    const click = async (name: string | RegExp) => {
      const button = frame.getByRole('button', { name, exact: typeof name === 'string' })
      await expect(button).toBeVisible()
      await expect(button).toBeEnabled()
      await expect(frame.locator('main')).not.toHaveAttribute('aria-busy', 'true')
      await button.dispatchEvent('click')
    }
    await expect(frame.getByText('No issues here.', { exact: false })).toBeVisible({
      timeout: 20000
    })
    await click('New issue')
    await expect(frame.getByRole('heading', { name: 'New issue' })).toBeVisible()
    await frame.getByLabel('Title', { exact: true }).fill('Remember the selected file')
    await frame.getByLabel('Description').fill('Switching tabs clears the selection.')
    await click('File issue')
    await expect(frame.getByRole('heading', { name: /ARC-1 · Remember/ })).toBeVisible()
    await frame.getByLabel('Comment', { exact: true }).fill('Found the cause')
    await click('Add comment')
    await expect(frame.getByText('Found the cause')).toBeVisible()
    await frame.getByLabel('Comment', { exact: true }).fill('Keep this draft')
    const cdp = await page.context().newCDPSession(page)
    const capture = async (name: string) => {
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
      const dir = test.info().outputPath('appearance-screenshots')
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, `${name}.png`), Buffer.from(data, 'base64'))
    }
    try {
      await capture('issues-detail')
      const started = Date.now()
      await writeFile(join(root, 'src/ui/tracker.html'), '\n<p>New panel revision</p>\n', {
        flag: 'a'
      })
      const changed = await buildPlugin(root, pilotVersion)
      expect(changed.hash).not.toBe(first.hash)
      await expect(frame.getByText('New panel revision')).toBeVisible({ timeout: 30000 })
      await expect(frame.getByLabel('Comment', { exact: true })).toHaveValue('Keep this draft')
      console.log(
        JSON.stringify({
          initial: first.hash,
          changed: changed.hash,
          reloadMs: Date.now() - started
        })
      )
      await click('Back to issues')
      await expect(frame.getByRole('button', { name: /ARC-1.*Remember/ })).toBeVisible()
      await capture('issues-list')
      await click('Decisions')
      await click('New decision')
      await frame.getByLabel('Title', { exact: true }).fill('Persist selection')
      await frame.getByLabel('Related issues').fill('ARC-1')
      await click('Save decision')
      await expect(frame.getByText('Persist selection')).toBeVisible()
      await click(/^Workflows/)
      await click('New workflow')
      await click('Validate')
      await expect(frame.getByText('No validation problems.')).toBeVisible()
      await click('Save rule')
      await expect(frame.getByRole('heading', { name: 'Annotate a new bug' })).toBeVisible()
      await capture('issues-rule')
    } finally {
      await cdp.detach()
    }
  } catch (error) {
    console.log(
      await frame
        .locator('main')
        .innerText({ timeout: 2000 })
        .catch(() => 'Panel unavailable')
    )
    throw error
  }
})
