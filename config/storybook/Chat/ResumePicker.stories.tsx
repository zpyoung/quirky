import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import AiVaultSessionHistoryDialog from '@/components/right-sidebar/AiVaultSessionHistoryDialog'
import { openAgentSessionHistoryModal } from '@/components/right-sidebar/agent-session-history-modal'
import { resetAiVaultForcedRescanThrottleForTest } from '@/components/right-sidebar/ai-vault-session-refresh'
import { resetAiVaultScanProgressStoreForTests } from '@/components/right-sidebar/ai-vault-scan-progress-store'
import { aiVaultSearchHitToSession } from '@/components/right-sidebar/ai-vault-search-session'
import { Button } from '@/components/ui/button'
import { DEFAULT_AI_VAULT_SEARCH_SETTINGS } from '../../../src/shared/ai-vault-search-settings'
import type { AiVaultSearchHit } from '../../../src/shared/ai-vault-search-types'
import { agentRepo, agentWorkspace } from '../Agents/agent-data'
import { installAiFixture, useAiFixture, useAiSettings } from '../Settings/ai-data'

const transcripts = [
  { agent: 'claude', sessionId: 'keyboard-claude', title: 'Keyboard focus audit' },
  { agent: 'codex', sessionId: 'keyboard-codex', title: 'Keyboard shortcuts review' },
  { agent: 'claude', sessionId: 'contrast-claude', title: 'Contrast review' }
] satisfies Pick<AiVaultSearchHit, 'agent' | 'sessionId' | 'title'>[]
const hits = transcripts.map((row): AiVaultSearchHit => ({
  ...row,
  cwd: agentWorkspace.path,
  branch: agentWorkspace.branch,
  updatedAt: '2026-12-28T16:00:00.000Z',
  messageCount: 4,
  score: 1,
  source: { presence: 'present' },
  evidence: null,
  structuredSession: { sessionId: row.sessionId, workspaceId: agentWorkspace.id }
}))

function openHistory() {
  openAgentSessionHistoryModal({
    workspace: { worktreeId: agentWorkspace.id, executionHostId: 'local' },
    chatTabId: 'storybook-resume-chat',
    initialQuery: 'keyboard',
    agent: 'claude'
  })
}

function ResumePicker() {
  const { settings } = useAiSettings({
    aiVaultSearch: { ...DEFAULT_AI_VAULT_SEARCH_SETTINGS, enabled: true }
  })
  const ready = useAiFixture(() => {
    const restore = installAiFixture(
      {
        settings,
        activeModal: 'none',
        modalData: {},
        activeWorktreeId: agentWorkspace.id,
        repos: [agentRepo],
        worktreesByRepo: { [agentRepo.id]: [agentWorkspace] },
        runtimeEnvironments: []
      },
      {},
      {
        aiVault: {
          listSessions: async () => ({
            sessions: hits.map((hit) => aiVaultSearchHitToSession(hit, 'local')),
            issues: [],
            scannedAt: '2026-12-28T16:00:00.000Z'
          }),
          cancelListSessions: async () => {},
          searchSessions: async ({ query, filters }) => ({
            kind: 'results',
            hits: hits.filter(
              (hit) =>
                hit.title.toLowerCase().includes(query.toLowerCase()) &&
                (filters?.agents?.includes(hit.agent) ?? true)
            ),
            page: { cursor: null, hasMore: false },
            generation: 1,
            truncated: { candidates: false, snippets: 0, query: false, freshness: false },
            durationMs: 0
          })
        }
      }
    )
    openHistory()
    return () => {
      resetAiVaultForcedRescanThrottleForTest()
      resetAiVaultScanProgressStoreForTests()
      restore()
    }
  })
  return ready ? (
    <>
      <Button onClick={openHistory}>Open session history</Button>
      <AiVaultSessionHistoryDialog />
    </>
  ) : null
}

const meta = { title: 'Chat/Resume Picker', component: ResumePicker } satisfies Meta<
  typeof ResumePicker
>
export default meta

type Story = StoryObj<typeof meta>

export const SessionHistory: Story = {
  play: async ({ canvas, canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body)
    const modal = await page.findByRole('dialog', { name: 'Agent Session History' })
    const dialog = within(modal)
    const search = dialog.getByRole('textbox', { name: 'Search sessions' })
    await waitFor(() => expect(search).toHaveFocus())
    await expect(search).toHaveValue('keyboard')
    await waitFor(() => expect(dialog.getByText('Keyboard focus audit')).toBeVisible())
    await expect(dialog.queryByText('Keyboard shortcuts review')).not.toBeInTheDocument()

    await userEvent.click(dialog.getByRole('button', { name: 'Session History view options' }))
    const menu = within(await page.findByRole('menu'))
    await expect(menu.getByRole('menuitemcheckbox', { name: 'Claude' })).toBeChecked()
    const codex = menu.getByRole('menuitemcheckbox', { name: 'Codex' })
    await expect(codex).not.toBeChecked()
    await userEvent.click(codex)
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(page.queryByRole('menu')).not.toBeInTheDocument())
    await waitFor(() => expect(dialog.getByText('Keyboard shortcuts review')).toBeVisible())

    await userEvent.clear(search)
    await userEvent.type(search, 'contrast')
    await waitFor(() => expect(dialog.getByText('Contrast review')).toBeVisible())
    await expect(dialog.queryByText('Keyboard focus audit')).not.toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    await expect(search).toHaveValue('')
    await waitFor(() => expect(modal).toBeVisible())
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(modal).not.toBeInTheDocument())

    await userEvent.click(canvas.getByRole('button', { name: 'Open session history' }))
    const reopened = within(await page.findByRole('dialog', { name: 'Agent Session History' }))
    await expect(reopened.getByRole('textbox', { name: 'Search sessions' })).toHaveValue('keyboard')
    await waitFor(() => expect(reopened.getByText('Keyboard focus audit')).toBeVisible())
    await expect(reopened.queryByText('Keyboard shortcuts review')).not.toBeInTheDocument()
  }
}
