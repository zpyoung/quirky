/**
 * The candidate checkpoints dialog as a person sees it: header button, explicit record,
 * preview with diff and losses, the not-owned say-so, explicit confirm, and a disposable
 * copy made and cleaned up. Screenshots are attached per step (capture()).
 */

import { execFileSync } from 'node:child_process'
import { readFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Locator } from '@stablyai/playwright-test'
import { createPiBoltStandIn } from './helpers/plugin-agent-stub'
import {
  capture,
  expectIdle,
  openNewChat,
  send,
  startQuirky,
  type Quirky
} from './helpers/plugin-agent-chat-steps'
import { expect } from './helpers/quirky-app'
import { test } from './helpers/structured-claude-stub'

async function openCandidates(chat: Locator): Promise<Locator> {
  await chat.getByRole('button', { name: 'Candidates' }).click()
  const dialog = chat.page().getByRole('dialog', { name: 'Candidate checkpoints' })
  await expect(dialog).toBeVisible({ timeout: 30_000 })
  return dialog
}

test('record, preview the loss, confirm, and clean up a copy from the dialog', async ({
  claudeStub
}, testInfo) => {
  test.setTimeout(300_000)
  const repo = await mkdtemp(join(tmpdir(), 'quirky-e2e-candidates-dialog-'))
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' })
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.com')
  await writeFile(join(repo, 'a.txt'), 'a start\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'start')
  const standIn = createPiBoltStandIn()
  let quirky: Quirky | undefined
  try {
    quirky = await startQuirky(testInfo, standIn, claudeStub.command, repo)
    const { page } = quirky
    const chat = await openNewChat(page)
    await send(page, chat, 'hello')
    await expectIdle(chat)

    const dialog = await openCandidates(chat)
    await expect(dialog.getByText(/No candidates yet/)).toBeVisible()
    await capture(page, testInfo, 'candidates-empty')

    await dialog.getByRole('button', { name: 'Record candidate now' }).click()
    await expect(dialog.getByText(/Recorded as candidate 1/)).toBeVisible()
    await expect(dialog.getByText('Candidate 1', { exact: true })).toBeVisible()
    await capture(page, testInfo, 'candidates-recorded')

    await writeFile(join(repo, 'a.txt'), 'a changed\n')
    await dialog.getByRole('button', { name: 'Preview restore' }).click()
    await expect(dialog.getByText(/would lose their current contents/)).toBeVisible()
    await expect(dialog.getByText(/-a changed/)).toBeVisible()
    await expect(dialog.getByText(/\+a start/)).toBeVisible()
    await capture(page, testInfo, 'candidates-preview-loss')

    const confirm = dialog.getByRole('button', { name: 'Restore picked files' })
    await expect(confirm).toBeDisabled()
    await dialog.getByLabel('a.txt', { exact: true }).check()
    await expect(confirm).toBeDisabled()
    await dialog.getByLabel(/Also restore files Quirky cannot prove Pi changed/).check()
    await expect(confirm).toBeEnabled()
    await capture(page, testInfo, 'candidates-confirm-ready')
    await confirm.click()
    await expect(dialog.getByText(/Restored 1 files/)).toBeVisible()
    await capture(page, testInfo, 'candidates-restored')
    expect(await readFile(join(repo, 'a.txt'), 'utf8')).toBe('a start\n')

    await dialog.getByRole('button', { name: 'Copy out' }).click()
    await expect(dialog.getByText(/Copy made at/)).toBeVisible()
    await capture(page, testInfo, 'candidates-copy-made')
    await dialog.getByRole('button', { name: 'Clean up copy' }).click()
    await expect(dialog.getByText(/That copy is gone/)).toBeVisible()
    await capture(page, testInfo, 'candidates-copy-cleaned')

    // A new objective needs an explicit say-so: cancelling changes nothing at all.
    await expect(dialog.getByText(/Objective: Initial objective/)).toBeVisible()
    await dialog.getByRole('button', { name: 'Start a new objective' }).click()
    await expect(dialog.getByText(/starts empty/)).toBeVisible()
    await capture(page, testInfo, 'candidates-objective-confirm')
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog.getByText(/Objective: Initial objective/)).toBeVisible()
    await expect(dialog.getByText('Candidate 1', { exact: true })).toBeVisible()
    await capture(page, testInfo, 'candidates-objective-cancelled')

    // Confirming starts the new objective empty: no inherited candidates, no inherited best.
    await dialog.getByRole('button', { name: 'Start a new objective' }).click()
    await dialog.getByRole('button', { name: 'Start new objective' }).click()
    await expect(dialog.getByText(/New objective started/)).toBeVisible()
    await expect(dialog.getByText(/No candidates yet/)).toBeVisible()
    await expect(dialog.getByText('Candidate 1', { exact: true })).toBeHidden()
    await expect(dialog.getByText('Best verified', { exact: true })).toBeHidden()
    await capture(page, testInfo, 'candidates-objective-new')

    await dialog.getByRole('button', { name: 'Record candidate now' }).click()
    await expect(dialog.getByText(/Recorded as candidate 1/)).toBeVisible()
    await expect(dialog.getByText('Candidate 1', { exact: true })).toBeVisible()
    await expect(dialog.getByText('Best verified', { exact: true })).toBeHidden()
    await expect(dialog.getByText(/No verification yet/)).toBeVisible()
    await capture(page, testInfo, 'candidates-objective-recorded')

    // The earlier objective stays browsable; looking must not restore anything, and the
    // selected objective is named unmistakably against the current one.
    await dialog.getByRole('button', { name: 'Earlier: Initial objective' }).click()
    await expect(dialog.getByText(/Viewing objective: Initial objective/)).toBeVisible()
    await expect(dialog.getByText(/Current objective: Objective 1/)).toBeVisible()
    await expect(dialog.getByText(/Viewing an earlier objective/)).toBeVisible()
    await expect(dialog.getByText(/Recorded as candidate/)).toBeHidden()
    await expect(dialog.getByRole('button', { name: 'Record candidate now' })).toBeHidden()
    await expect(dialog.getByRole('button', { name: 'Preview restore' })).toBeHidden()
    await expect(dialog.getByRole('button', { name: 'Mark best verified' })).toBeHidden()
    await expect(dialog.getByRole('button', { name: 'Copy out' })).toBeVisible()
    await expect(dialog.getByText('Candidate 1', { exact: true })).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Back to current objective' })).toBeVisible()
    expect(await readFile(join(repo, 'a.txt'), 'utf8')).toBe('a start\n')
    await capture(page, testInfo, 'candidates-objective-prior')

    await dialog.getByRole('button', { name: 'Back to current objective' }).click()
    await expect(dialog.getByText(/Objective: Objective 1 \(current\)/)).toBeVisible()
    await expect(dialog.getByText('Candidate 1', { exact: true })).toBeVisible()
    await capture(page, testInfo, 'candidates-objective-back')
  } finally {
    await quirky?.dispose()
    standIn.dispose()
    await rm(repo, { recursive: true, force: true })
  }
})

