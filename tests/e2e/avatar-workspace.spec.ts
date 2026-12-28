import type { Page } from '@stablyai/playwright-test'
import { z } from 'zod'
import { expect } from './helpers/quirky-app'
import {
  addWorkspaceNote,
  addWorkspaceTerminal,
  avatarComposer,
  avatarPane,
  avatarTab,
  avatarThread,
  captureAvatarWorkspace,
  closeWorkspaceTab,
  configureAvatarWorkspace,
  expectAvatarReady,
  expectAvatarSelected,
  FLOATING_WORKSPACE_ID,
  installAvatarProvider,
  moveWorkspaceTabRight,
  openAvatarWorkspace,
  test,
  WORKSPACE_SHORTCUT,
  workspaceLauncher,
  workspacePanel
} from './helpers/avatar-workspace'
import { waitForSessionReady } from './helpers/store'

async function expectPinnedFirst(page: Page): Promise<void> {
  // SAFETY: the projection must be unique, non-draggable and leading in its original strip.
  await expect(avatarTab(page)).toHaveCount(1)
  // SAFETY: no drag source may move or copy the fixed chat destination.
  await expect(avatarTab(page)).not.toHaveAttribute('draggable', 'true')
  // SAFETY: the fixed tab cannot expose a close affordance.
  await expect(avatarTab(page).getByRole('button', { name: /close/i })).toHaveCount(0)
  // SAFETY: inspect actual DOM order rather than assuming a selected tab is first.
  expect(
    await avatarTab(page).evaluate((tab) => {
      const strip = tab.closest('[data-tab-group-strip-id]')
      return strip?.querySelector('[data-tab-id], [data-testid="avatar-workspace-tab"]') === tab
    })
  ).toBe(true)
}

async function expectAvatarFillsGroup(page: Page): Promise<void> {
  await expect
    .poll(
      () =>
        avatarPane(page).evaluate((pane) => {
          const panel = pane.closest('[data-floating-terminal-panel]')
          const frame = panel?.querySelector('[data-floating-workspace-surface-frame]')
          const body = panel?.querySelector('[data-tab-group-body-id]')
          const host = pane.closest('[data-retained-pane-host]')
          const chat = pane.querySelector('[data-chat-view-surface="avatar"]')
          if (!frame || !body || !host || !chat) {
            throw new Error('Avatar workspace geometry is unavailable')
          }
          const groupRect = body.getBoundingClientRect()
          return Math.max(
            ...[frame, host, pane, chat].flatMap((element) => {
              const rect = element.getBoundingClientRect()
              return [
                Math.abs(rect.width - groupRect.width),
                Math.abs(rect.left - groupRect.left),
                Math.abs(rect.right - groupRect.right)
              ]
            })
          )
        }),
      { message: 'Chat-only conversation must fill the group, including below window controls' }
    )
    .toBeLessThanOrEqual(1)
}

async function expectTerminalWorks(page: Page, tabId: string): Promise<void> {
  const terminal = workspacePanel(page).locator('.xterm-helper-textarea:visible')
  await terminal.focus()
  // SAFETY: this is renderer focus in a hidden window, never native BrowserWindow focus.
  await expect(terminal).toBeFocused()
  // Split the marker in the command so shell echo cannot satisfy the output assertion.
  await page.keyboard.type("printf '%s%s\\n' AVATAR_WORKSPACE_ TOOL_ALIVE")
  await page.keyboard.press('Enter')
  // SAFETY: a full output row proves the real floating PTY remains usable, not just its chrome.
  await expect
    .poll(
      () =>
        page.evaluate((id) => {
          const manager = window.__paneManagers?.get(id)
          const pane = manager?.getActivePane?.() ?? manager?.getPanes?.()[0]
          const buffer = pane?.terminal.buffer.active
          if (!buffer) {
            return false
          }
          for (let line = 0; line < buffer.length; line += 1) {
            if (
              buffer.getLine(line)?.translateToString(true).trim() === 'AVATAR_WORKSPACE_TOOL_ALIVE'
            ) {
              return true
            }
          }
          return false
        }, tabId),
      { timeout: 30_000 }
    )
    .toBe(true)
}

