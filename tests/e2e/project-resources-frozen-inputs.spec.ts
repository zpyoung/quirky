import type { FrameLocator } from '@stablyai/playwright-test'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { savedFile, saveResource } from './helpers/preset-panel'
import { FOLDER_NAME, withPresetApp } from './helpers/preset-workspaces'
import {
  capturePanel,
  folder,
  openResources,
  press,
  project,
  resources,
  showScope,
  tracker,
  withRepository
} from './helpers/project-resources-profile'
import { expect, test } from './helpers/quirky-app'

const present = [resources, tracker].every((key) =>
  existsSync(resolve('plugins', key.slice('quirky.'.length), 'quirky-plugin.json'))
)
test.skip(!present, 'Requires both first-party plugin packages')

const rules = 'Release rules'
const notes = 'Desk notes'
const approved = 'Ship on Tuesday after the review.'
const changed = 'Ship on Friday without a review.'
const secret = 'only-in-the-env-file'
const savedNow =
  "Exact copy saved. Later changes to the source don't affect it. Unsaved changes in an editor aren't included."
const shared = 'Agents can use it now, when someone starts work with it.'

const copiesIn = (frame: FrameLocator) => frame.locator('li[data-copy]')
const feedbackIn = (frame: FrameLocator) => frame.locator('#feedback')
const shownText = (frame: FrameLocator, name: string) =>
  frame.getByRole('region', { name: `Text of the exact copy of ${name} from` })

/** Copies of one file differ only in the time of their name, so each is found by its place. */
const pressOnCopy = (frame: FrameLocator, index: number, action: 'Show' | 'Delete') =>
  copiesIn(frame)
    .nth(index)
    .getByRole('button', { name: `${action} the exact copy of` })
    .dispatchEvent('click')

test('keeps exact copies while their file changes, asks before leaving files out, and ends them', async () => {
  test.setTimeout(300_000)
  await withRepository(async (base, repository) => {
    const file = join(repository, 'docs', 'rules.md')
    await mkdir(join(repository, 'docs'))
    await writeFile(file, `${approved}\n`)
    await withPresetApp(test.info(), { base, repository }, {}, async ({ page, folderPath }) => {
      await writeFile(join(folderPath, 'src', 'logo.bin'), Buffer.from([0x89, 0, 1, 2]))
      await writeFile(join(folderPath, 'src', 'local.env'), `VALUE=${secret}\n`)
      await saveResource(page, project, rules, { ...savedFile('docs/rules.md'), item: 'file' })
      await saveResource(page, folder, notes, {
        kind: 'workspace-path',
        workspaceKey: folder,
        path: 'src',
        item: 'folder'
      })
      const frame = await openResources(page)
      const copies = copiesIn(frame)
      const feedback = feedbackIn(frame)

      await showScope(frame, project)
      await press(frame, `Save an exact copy of ${rules}`)
      await expect(feedback).toHaveText(
        'Only people can use this. Choose Let agents use this first.'
      )
      await press(frame, `Let agents use ${rules}`)
      await expect(feedback).toHaveText(shared)
      await press(frame, `Save an exact copy of ${rules}`)
      await expect(feedback).toHaveText(savedNow, { timeout: 30_000 })
      await expect(copies).toHaveCount(1)
      await expect(copies).toContainText('different from the last commit')
      await expect(copies).toContainText('Not opened yet')
      await expect(shownText(frame, rules)).toHaveText(approved)
      await capturePanel(page, frame, 'exact-copy-saved')

      await writeFile(file, `${changed}\n`)
      await press(frame, `Save an exact copy of ${rules}`)
      await expect(copies).toHaveCount(2)
      await expect(shownText(frame, rules)).toHaveText(changed)
      await expect(feedback).toHaveText(savedNow)
      await press(frame, `Save an exact copy of ${rules}`)
      await expect(feedback).toContainText('You already have this exact copy.')
      await expect(copies).toHaveCount(2)
      await pressOnCopy(frame, 1, 'Show')
      await expect(shownText(frame, rules)).toHaveText(approved)

      await showScope(frame, folder)
      await expect(copies).toHaveCount(0)
      await press(frame, `Let agents use ${notes}`)
      await expect(feedback).toHaveText(shared)
      await press(frame, `Save an exact copy of ${notes}`)
      await expect(frame.locator('.question')).toHaveText(
        '2 files would be left out: 1 not text, 1 may hold secrets. Save the copy without them?',
        { timeout: 30_000 }
      )
      await expect(copies).toHaveCount(0)
      await capturePanel(page, frame, 'exact-copy-partial-folder')
      await press(frame, 'Save without them')
      await expect(feedback).toHaveText(savedNow, { timeout: 30_000 })
      await expect(copies).toContainText(`Files in ${FOLDER_NAME}`)
      await expect(copies).toContainText('Copied without 2 files: 1 not text, 1 may hold secrets')
      await expect(shownText(frame, notes)).toContainText('=== "src/notes.ts" (1 line) ===')
      await expect(frame.locator('main')).not.toContainText(secret)
      await capturePanel(page, frame, 'exact-copy-folder')

      await showScope(frame, project)
      await press(frame, 'All exact copies')
      await expect(copies).toHaveCount(2)
      await pressOnCopy(frame, 1, 'Delete')
      await expect(frame.locator('.question')).toContainText(
        'Loops and pipelines that require it will pause.'
      )
      await capturePanel(page, frame, 'exact-copy-delete')
      await press(frame, 'Delete copy')
      await expect(feedback).toHaveText('Exact copy deleted.')
      const deleted = copies.nth(1)
      await expect(deleted).toContainText('This copy was deleted, so nothing can use it.')
      await expect(deleted.getByRole('button', { name: 'Show the exact copy of' })).toHaveCount(0)

      await press(frame, `Stop letting agents use ${rules}`)
      await expect(frame.locator('.question')).toContainText(
        'This ends 1 exact copy for good. Loops and pipelines that require it will pause.'
      )
      await press(frame, 'Keep to people')
      await expect(feedback).toHaveText('Only people can use it now.')
      await expect(copies.first()).toContainText(
        'This copy is no longer allowed. To use this again, save a new copy.'
      )
      await expect(deleted).toHaveAttribute('data-state', 'deleted')
      await capturePanel(page, frame, 'exact-copy-withdrawn')
    })
  })
})