test('objective allowed paths: valid scope shows, escaping path refused, cancel clears, empty start opts out', async ({
  claudeStub
}, testInfo) => {
  test.setTimeout(300_000)
  const repo = await mkdtemp(join(tmpdir(), 'quirky-e2e-candidates-dialog-paths-'))
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' })
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.com')
  await writeFile(join(repo, 'a.txt'), 'a start\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'start')
  const standIn = createPiBoltStandIn()
  let quirky: Quirky | undefined
  try {
    quirky = await startQuirky(testInfo, standIn, claudeStub.command, repo)
    const { page } = quirky
    const chat = await openNewChat(page)
    await send(page, chat, 'hello')
    await expectIdle(chat)
    const dialog = await openCandidates(chat)
    await expect(dialog.getByText(/Objective: Initial objective/)).toBeVisible()

    // valid: the field is labelled as an observation filter, not write enforcement, and a
    // stored scope is shown on the objective it was set on
    await dialog.getByRole('button', { name: 'Start a new objective' }).click()
    await expect(dialog.getByText(/starts empty/)).toBeVisible()
    const field = dialog.getByLabel(/Allowed paths for progress observation/)
    await expect(field).toBeVisible()
    await expect(dialog.getByText(/does not restrict what the agent can edit/)).toBeVisible()
    await field.fill('a.txt')
    await dialog.getByRole('button', { name: 'Start new objective' }).click()
    await expect(dialog.getByText(/New objective started/)).toBeVisible({ timeout: 30_000 })
    await expect(dialog.getByText(/Allowed paths: a.txt/)).toBeVisible()
    await capture(page, testInfo, 'candidates-objective-paths-valid')

    // invalid: an escaping path is refused in the dialog, and cancel clears the entry
    await dialog.getByRole('button', { name: 'Start a new objective' }).click()
    await expect(field).toBeVisible()
    await field.fill('../escape')
    await dialog.getByRole('button', { name: 'Start new objective' }).click()
    await expect(dialog.getByText(/workspace-relative paths/)).toBeVisible()
    await capture(page, testInfo, 'candidates-objective-paths-invalid')
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await dialog.getByRole('button', { name: 'Start a new objective' }).click()
    await expect(field).toBeVisible()
    await expect(field).toHaveValue('')

    // opt-out: starting with the field empty carries no narrower scope, and reopening the
    // dialog still shows none
    await dialog.getByRole('button', { name: 'Start new objective' }).click()
    await expect(dialog.getByText(/New objective started/)).toBeVisible({ timeout: 30_000 })
    await expect(dialog.getByText(/Allowed paths:/)).toHaveCount(0)
    await capture(page, testInfo, 'candidates-objective-paths-optout')
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden({ timeout: 30_000 })
    const reopened = await openCandidates(chat)
    await expect(reopened.getByText(/Objective:/)).toBeVisible()
    await expect(reopened.getByText(/Allowed paths:/)).toHaveCount(0)
  } finally {
    await quirky?.dispose()
    standIn.dispose()
    await rm(repo, { recursive: true, force: true })
  }
})
