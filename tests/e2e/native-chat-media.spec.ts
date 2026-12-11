import { expect } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { chatComposer, chatSendButton, chatStopButton, chatView } from './helpers/native-chat-view'
import { SUPPORTED, createChatOnHost, test } from './helpers/structured-claude-stub'

const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAABYAAAAWCAYAAADEtGw7AAAAOklEQVR42mOoMGL4TwvMQHOD//dQB48aTKbB6IBigwmBwWUwsWDUYPINHnqpgqYZZLQQoqrBQ6bOAwDparQl4qEv0wAAAABJRU5ErkJggg=='

test('attaches a long paste and publishes a numbered marked copy in the chat gallery', async ({
  quirkyPage: page,
  claudeStub
}) => {
  test.skip(!SUPPORTED, 'the Claude stub wrapper is POSIX-only')
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  await page.evaluate(async (command) => {
    await window.__store
      ?.getState()
      .updateSettings({ defaultTuiAgent: 'claude', agentCmdOverrides: { claude: command } })
  }, buildFakeAgentCommandOverride(claudeStub.command))
  const sessionId = await createChatOnHost(page, worktreeId)
  const readTabId = () =>
    page.evaluate(
      ({ worktreeId, sessionId }) =>
        window.__store
          ?.getState()
          .unifiedTabsByWorktree[worktreeId]?.find((tab) => tab.entityId === sessionId)?.id,
      { worktreeId, sessionId }
    )
  await expect.poll(readTabId, { timeout: 30_000 }).toBeTruthy()
  await page.locator(`[data-testid="sortable-tab"][data-tab-id="${await readTabId()}"]`).click()
  const chat = chatView(page)
  const composer = chatComposer(chat)
  const send = chatSendButton(chat)
  await composer.fill('Keep this caption replace')
  for (let key = 0; key < 'replace'.length; key += 1) {
    await page.keyboard.press('Shift+ArrowLeft')
  }
  await composer.evaluate((element) => {
    const data = new DataTransfer()
    data.setData('text/plain', `Preview payload\n${'0123456789'.repeat(3400)}`)
    element.dispatchEvent(
      new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data })
    )
  })
  const paste = chat.getByRole('button', { name: 'Preview Pasted text.txt' })
  await expect(composer).toContainText('Keep this caption')
  await expect(composer).not.toContainText('replace')
  await paste.click()
  await expect(page.getByRole('dialog').getByText(/Preview payload/)).toBeVisible()
  await page.keyboard.press('Escape')
  const pasteImage = () =>
    composer.evaluate(async (element, base64) => {
      await window.api.ui.writeClipboardImage(`data:image/png;base64,${base64}`)
      const data = new DataTransfer()
      data.items.add(
        new File([Uint8Array.from(atob(base64), (ch) => ch.charCodeAt(0))], 'shot.png', {
          type: 'image/png'
        })
      )
      element.dispatchEvent(
        new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data })
      )
    }, PNG)
  await composer.click()
  await pasteImage()
  await chat.getByRole('button', { name: /Preview quirky-paste/ }).click()
  await page.getByRole('button', { name: 'Annotate image' }).click()
  await page.getByRole('button', { name: 'Place image pin' }).click()
  await page.getByRole('textbox', { name: 'Note 1' }).fill('Check this region')
  const canvas = page.getByRole('button', { name: 'Place image pin' })
  const bounds = await canvas.boundingBox()
  if (!bounds) {
    throw new Error('The annotation image has no rendered bounds')
  }
  await page.mouse.move(bounds.x + bounds.width * 0.15, bounds.y + bounds.height * 0.15)
  await page.mouse.down()
  await page.mouse.move(bounds.x + bounds.width * 0.75, bounds.y + bounds.height * 0.75)
  await page.mouse.up()
  await page.getByRole('textbox', { name: 'Note 2' }).fill('Review the box')
  await page.getByRole('button', { name: 'Add to draft' }).click()
  await expect(composer).toContainText('[Image note 1] Check this region')
  await expect(composer).toContainText('[Image note 2] Review the box')
  await send.click()
  await expect(chat.getByText('Stub reply.')).toBeVisible({ timeout: 30_000 })
  await expect(chatStopButton(chat)).toHaveCount(0)
  await composer.click()
  await pasteImage()
  await chat.getByRole('button', { name: /Preview quirky-paste(?!.*-notes\.png)/ }).click()
  await page.keyboard.press('Escape')
  await send.click()
  await expect(chat.getByText('Stub reply.')).toHaveCount(2, { timeout: 30_000 })
  await chat.getByRole('button', { name: /Preview .*notes\.png/ }).click()
  await expect(page.getByRole('status').filter({ hasText: '1 / 2' })).toBeVisible()
  const gallery = page.getByRole('dialog')
  await expect(gallery.getByRole('img', { name: /notes\.png/ })).toBeVisible()
  await page.keyboard.press('ArrowRight')
  await expect(page.getByRole('status').filter({ hasText: '2 / 2' })).toBeVisible()
  await expect(gallery.getByRole('img', { name: /quirky-paste(?!.*-notes\.png)/ })).toBeVisible()
})

test('reads a scoped draft upload only for its own chat', async ({
  quirkyPage: page,
  claudeStub
}) => {
  test.skip(!SUPPORTED, 'the Claude stub wrapper is POSIX-only')
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  await page.evaluate(async (command) => {
    await window.__store
      ?.getState()
      .updateSettings({ defaultTuiAgent: 'claude', agentCmdOverrides: { claude: command } })
  }, buildFakeAgentCommandOverride(claudeStub.command))
  const owner = await createChatOnHost(page, worktreeId)
  const other = await createChatOnHost(page, worktreeId)
  const text = Buffer.from('Scoped attachment fixture')
  const contentBase64 = text.toString('base64')
  const [owned, unrelated] = await page.evaluate(
    async ({ owner, other, byteLength, contentBase64 }) => {
      const call = (method: string, params: Record<string, unknown>) =>
        window.api.runtime.call({ method: `agentSessionAttachment.${method}`, params })
      const start = await call('uploadStart', { sessionId: owner, name: 'scope.txt', byteLength })
      if (
        !start.ok ||
        !start.result ||
        typeof start.result !== 'object' ||
        !('uploadId' in start.result) ||
        typeof start.result.uploadId !== 'string'
      ) {
        throw new Error(`Could not start fixture upload: ${JSON.stringify(start)}`)
      }
      const { uploadId } = start.result
      const append = await call('uploadAppend', { uploadId, offset: 0, contentBase64 })
      if (!append.ok) {
        throw new Error(`Could not write fixture upload: ${JSON.stringify(append)}`)
      }
      const commit = await call('uploadCommit', { uploadId })
      if (
        !commit.ok ||
        !commit.result ||
        typeof commit.result !== 'object' ||
        !('path' in commit.result) ||
        typeof commit.result.path !== 'string'
      ) {
        throw new Error(`Could not commit fixture upload: ${JSON.stringify(commit)}`)
      }
      const { path } = commit.result
      return Promise.all(
        [owner, other].map((sessionId) => call('read', { path, sessionId, offset: 0 }))
      )
    },
    { owner, other, byteLength: text.length, contentBase64 }
  )
  expect(owned).toMatchObject({ ok: true, result: { contentBase64 } })
  expect(unrelated).toMatchObject({
    ok: false,
    error: { message: expect.stringContaining('Attachment was not found in this chat') }
  })
})
