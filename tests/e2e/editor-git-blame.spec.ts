import { execFileSync } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test, expect } from './helpers/quirky-app'
import { getActiveWorktreeContext } from './helpers/markdown-editor-fixture'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'

test('editor blame shows the committed author after undo and opens the commit diff', async ({
  quirkyPage
}) => {
  await waitForSessionReady(quirkyPage)
  await waitForActiveWorktree(quirkyPage)
  const { rootPath, worktreeId } = await getActiveWorktreeContext(quirkyPage)
  const relativePath = 'editor-blame-fixture.txt'
  const filePath = path.join(rootPath, relativePath)
  await writeFile(filePath, 'authored line')
  execFileSync('git', ['add', '--', relativePath], { cwd: rootPath })
  execFileSync(
    'git',
    [
      '-c',
      'user.name=Blame Fixture Author',
      '-c',
      'user.email=blame@example.com',
      '-c',
      'commit.gpgSign=false',
      'commit',
      '-qm',
      'Add tracked blame fixture',
      '--',
      relativePath
    ],
    { cwd: rootPath }
  )

  await quirkyPage.evaluate(
    ({ filePath, relativePath, worktreeId }) => {
      const store = window.__store
      if (!store) {
        throw new Error('Editor store unavailable')
      }
      store
        .getState()
        .openFile({ filePath, relativePath, worktreeId, language: 'plaintext', mode: 'edit' })
    },
    { filePath, relativePath, worktreeId }
  )
  const blame = quirkyPage.getByRole('button', { name: /Open commit: Blame Fixture Author/ })
  await expect(blame).toBeVisible({ timeout: 25_000 })
  const code = quirkyPage.locator('.monaco-editor').first()
  await code.click()
  await quirkyPage.keyboard.press('ControlOrMeta+End')
  await quirkyPage.keyboard.type('!')
  await expect(blame).toHaveCount(0)
  await quirkyPage.keyboard.press('ControlOrMeta+z')
  await expect(blame).toBeVisible()
  await blame.click()
  await expect(
    quirkyPage.getByText('Add tracked blame fixture', { exact: true }).first()
  ).toBeVisible()
})
