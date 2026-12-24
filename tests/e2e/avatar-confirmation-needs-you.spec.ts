import { randomUUID } from 'node:crypto'
import { AVATAR_FLOOR_REQUEST_ID_PREFIX } from '../../src/shared/avatar/avatar-types'
import { avatarWorktreeLocalFilesDisplay } from '../../src/shared/avatar/avatar-worktree-removal'
import { test, expect } from './helpers/quirky-app'
import { registerAsk } from './helpers/register-ask'
import { ensureTerminalVisible, waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { waitForActivePaneHookDescriptor, waitForActiveTerminalManager } from './helpers/terminal'

test('an avatar confirmation counts in Needs you and answers the same waiting card', async ({
  quirkyPage: page
}, testInfo) => {
  await waitForSessionReady(page)
  await waitForActiveWorktree(page)
  await ensureTerminalVisible(page)
  await waitForActiveTerminalManager(page)
  const pane = await waitForActivePaneHookDescriptor(page)
  const question = 'The avatar wants to: file your issue in Runewright'
  const askId = await registerAsk(page, {
    ...pane,
    questionId: 'allow',
    questionType: 'confirm',
    question,
    requestId: `${AVATAR_FLOOR_REQUEST_ID_PREFIX}${randomUUID()}`
  })

  try {
    const count = page.getByRole('button', { name: '1 needs you', exact: true })
    await expect(count).toBeVisible()
    await page.locator('[data-rail-tool="needs-you"]').click()
    const row = page
      .getByTestId('needs-you-panel')
      .locator('[data-needs-you-row]')
      .filter({ hasText: question })
    await expect(row).toHaveCount(1)
    await expect(row).toBeVisible()
    await expect(row.getByRole('button', { name: 'Approve', exact: true })).toBeVisible()
    await page.screenshot({
      path: testInfo.outputPath('appearance-screenshots/avatar-confirmation-waiting.png')
    })

    await row.getByRole('button', { name: 'Approve', exact: true }).click()

    await expect(page.getByRole('button', { name: 'Nothing needs you', exact: true })).toBeVisible()
    expect(
      await page.evaluate(
        (id) => window.api.runtime.call({ method: 'ask.wait', params: { askId: id, chunkMs: 1 } }),
        askId
      )
    ).toMatchObject({
      ok: true,
      result: { status: 'answered', answers: { allow: { value: true, source: 'input' } } }
    })
    await expect(row).toHaveCount(0, { timeout: 10_000 })
    await page.screenshot({
      path: testInfo.outputPath('appearance-screenshots/avatar-confirmation-answered.png')
    })
  } finally {
    await page.evaluate(
      (id) => window.api.runtime.call({ method: 'ask.cancel', params: { askId: id } }),
      askId
    )
  }
})

test('a cleanup card shows what stays and the ignored notes at risk before its one yes', async ({
  quirkyPage: page
}, testInfo) => {
  await waitForSessionReady(page)
  await waitForActiveWorktree(page)
  await ensureTerminalVisible(page)
  await waitForActiveTerminalManager(page)
  const pane = await waitForActivePaneHookDescriptor(page)
  const question = [
    'The avatar wants to: Remove these 2 merged worktrees from Quirky and git',
    'Host: local',
    'Runewright / Finished tower',
    'Runewright / Finished map',
    'Keeping 1 worktree (nothing inside them will be deleted):',
    'Runewright / Notes to keep',
    ...avatarWorktreeLocalFilesDisplay({
      count: 1,
      paths: ['.memsearch/'],
      complete: false
    })
  ].join('\n')
  const askId = await registerAsk(page, {
    ...pane,
    questionId: 'allow',
    questionType: 'confirm',
    question,
    requestId: `${AVATAR_FLOOR_REQUEST_ID_PREFIX}${randomUUID()}`
  })
  try {
    await page.locator('[data-rail-tool="needs-you"]').click()
    const row = page
      .getByTestId('needs-you-panel')
      .locator('[data-needs-you-row]')
      .filter({ hasText: 'Remove these 2 merged worktrees' })
    await row
      .getByRole('button', {
        name: 'The avatar wants to: Remove these 2 merged worktrees from Quirky and git',
        exact: true
      })
      .click()
    await expect(row.getByRole('button', { name: 'Approve', exact: true })).toBeVisible()
    await expect(row).toContainText('Finished tower')
    await expect(row).toContainText('Finished map')
    await expect(row).toContainText('Notes to keep')
    await expect(row).toContainText('.memsearch/')
    await expect(row).toContainText('Could not finish checking')
    await page.screenshot({
      path: testInfo.outputPath('appearance-screenshots/avatar-cleanup-kept-notes.png')
    })
    await row.getByRole('button', { name: 'Approve', exact: true }).click()
    expect(
      await page.evaluate(
        (id) => window.api.runtime.call({ method: 'ask.wait', params: { askId: id, chunkMs: 1 } }),
        askId
      )
    ).toMatchObject({
      ok: true,
      result: { status: 'answered', answers: { allow: { value: true, source: 'input' } } }
    })
    await expect(row).toHaveCount(0)
  } finally {
    await page.evaluate(
      (id) => window.api.runtime.call({ method: 'ask.cancel', params: { askId: id } }),
      askId
    )
  }
})
