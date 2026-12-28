import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { normalizeSshTarget } from '../../src/main/persistence/leasing-ssh-ptys/ssh-normalization'
import { parseScreenContextEnvelope } from '../../src/shared/avatar/avatar-envelopes'
import { toSshExecutionHostId } from '../../src/shared/execution-host'
import { getE2ECompletedOnboardingProfile } from './helpers/e2e-completed-onboarding-profile'
import { expect } from './helpers/quirky-app'
import {
  addWorkspaceTerminal,
  avatarComposer,
  avatarPane,
  avatarThread,
  captureAvatarWorkspace,
  configureAvatarWorkspace,
  expectAvatarReady,
  installAvatarProvider,
  openAvatarWorkspace,
  readAvatarProviderTurns,
  test,
  workspaceLauncher,
  workspacePanel
} from './helpers/avatar-workspace'

const TARGET_ID = 'avatar-workspace-build-host'
const FOLDER_ID = 'avatar-workspace-docs'
const HOST_ID = toSshExecutionHostId(TARGET_ID)

// This is a saved, disconnected SSH folder, not a fake RPC host. Context selection must work
// without connecting to it; the real local provider must still receive the next message.
test.use({
  profileSetup: {
    prepare: async (directory) => {
      const profile = getE2ECompletedOnboardingProfile()
      await writeFile(
        path.join(directory, 'quirky-data.json'),
        JSON.stringify({
          ...profile,
          settings: {
            ...profile.settings,
            avatar: { enabled: false, engine: { agent: 'claude', model: null }, fallback: null }
          },
          sshTargetGenerationCounter: 1,
          sshTargets: [
            normalizeSshTarget({
              id: TARGET_ID,
              label: 'build-host',
              host: '127.0.0.1',
              configHost: '127.0.0.1',
              port: 1,
              username: 'nobody',
              source: 'manual',
              generation: 1,
              reconnectOnLaunch: false
            })
          ],
          projectGroups: [
            {
              id: 'avatar-remote-folders',
              name: 'Remote folders',
              parentPath: '/srv/docs',
              connectionId: TARGET_ID,
              parentGroupId: null,
              createdFrom: 'manual',
              tabOrder: 0,
              isCollapsed: false,
              color: null,
              createdAt: 1,
              updatedAt: 1
            }
          ],
          folderWorkspaces: [
            {
              id: FOLDER_ID,
              projectGroupId: 'avatar-remote-folders',
              name: 'Docs',
              folderPath: '/srv/docs',
              connectionId: TARGET_ID,
              linkedTask: null,
              comment: '',
              isArchived: false,
              isUnread: false,
              isPinned: false,
              sortOrder: 0,
              lastActivityAt: 1,
              createdAt: 1,
              updatedAt: 1
            }
          ]
        })
      )
    }
  }
})

function messageText(raw: string): string {
  const message = z
    .object({
      content: z.union([
        z.string(),
        z.array(z.object({ type: z.literal('text'), text: z.string() }))
      ])
    })
    .parse(JSON.parse(raw))
  return typeof message.content === 'string'
    ? message.content
    : message.content.map(({ text }) => text).join('\n')
}

