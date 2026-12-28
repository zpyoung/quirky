import type { Page } from '@stablyai/playwright-test'
import { expect } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'
import {
  addWorkspaceNote,
  avatarPane,
  avatarTab,
  captureAvatarWorkspace,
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

async function setAvailability(page: Page, avatar: boolean, tools: boolean): Promise<void> {
  await page.evaluate(
    async ({ avatar, tools }) => {
      const state = window.__store?.getState()
      if (!state) {
        throw new Error('Quirky store is unavailable')
      }
      const reply = await window.api.runtime.call({
        method: 'avatar.setEnabled',
        params: { enabled: avatar }
      })
      if (!reply.ok) {
        throw new Error(JSON.stringify(reply))
      }
      await state.updateSettingsOrThrow({ floatingTerminalEnabled: tools })
    },
    { avatar, tools }
  )
}

async function floatingTools(page: Page) {
  return page.evaluate((id) => {
    const state = window.__store?.getState()
    if (!state) {
      throw new Error('Quirky store is unavailable')
    }
    return {
      tools: state.unifiedTabsByWorktree[id]?.map((tab) => ({
        id: tab.id,
        groupId: tab.groupId,
        contentType: tab.contentType
      })),
      layout: state.layoutByWorktree[id]
    }
  }, FLOATING_WORKSPACE_ID)
}

// SAFETY: only supported themes and the four approved feature combinations are parameterized.
for (const theme of ['dark', 'light'] as const) {
  for (const flags of [
    { avatar: true, tools: true },
    { avatar: true, tools: false },
    { avatar: false, tools: true },
    { avatar: false, tools: false }
  ]) {
    const name = `avatar-${flags.avatar ? 'on' : 'off'}-tools-${flags.tools ? 'on' : 'off'}`
    test(`SC-4: restored ${name} respects disabled features and preserves saved tools (${theme})`, async ({
      quirkyPage: page,
      claudeStub
    }, testInfo) => {
      await installAvatarProvider(claudeStub)
      await configureAvatarWorkspace(page, claudeStub, { theme })
      await openAvatarWorkspace(page)
      await expectAvatarReady(page)
      const firstId = await addWorkspaceNote(page, 'Saved-left.md')
      const secondId = await addWorkspaceNote(page, 'Saved-right.md')
      await moveWorkspaceTabRight(page, secondId)
      const first = workspacePanel(page).locator(`[data-tab-id="${firstId}"]`)
      const second = workspacePanel(page).locator(`[data-tab-id="${secondId}"]`)
      await first.click()
      await second.click()
      // SAFETY: create a real preexisting split with a selected tool, not an empty upgrade fixture.
      await expect(workspacePanel(page).locator('[data-tab-group-body-id]:visible')).toHaveCount(2)
      // SAFETY: confirm selection through rendered tool chrome before exercising restoration.
      await expect(second).toHaveAttribute('data-active', 'true')
      const savedTools = await floatingTools(page)
      // SAFETY: the restoration fixture must contain an actual saved split, not an undefined layout.
      expect(savedTools.layout).toMatchObject({ type: 'split' })
      // SAFETY: the preservation assertion below must cover two real tools in different groups.
      expect(savedTools.tools?.map(({ id }) => id).sort()).toEqual([firstId, secondId].sort())
      // Disable before rehydration to model an existing user's stored feature choices.
      await setAvailability(page, flags.avatar, flags.tools)
      await page.evaluate(async () => {
        window.dispatchEvent(new Event('beforeunload'))
        await window.api.session.flush()
      })
      await page.reload()
      await waitForSessionReady(page)
      // SAFETY: rehydration must not silently enable either previously disabled feature.
      await expect
        .poll(() =>
          page.evaluate(() => {
            const settings = window.__store?.getState().settings
            return { avatar: settings?.avatar?.enabled, tools: settings?.floatingTerminalEnabled }
          })
        )
        .toEqual(flags)
      // SAFETY: disabled features must preserve actual saved tabs and split identities across hydration.
      await expect.poll(() => floatingTools(page)).toEqual(savedTools)

      if (!flags.avatar && !flags.tools) {
        // SAFETY: both off means neither a launcher nor an accessible workspace surface.
        await expect(workspaceLauncher(page)).toHaveCount(0)
        // SAFETY: retained state may not mount an open disabled panel.
        await expect(workspacePanel(page)).toHaveCount(0)
        await page.keyboard.press(WORKSPACE_SHORTCUT)
        // SAFETY: the global shortcut cannot bypass the both-off availability gate.
        await expect(workspacePanel(page)).toHaveCount(0)
      } else {
        // Open via the shortcut: unlike explicit Avatar requests it must restore tool selection.
        if ((await workspacePanel(page).count()) === 0) {
          await page.keyboard.press(WORKSPACE_SHORTCUT)
        }
        // SAFETY: either enabled feature keeps the original workspace reachable.
        await expect(workspacePanel(page)).toBeVisible()
        // SAFETY: availability does not create a second launcher alongside the existing one.
        await expect(workspaceLauncher(page)).toHaveCount(1)
        if (flags.avatar) {
          // SAFETY: enabled Avatar remains a single first-class pinned destination after hydration.
          await expect(avatarTab(page)).toHaveCount(1)
        } else {
          // SAFETY: an off Avatar must not leave a blank or disabled pinned chat tab in tools-only mode.
          await expect(avatarTab(page)).toHaveCount(0)
          // SAFETY: the removed desktop sidebar destination must not retain a second chat pane.
          await expect(page.getByTestId('avatar-pane')).toHaveCount(0)
        }
        if (flags.tools) {
          // SAFETY: existing tools retain both original split locations and the last selected note.
          await expect(first).toBeVisible()
          // SAFETY: restoration cannot discard the focused right note.
          await expect(second).toBeVisible()
          // SAFETY: restored tools must not be replaced by a fresh chat-only root.
          await expect(
            workspacePanel(page).locator('[data-tab-group-body-id]:visible')
          ).toHaveCount(2)
          // SAFETY: the shortcut must not overwrite saved tool selection with a focus request.
          await expect(second).toHaveAttribute('data-active', 'true')
          if (flags.avatar) {
            // SAFETY: selected tool restoration must not silently select Avatar over the saved root tool.
            await expect(avatarTab(page)).toHaveAttribute('aria-selected', 'false')
          }
          await workspaceLauncher(page).click()
          if (flags.avatar) {
            await expectAvatarSelected(page)
          } else {
            // SAFETY: the tools-only launcher is a toggle; minimizing must not discard saved tools.
            await expect(workspacePanel(page)).toHaveCount(0)
            await expect.poll(() => floatingTools(page)).toEqual(savedTools)
            await workspaceLauncher(page).click()
            // SAFETY: reopening resumes both saved split panes and the selected right note, not Avatar.
            await expect(workspacePanel(page)).toBeVisible()
            await expect(first).toBeVisible()
            await expect(second).toBeVisible()
            await expect(second).toHaveAttribute('data-active', 'true')
            await expect(
              workspacePanel(page).locator('[data-tab-group-body-id]:visible')
            ).toHaveCount(2)
            await expect(avatarTab(page)).toHaveCount(0)
            await expect.poll(() => floatingTools(page)).toEqual(savedTools)
          }
        } else {
          await expectAvatarSelected(page)
          await expectAvatarReady(page)
          // SAFETY: tools-off must hide existing tool tabs without deleting their saved data.
          await expect(first).toBeHidden()
          // SAFETY: all tool groups, including the focused split, must be gated.
          await expect(second).toBeHidden()
          // SAFETY: chat-only mode must not expose a tool creation control.
          await expect(
            workspacePanel(page).getByRole('button', { name: 'New tab', exact: true })
          ).toHaveCount(0)
          // SAFETY: chat may not start a floating terminal while tools are disabled.
          await expect(workspacePanel(page).locator('.xterm')).toHaveCount(0)
        }
      }
      await captureAvatarWorkspace(page, testInfo, `avatar-workspace-sc4-restored-${name}-${theme}`)

      // Re-enable Avatar alone first: it must be reachable without turning tools on.
      if (!flags.avatar) {
        await setAvailability(page, true, flags.tools)
        await openAvatarWorkspace(page)
        await expectAvatarReady(page)
        // SAFETY: enabling Avatar is not permission to enable the separate tools setting.
        expect(
          await page.evaluate(() => window.__store?.getState().settings?.floatingTerminalEnabled)
        ).toBe(flags.tools)
      }
      await setAvailability(page, true, true)
      await openAvatarWorkspace(page)
      await expectAvatarReady(page)
      // SAFETY: feature re-enablement must restore the exact saved tools and split topology.
      await expect.poll(() => floatingTools(page)).toEqual(savedTools)
      // SAFETY: retained tabs must actually render again, not just survive in a store array.
      await expect(first).toBeVisible()
      // SAFETY: the second split's tool must also be restored.
      await expect(second).toBeVisible()
      await second.click()
      // SAFETY: a restored editor remains activatable after disable/re-enable.
      await expect(second).toHaveAttribute('data-active', 'true')
      await captureAvatarWorkspace(
        page,
        testInfo,
        `avatar-workspace-sc4-reenabled-${name}-${theme}`
      )
    })
  }

  test(`one launcher follows its configured location and falls back when the status bar is hidden (${theme})`, async ({
    quirkyPage: page,
    claudeStub
  }, testInfo) => {
    await installAvatarProvider(claudeStub)
    await configureAvatarWorkspace(page, claudeStub, { theme, tools: false })
    await openAvatarWorkspace(page)
    await expectAvatarReady(page)
    await page.evaluate(async () => {
      const state = window.__store?.getState()
      if (!state) {
        throw new Error('Quirky store is unavailable')
      }
      state.setStatusBarVisible(true)
      await state.updateSettingsOrThrow({ floatingTerminalTriggerLocation: 'status-bar' })
    })
    // SAFETY: changing placement moves the one launcher instead of retaining a floating duplicate.
    await expect(workspaceLauncher(page)).toHaveCount(1)
    // SAFETY: configured status-bar placement must actually be used when it is available.
    await expect(page.getByTestId('avatar-status-segment')).toBeVisible()
    await workspaceLauncher(page).click()
    await expectAvatarSelected(page)
    await captureAvatarWorkspace(page, testInfo, `avatar-workspace-launcher-status-bar-${theme}`)
    await page.evaluate(() => window.__store?.getState().setStatusBarVisible(false))
    // SAFETY: hiding the configured slot must not strand enabled chat or duplicate its launcher.
    await expect(workspaceLauncher(page)).toHaveCount(1)
    // SAFETY: the fallback must be visible, not an invisible status-bar control left in the DOM.
    await expect(workspaceLauncher(page)).toBeVisible()
    await workspaceLauncher(page).click()
    await expectAvatarSelected(page)
    // SAFETY: unrelated sidebar content must not be used as a second desktop Avatar destination.
    await expect(page.getByTestId('avatar-pane')).toHaveCount(1)
    // SAFETY: the surviving pane is inside the workspace, never a recreated right sidebar tab.
    await expect(avatarPane(page)).toBeVisible()
    await captureAvatarWorkspace(page, testInfo, `avatar-workspace-launcher-fallback-${theme}`)
  })
}