async function runningAvatarState(page: Page) {
  return z
    .object({
      ok: z.literal(true),
      result: z.object({
        session: z.object({
          sessionId: z.string(),
          status: z.string(),
          downReason: z.string().nullable()
        })
      })
    })
    .parse(
      await page.evaluate(() => window.api.runtime.call({ method: 'avatar.state', params: {} }))
    ).result.session
}

// SAFETY: literal themes are the two supported appearance settings, not unchecked external data.
for (const theme of ['dark', 'light'] as const) {
  test.describe(`Avatar Workspace desktop (${theme})`, () => {
    test.beforeEach(async ({ quirkyPage, claudeStub }) => {
      await installAvatarProvider(claudeStub)
      await configureAvatarWorkspace(quirkyPage, claudeStub, { theme })
    })

    test('SC-1: shortcut resumes the terminal; launcher returns to the same conversation', async ({
      quirkyPage: page
    }, testInfo) => {
      // SAFETY: wait for eligibility before using the real shortcut; do not explicitly select chat.
      await expect(workspaceLauncher(page)).toHaveCount(1)
      await page.keyboard.press(WORKSPACE_SHORTCUT)
      await expectAvatarSelected(page)
      await expectAvatarReady(page)
      await expectPinnedFirst(page)
      await avatarTab(page).click({ button: 'middle' })
      await expectAvatarSelected(page)
      const thread = await avatarThread(page)
      // SAFETY: fresh chat must not start a floating shell or substitute an empty-tools picker.
      await expect(workspacePanel(page).locator('.xterm')).toHaveCount(0)
      // SAFETY: the native conversation is live, with its actual provider reply and Rules header.
      await expect(
        avatarPane(page).getByText('Ready to watch your jobs.', { exact: true })
      ).toBeVisible({ timeout: 30_000 })
      // SAFETY: existing Rules navigation must remain available in the native header.
      await expect(avatarPane(page).getByRole('button', { name: /Rules/ })).toBeVisible()
      await expectAvatarFillsGroup(page)
      const activeTabAppearance = (tab: Element) => {
        const style = getComputedStyle(tab)
        return {
          backgroundColor: style.backgroundColor,
          color: style.color,
          boxShadow: style.boxShadow
        }
      }
      const avatarAppearance = await avatarTab(page).evaluate(activeTabAppearance)
      expect(avatarAppearance.boxShadow).not.toBe('none')
      await captureAvatarWorkspace(page, testInfo, `avatar-workspace-sc1-chat-${theme}`)
      await avatarComposer(page).fill('Keep this draft while I use the terminal')
      // SAFETY: the toggle must escape the editable composer without sending or losing its draft.
      await expect(avatarComposer(page)).toBeFocused()
      await page.keyboard.press(WORKSPACE_SHORTCUT)
      await expect(workspacePanel(page)).toHaveCount(0)
      await page.keyboard.press(WORKSPACE_SHORTCUT)
      await expectAvatarSelected(page)
      await expect(avatarComposer(page)).toHaveText('Keep this draft while I use the terminal')
      expect(await avatarThread(page)).toEqual(thread)
      const terminalId = await addWorkspaceTerminal(page)
      // SAFETY: selecting a tool must deselect chat rather than select a hidden backing terminal.
      await expect(avatarTab(page)).toHaveAttribute('aria-selected', 'false')
      // SAFETY: the conversation is not the visible pane while a same-group tool owns it.
      await expect(avatarPane(page)).toBeHidden()
      await expectTerminalWorks(page, terminalId)
      expect(
        await workspacePanel(page)
          .locator(`[data-tab-id="${terminalId}"]`)
          .evaluate(activeTabAppearance)
      ).toEqual(avatarAppearance)
      await captureAvatarWorkspace(page, testInfo, `avatar-workspace-sc1-terminal-${theme}`)
      await page.keyboard.press(WORKSPACE_SHORTCUT)
      // SAFETY: the actual configured keyboard handler hides the panel.
      await expect(workspacePanel(page)).toHaveCount(0)
      await captureAvatarWorkspace(page, testInfo, `avatar-workspace-sc1-hidden-${theme}`)
      await page.keyboard.press(WORKSPACE_SHORTCUT)
      // SAFETY: shortcut restoration must preserve tool selection, not request Avatar focus.
      await expect(workspacePanel(page).locator('.xterm:visible')).toHaveCount(1)
      // SAFETY: restored selection must not silently switch to chat.
      await expect(avatarTab(page)).toHaveAttribute('aria-selected', 'false')
      await captureAvatarWorkspace(page, testInfo, `avatar-workspace-sc1-resumed-${theme}`)
      await workspaceLauncher(page).click()
      await expectAvatarSelected(page)
      // SAFETY: explicit Avatar focus preserves the still-open tool tab.
      await expect(workspacePanel(page).locator(`[data-tab-id="${terminalId}"]`)).toBeVisible()
      // SAFETY: the same mounted conversation retains unsent input across tool switches and hide/reopen.
      await expect(avatarComposer(page)).toHaveText('Keep this draft while I use the terminal')
      // SAFETY: retaining UI text alone cannot prove thread ownership remained unchanged.
      expect(await avatarThread(page)).toEqual(thread)
      await expectAvatarFillsGroup(page)
      await captureAvatarWorkspace(page, testInfo, `avatar-workspace-sc1-returned-${theme}`)
      await closeWorkspaceTab(page, terminalId)
      await expectAvatarSelected(page)
      await expectPinnedFirst(page)
      // SAFETY: closing the final tool must not leave a shell mounted underneath chat.
      await expect(workspacePanel(page).locator('.xterm:visible')).toHaveCount(0)
      await page.keyboard.press(WORKSPACE_SHORTCUT)
      // SAFETY: the shortcut also hides a chat-only workspace after last-tool removal.
      await expect(workspacePanel(page)).toHaveCount(0)
      await page.keyboard.press(WORKSPACE_SHORTCUT)
      await expectAvatarSelected(page)
      // SAFETY: reopening selected chat preserves its unsent draft instead of mounting a new conversation.
      await expect(avatarComposer(page)).toHaveText('Keep this draft while I use the terminal')
      await expectAvatarFillsGroup(page)
    })

    test('SC-2: a narrow split keeps the focused note and restores the original split', async ({
      quirkyPage: page
    }, testInfo) => {
      await openAvatarWorkspace(page)
      await expectAvatarReady(page)
      const rootGroup = await avatarTab(page).evaluate((tab) =>
        tab.closest('[data-tab-group-strip-id]')?.getAttribute('data-tab-group-strip-id')
      )
      const noteId = await addWorkspaceNote(page)
      // SAFETY: splitting must work with only one tool; pinned Avatar keeps the source group alive.
      await expect(workspacePanel(page).locator('[data-tab-id]')).toHaveCount(1)
      await expect(avatarTab(page)).toBeVisible()
      await expect(avatarTab(page)).toHaveAttribute('aria-selected', 'false')
      await expect(avatarPane(page)).toBeHidden()
      await moveWorkspaceTabRight(page, noteId)
      // SAFETY: the owner/frame round trip must retain the empty chat group before any repair click.
      await expect(avatarPane(page)).toBeVisible()
      await expect(
        workspacePanel(page).locator(
          `[data-tab-group-strip-id="${rootGroup}"] [data-testid="avatar-workspace-tab"]`
        )
      ).toBeVisible()
      await avatarTab(page).click()
      const note = workspacePanel(page).locator(`[data-tab-id="${noteId}"]`)
      await note.click()
      const noteGroup = await note.evaluate((tab) =>
        tab.closest('[data-tab-group-strip-id]')?.getAttribute('data-tab-group-strip-id')
      )
      if (!rootGroup || !noteGroup || rootGroup === noteGroup) {
        throw new Error('The note did not split from the original group')
      }
      // SAFETY: activating the other group's note cannot deselect the original group's chat.
      await expect(avatarTab(page)).toHaveAttribute('aria-selected', 'true')
      // SAFETY: both native chat and real editor must own visible panes before narrowing.
      await expect(avatarPane(page)).toBeVisible()
      // SAFETY: two live bodies are the wide split, not a saved-layout-only assertion.
      await expect(workspacePanel(page).locator('[data-tab-group-body-id]:visible')).toHaveCount(2)
      const noteEditor = workspacePanel(page).locator(
        '.rich-markdown-editor:visible, .monaco-editor:visible'
      )
      // SAFETY: the note must actually render its file contents, not just an active tab and an empty body.
      await expect(noteEditor).toContainText(/Keep\s+this\s+note\s+open\./)
      await noteEditor.click()
      const retainedNoteEditor = await noteEditor.elementHandle()
      if (!retainedNoteEditor) {
        throw new Error('The focused note editor is unavailable')
      }
      // SAFETY: the real note editor, not merely its tab strip, owns renderer focus before resizing.
      await expect
        .poll(() => noteEditor.evaluate((editor) => editor.contains(document.activeElement)))
        .toBe(true)
      const split = await page.evaluate(
        (id) => window.__store?.getState().layoutByWorktree[id],
        FLOATING_WORKSPACE_ID
      )
      // SAFETY: an absent saved layout cannot satisfy later equality assertions vacuously.
      expect(split).toMatchObject({ type: 'split' })
      await captureAvatarWorkspace(page, testInfo, `avatar-workspace-sc2-split-${theme}`)
      // Use actual viewport resize/clamping, not injected CSS or a replacement layout.
      await page.setViewportSize({ width: 640, height: 1000 })
      // SAFETY: narrow mode must show the focused note rather than unconditionally showing pinned chat.
      await expect(note).toBeVisible()
      // SAFETY: only the focused leaf should occupy the narrow surface.
      await expect(workspacePanel(page).locator('[data-tab-group-body-id]:visible')).toHaveCount(1)
      // SAFETY: the unfocused conversation may not cover the note in narrow mode.
      await expect(avatarPane(page)).toBeHidden()
      // SAFETY: narrowing must retain the same editor DOM and input focus, not remount a replacement.
      await expect
        .poll(() =>
          retainedNoteEditor.evaluate(
            (editor) => editor.isConnected && editor.contains(document.activeElement)
          )
        )
        .toBe(true)
      // SAFETY: the focused leaf must expand across the surface, not keep half of the saved split.
      await expect
        .poll(() =>
          workspacePanel(page)
            .locator(`[data-tab-group-body-id="${noteGroup}"]`)
            .evaluate((body) => {
              const frame = body.closest('[data-floating-workspace-surface-frame]')
              if (!frame) {
                throw new Error('Floating workspace frame is unavailable')
              }
              const groupRect = body.getBoundingClientRect()
              const frameRect = frame.getBoundingClientRect()
              return Math.max(
                Math.abs(groupRect.left - frameRect.left),
                Math.abs(groupRect.right - frameRect.right)
              )
            })
        )
        .toBeLessThanOrEqual(1)
      // SAFETY: collapsing is a projection; it must not destroy saved split topology.
      expect(
        await page.evaluate(
          (id) => window.__store?.getState().layoutByWorktree[id],
          FLOATING_WORKSPACE_ID
        )
      ).toEqual(split)
      // SAFETY: the visible note remains the active group, not merely an unfocused preview.
      expect(
        await page.evaluate(
          (id) => window.__store?.getState().activeGroupIdByWorktree[id],
          FLOATING_WORKSPACE_ID
        )
      ).toBe(noteGroup)
      await captureAvatarWorkspace(page, testInfo, `avatar-workspace-sc2-narrow-note-${theme}`)
      await page.setViewportSize({ width: 1440, height: 1000 })
      // SAFETY: widening must restore both original group bodies.
      await expect(workspacePanel(page).locator('[data-tab-group-body-id]:visible')).toHaveCount(2)
      // SAFETY: restoring the split must preserve the same editor and its renderer input focus.
      await expect
        .poll(() =>
          retainedNoteEditor.evaluate(
            (editor) => editor.isConnected && editor.contains(document.activeElement)
          )
        )
        .toBe(true)
      await expect(avatarPane(page)).toBeVisible()
      await expect(avatarTab(page)).toHaveAttribute('aria-selected', 'true')
      // SAFETY: widening preserves the note's focus without another activation click.
      expect(
        await page.evaluate(
          (id) => window.__store?.getState().activeGroupIdByWorktree[id],
          FLOATING_WORKSPACE_ID
        )
      ).toBe(noteGroup)
      // SAFETY: the right note must still be in its original group after restoration.
      await expect(
        workspacePanel(page).locator(
          `[data-tab-group-strip-id="${noteGroup}"] [data-tab-id="${noteId}"]`
        )
      ).toBeVisible()
      // SAFETY: chat retains the original group, rather than adopting the focused tool's group.
      await expect(
        workspacePanel(page).locator(
          `[data-tab-group-strip-id="${rootGroup}"] [data-testid="avatar-workspace-tab"]`
        )
      ).toBeVisible()
      // SAFETY: widening cannot replace the stored split with a newly generated one.
      expect(
        await page.evaluate(
          (id) => window.__store?.getState().layoutByWorktree[id],
          FLOATING_WORKSPACE_ID
        )
      ).toEqual(split)
      await captureAvatarWorkspace(page, testInfo, `avatar-workspace-sc2-restored-${theme}`)
      await page.setViewportSize({ width: 640, height: 1000 })
      const switcher = workspacePanel(page).getByLabel('Workspace panes', { exact: true })
      await switcher.getByRole('button', { name: 'Avatar pane', exact: true }).click()
      await expectAvatarSelected(page)
      await expectAvatarFillsGroup(page)
      await expect(avatarComposer(page)).toBeFocused()
      await expect(
        workspacePanel(page).locator(`[data-tab-group-body-id="${noteGroup}"]`)
      ).toBeHidden()
      await expect(workspacePanel(page).locator('[data-tab-group-body-id]:visible')).toHaveCount(1)
      await expect(
        switcher.getByRole('button', { name: 'Avatar pane', exact: true })
      ).toHaveAttribute('aria-pressed', 'true')
      await captureAvatarWorkspace(page, testInfo, `avatar-workspace-sc2-narrow-chat-${theme}`)
      await switcher.getByRole('button', { name: 'Notes.md', exact: true }).click()
      // SAFETY: the narrow pane switcher must let the user return to the same note.
      await expect(note).toBeVisible()
      // SAFETY: switching back to the note must hide the other leaf again without deselecting chat.
      await expect(avatarPane(page)).toBeHidden()
      await expect(noteEditor).toContainText(/Keep\s+this\s+note\s+open\./)
      await expect(switcher.getByRole('button', { name: 'Notes.md', exact: true })).toHaveAttribute(
        'aria-pressed',
        'true'
      )
      expect(
        await page.evaluate(
          (id) => window.__store?.getState().layoutByWorktree[id],
          FLOATING_WORKSPACE_ID
        )
      ).toEqual(split)
      await page.setViewportSize({ width: 1440, height: 1000 })
      await expect(avatarPane(page)).toBeVisible()
      await expect(avatarTab(page)).toHaveAttribute('aria-selected', 'true')
      await closeWorkspaceTab(page, noteId)
      await expectAvatarSelected(page)
      await expectPinnedFirst(page)
      // SAFETY: removing the last tool collapses to the original chat group.
      await expect(workspacePanel(page).locator('[data-tab-group-body-id]:visible')).toHaveCount(1)
      await expectAvatarFillsGroup(page)
      await captureAvatarWorkspace(page, testInfo, `avatar-workspace-sc2-chat-only-${theme}`)

      // Close All uses the existing editor command; the projected tab is never a closable editor.
      const firstNote = await addWorkspaceNote(page, 'First.md')
      await addWorkspaceNote(page, 'Second.md')
      await workspacePanel(page).locator(`[data-tab-id="${firstNote}"]`).click({ button: 'right' })
      await page.getByRole('menuitem', { name: /^Close All Editor Tabs/ }).click()
      await page.getByRole('button', { name: 'Close tabs', exact: true }).click()
      await expectAvatarSelected(page)
      await expectPinnedFirst(page)
      // SAFETY: the command must really remove both tools; merely preserving chat would be vacuous.
      await expect(workspacePanel(page).locator('[data-tab-id]')).toHaveCount(0)
      await expectAvatarFillsGroup(page)
      await captureAvatarWorkspace(page, testInfo, `avatar-workspace-sc2-close-all-${theme}`)
    })

    test('SC-5: a stopped session keeps readable history and tools; Restart restores sending', async ({
      quirkyPage: page,
      claudeStub
    }, testInfo) => {
      test.setTimeout(180_000)
      const recoveryCrashPrompt = 'Stop the Avatar recovery fixture now.'
      await openAvatarWorkspace(page)
      await expectAvatarReady(page)
      // Let the seed read its scenario before replacing it for the recovery turns.
      await expect(
        avatarPane(page).getByText('Ready to watch your jobs.', { exact: true })
      ).toBeVisible({ timeout: 30_000 })
      // The live fixture reads this scenario on each turn, including after a provider resume.
      await installAvatarProvider(claudeStub, { recoveryCrashPrompt })
      const terminalId = await addWorkspaceTerminal(page)
      await workspaceLauncher(page).click()
      let stoppedSessionId = ''
      // Ask the fixture serving this conversation to exit, exercising the real runtime's
      // three automatic retries. Launch logs also contain short-lived CLI invocations;
      // neither their ordering nor a saved PID proves ownership of the live Avatar child.
      // No runtime, renderer state, banner, history or recovery action is stubbed.
      for (let crash = 0; crash < 4; crash += 1) {
        await expectAvatarReady(page)
        const checkpoint = `Recovery checkpoint ${crash + 1}`
        const replies = avatarPane(page).getByText('I will keep watching the open jobs.', {
          exact: true
        })
        const previousReplies = await replies.count()
        await avatarComposer(page).fill(checkpoint)
        await avatarComposer(page).press('Enter')
        // SAFETY: a new completed reply, not old retained history, must precede each provider crash.
        await expect(replies).toHaveCount(previousReplies + 1, { timeout: 30_000 })
        const before = await runningAvatarState(page)
        expect(before.status).toBe('running')
        stoppedSessionId = before.sessionId
        // SAFETY: route shutdown through the actual conversation, never a possibly stale PID.
        // A separate turn leaves the checkpoint's completed reply readable before the exit.
        await avatarComposer(page).fill(recoveryCrashPrompt)
        await avatarComposer(page).press('Enter')
        if (crash < 3) {
          // SAFETY: a new running runtime session proves recovery happened before the next crash.
          await expect
            .poll(
              async () => {
                const after = await runningAvatarState(page)
                return after.status === 'running' && after.sessionId !== before.sessionId
              },
              { timeout: 30_000 }
            )
            .toBe(true)
          // Rehydrate the view onto the new runtime session before another send. This avoids
          // racing the old, still-enabled composer during the renderer's normal poll interval.
          await page.reload()
          await waitForSessionReady(page)
          await openAvatarWorkspace(page)
        }
      }
      const banner = avatarPane(page).getByTestId('avatar-down-banner')
      // SAFETY: this is a real unexpected-stop reason, not the disabled-feature state.
      await expect(banner).toContainText('stopped after restarting too often', { timeout: 30_000 })
      // SAFETY: only the stopped conversation's messages must remain accessible.
      await expect(
        avatarPane(page).getByText('Recovery checkpoint 4', { exact: true })
      ).toBeVisible()
      // SAFETY: a disabled composer cannot replace the history with a blank down pane.
      await expect(
        avatarPane(page).getByText('I will keep watching the open jobs.', { exact: true }).last()
      ).toBeVisible()
      // SAFETY: every send path exposed as a Send control must be disabled until recovery.
      await expect(
        avatarPane(page).getByRole('button', { name: 'Send', exact: true })
      ).toBeDisabled()
      // SAFETY: retained history must not leave a live textbox capable of accepting sends.
      await expect(avatarPane(page).getByRole('textbox')).toBeDisabled()
      // SAFETY: enabled-but-stopped Avatar must remain pinned and reachable.
      await expect(avatarTab(page)).toHaveAttribute('aria-selected', 'true')
      // SAFETY: the runtime must retain the same stopped owner, not retarget to a tool session.
      expect(await runningAvatarState(page)).toMatchObject({
        sessionId: stoppedSessionId,
        status: 'down',
        downReason: 'restart-budget'
      })
      await captureAvatarWorkspace(page, testInfo, `avatar-workspace-sc5-stopped-${theme}`)
      await workspacePanel(page).locator(`[data-tab-id="${terminalId}"]`).click()
      await expectTerminalWorks(page, terminalId)
      await captureAvatarWorkspace(page, testInfo, `avatar-workspace-sc5-tools-usable-${theme}`)
      await workspaceLauncher(page).click()
      await banner.getByRole('button', { name: 'Restart', exact: true }).click()
      // SAFETY: Restart must escape the exhausted automatic-retry budget immediately,
      // not leave the old stopped owner in place until the ten-minute window expires.
      await expect
        .poll(
          async () => {
            const after = await runningAvatarState(page)
            return {
              status: after.status,
              downReason: after.downReason,
              replaced: after.sessionId !== stoppedSessionId
            }
          },
          { timeout: 30_000 }
        )
        .toEqual({ status: 'running', downReason: null, replaced: true })
      await expectAvatarReady(page)
      // SAFETY: the enabled native composer must belong to the replacement runtime session.
      expect((await avatarThread(page)).sessionId).toBe((await runningAvatarState(page)).sessionId)
      await expect(avatarPane(page)).toHaveAttribute('data-avatar-availability', 'running')
      // SAFETY: successful recovery removes the stale error and its recovery-only surface.
      await expect(banner).toBeHidden()
      await expect(
        avatarPane(page).getByRole('textbox', { name: 'Message the avatar', exact: true })
      ).toHaveCount(0)
      await avatarComposer(page).fill('What needs me?')
      await avatarComposer(page).press('Enter')
      // SAFETY: sending is truly restored through the provider, not just an enabled-looking button.
      await expect(
        avatarPane(page).getByText('Your review is ready.', { exact: true })
      ).toBeVisible({ timeout: 30_000 })
      // SAFETY: recovery must not close unrelated floating tools.
      await expect(workspacePanel(page).locator(`[data-tab-id="${terminalId}"]`)).toBeVisible()
      await captureAvatarWorkspace(page, testInfo, `avatar-workspace-sc5-recovered-${theme}`)
    })
  })
}