// SAFETY: both literals are supported appearance settings.
for (const theme of ['dark', 'light'] as const) {
  test(`SC-3: remote Seeing is omitted for one send without changing the local conversation (${theme})`, async ({
    quirkyPage: page,
    claudeStub
  }, testInfo) => {
    await installAvatarProvider(claudeStub)
    await configureAvatarWorkspace(page, claudeStub, { theme })
    await openAvatarWorkspace(page)
    await expectAvatarReady(page)
    const originalThread = await avatarThread(page)
    const localWorkspace = await page.evaluate(() => window.__store?.getState().activeWorktreeId)
    if (!localWorkspace) {
      throw new Error('No underlying local project')
    }
    await avatarComposer(page).fill('Keep watching this local project')
    await avatarComposer(page).press('Enter')
    // SAFETY: establish real conversation history before switching the underlying folder.
    await expect(
      avatarPane(page).getByText('I will keep watching the open jobs.', { exact: true })
    ).toBeVisible({ timeout: 30_000 })
    const terminalId = await addWorkspaceTerminal(page)
    await page.evaluate(
      ({ folderId, hostId }) => {
        const state = window.__store?.getState()
        if (!state?.folderWorkspaces.some((folder) => folder.id === folderId)) {
          throw new Error('Saved remote folder was not hydrated')
        }
        state.setActiveFolderWorkspace(folderId, hostId)
      },
      { folderId: FOLDER_ID, hostId: HOST_ID }
    )
    // SAFETY: the underlying remote-folder selection must not close or retarget the floating terminal.
    await expect(workspacePanel(page).locator('.xterm:visible')).toHaveCount(1)
    await workspaceLauncher(page).click()
    const draftChip = avatarPane(page)
      .getByTestId('avatar-context-chip')
      .filter({
        has: page.getByRole('button', { name: "Don't send what you're looking at", exact: true })
      })
    // SAFETY: the next-send suggestion must identify both the folder and the remote host.
    await expect(draftChip).toContainText('Docs')
    // SAFETY: a folder-only label is ambiguous when local and remote folders share names.
    await expect(draftChip).toContainText('build-host')
    // SAFETY: the floating terminal is a separate tool and must not become Seeing context.
    await expect(draftChip).not.toContainText('Terminal 1')
    // SAFETY: remote navigation keeps the existing local Avatar thread owner and backing tab.
    expect(await avatarThread(page)).toEqual(originalThread)
    // SAFETY: the earlier local reply stays in the same native transcript.
    await expect(
      avatarPane(page).getByText('Keep watching this local project', { exact: true })
    ).toBeVisible()
    await captureAvatarWorkspace(page, testInfo, `avatar-workspace-sc3-remote-seeing-${theme}`)
    await draftChip
      .getByRole('button', { name: "Don't send what you're looking at", exact: true })
      .click()
    // SAFETY: clearing removes the draft envelope, not the transcript's previous context chips.
    await expect(draftChip).toHaveCount(0)
    await captureAvatarWorkspace(page, testInfo, `avatar-workspace-sc3-cleared-${theme}`)
    const withoutContext = 'What needs me?'
    await avatarComposer(page).fill(withoutContext)
    await avatarComposer(page).press('Enter')
    // SAFETY: the real local provider must accept the send while a remote folder is selected.
    await expect(avatarPane(page).getByText('Your review is ready.', { exact: true })).toBeVisible({
      timeout: 30_000
    })
    const firstSend = (await readAvatarProviderTurns(claudeStub))
      .map(messageText)
      .find((text) => text.endsWith(withoutContext))
    // SAFETY: a missing captured send cannot count as successful context removal.
    expect(firstSend).toBeDefined()
    // SAFETY: inspect the actual provider payload, not just the missing UI chip.
    expect(firstSend).not.toContain('<screen-context>')
    // SAFETY: context removal is for one send only; the remote suggestion must return for the next draft.
    await expect(draftChip).toContainText('build-host')
    // SAFETY: restoring only the host without the folder would still lose the selected context.
    await expect(draftChip).toContainText('Docs')
    await captureAvatarWorkspace(page, testInfo, `avatar-workspace-sc3-next-draft-${theme}`)
    const withContext = 'Keep watching the remote Docs folder'
    await avatarComposer(page).fill(withContext)
    await avatarComposer(page).press('Enter')
    // SAFETY: wait on the provider response, not an optimistic user bubble.
    await expect(
      avatarPane(page).getByText('I will keep watching the open jobs.', { exact: true })
    ).toHaveCount(2, { timeout: 30_000 })
    const secondSend = (await readAvatarProviderTurns(claudeStub))
      .map(messageText)
      .find((text) => text.endsWith(withContext))
    if (!secondSend) {
      throw new Error('The second message did not reach the local provider')
    }
    const envelope = parseScreenContextEnvelope(secondSend)
    // SAFETY: validate the delivered envelope against the shared schema and exact selected owner.
    expect(envelope.ctx).toMatchObject({ worktreeId: `folder:${FOLDER_ID}`, hostId: HOST_ID })
    // SAFETY: never expose floating contents as the underlying context tab.
    expect(envelope.ctx?.tab?.id).not.toBe(terminalId)
    // SAFETY: context metadata must not alter the actual user message.
    expect(envelope.rest).toBe(withContext)
    // SAFETY: all remote-target sends must still belong to the original local conversation.
    expect(await avatarThread(page)).toEqual(originalThread)
    // SAFETY: a remote send cannot discard the independent floating tool.
    await expect(workspacePanel(page).locator(`[data-tab-id="${terminalId}"]`)).toBeVisible()
    await page.evaluate((id) => window.__store?.getState().setActiveWorktree(id), localWorkspace)
    // SAFETY: a missing chip cannot count as a successful update back to local context.
    await expect(draftChip).toBeVisible()
    // SAFETY: returning to the local project updates the suggestion without changing conversations.
    await expect(draftChip).not.toContainText('build-host')
    // SAFETY: local navigation must retain the transcript in the same thread as well.
    expect(await avatarThread(page)).toEqual(originalThread)
    await captureAvatarWorkspace(page, testInfo, `avatar-workspace-sc3-local-return-${theme}`)
  })
}
