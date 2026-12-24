import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { AvatarDatabase } from '../../src/main/avatar/avatar-database'
import { AvatarGate } from '../../src/main/avatar/avatar-gate'
import { holdForYou } from '../../src/main/avatar/avatar-floor-hold'
import { AvatarQuestionAnswerer } from '../../src/main/avatar/avatar-question-answer'
import { AvatarSettlement } from '../../src/main/avatar/avatar-settle'
import { createAvatarStores } from '../../src/main/avatar/avatar-stores'
import type { AvatarRpcPort } from '../../src/main/avatar/avatar-rpc-port'
import type { AskEnvelope } from '../../src/shared/fork-ask-question-tool/ask-answer-envelope'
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

test('a message approval names the job and project in Needs you and the question card', async ({
  quirkyPage: page
}, testInfo) => {
  await waitForSessionReady(page)
  await waitForActiveWorktree(page)
  await ensureTerminalVisible(page)
  await waitForActiveTerminalManager(page)
  const pane = await waitForActivePaneHookDescriptor(page)
  const rpc: AvatarRpcPort = {
    isPairedHost: () => false,
    pairedHostIds: () => [],
    call: async (_host, method, params) => {
      const reply = await page.evaluate(
        ({ method, params }) => window.api.runtime.call({ method, params }),
        { method, params }
      )
      if (!reply.ok) {
        throw new Error(JSON.stringify(reply.error))
      }
      return reply.result
    }
  }
  const { handle } = z
    .object({ handle: z.string() })
    .parse(await rpc.call('local', 'terminal.resolveActive', {}))
  const job = 'Check Pando local for the digest'
  await rpc.call('local', 'terminal.rename', { terminal: handle, title: job })
  const prompt =
    "From the user's avatar, a correction for WRK2-27: another agent reports it found NO installed `pando` on this Mac at all (not on PATH, in a login shell or the usual global install folders), so don't assume an older installed copy exists. Check for yourself how the running digest would find `pando local --json`, and include that in what's missing. Still don't install or change Pando without the user asking."
  const stores = createAvatarStores(new AvatarDatabase(':memory:'))
  const hold = { release: async () => ({ items: [] }) }
  const settlement = new AvatarSettlement({ stores, rpc, hold })
  let askId = ''
  let title = ''
  let releaseWait: (() => void) | undefined
  const gate = new AvatarGate({
    stores,
    rpc,
    hold,
    inHost: settlement,
    questions: new AvatarQuestionAnswerer({ stores, rpc, settlement, hold }),
    session: {
      currentSessionId: () => 'avatar-origin-evidence',
      currentTurn: () => ({
        turnId: 'inbox-evidence',
        origin: 'inbox',
        batchId: 'evidence',
        userText: null,
        screenContext: null,
        batchTargetKeys: []
      })
    },
    agent: {
      presence: async () => ({ focused: false, lastPersonInputAt: null }),
      sendChat: async () => {
        throw new Error('A held message must not send')
      },
      noteTerminalWrite: () => {
        throw new Error('A held message must not send')
      }
    },
    hostIds: () => ['local'],
    isDestructive: () => false,
    holdForYou: (input) =>
      holdForYou(
        {
          register: async (spec, _origin, options) => {
            const question = spec.questions[0]
            title = question.question.split('\n')[0]
            askId = await registerAsk(page, {
              ...pane,
              questionId: question.id,
              questionType: 'confirm',
              question: question.question,
              requestId: options.requestId
            })
            return { askId }
          },
          waitChunk: async (id) =>
            new Promise<AskEnvelope>((resolve) => {
              releaseWait = () =>
                resolve({ status: 'declined', askId: id, answers: {}, skipped: [], summary: '' })
            }),
          cancel: () => ({ committed: false })
        },
        input
      )
  })
  const outcome = gate
    .invoke('avatar-origin-evidence', {
      verb: 'agent.message',
      args: { target: { kind: 'terminal', handle }, text: prompt }
    })
    .then(
      () => 'sent',
      (error: unknown) => error
    )
  try {
    await expect.poll(() => askId).not.toBe('')
    await page.locator('[data-rail-tool="needs-you"]').click()
    const row = page
      .getByTestId('needs-you-panel')
      .locator('[data-needs-you-row]')
      .filter({ hasText: title })
    await expect(row).toBeVisible()
    await expect(row).toContainText(job)
    expect(title).toContain(`The avatar wants to: Send to ${job}`)
    await expect(row).not.toContainText('term_')
    await row.getByRole('button', { name: title, exact: true }).click()
    await expect(row).toContainText(prompt)
    await expect(row.getByRole('button', { name: 'Approve', exact: true })).toBeVisible()
    await expect(page.getByText(title, { exact: true })).toHaveCount(2)
    await page.screenshot({
      path: testInfo.outputPath('appearance-screenshots/avatar-message-destination.png')
    })
    releaseWait?.()
    expect(await outcome).toMatchObject({ code: 'avatar_floor_cancelled' })
  } finally {
    releaseWait?.()
    await outcome
    stores.database.close()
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
