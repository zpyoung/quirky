import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, fn, waitFor, within } from 'storybook/test'
import { FullDiskAccessNudgeToast } from '@/components/macos-permissions/FullDiskAccessNudgeToast'
import {
  MacNotificationPermissionCard,
  type MacNotificationPermissionState
} from '@/components/notifications/mac-notification-permission-card'
import QuirkyYamlTrustDialog from '@/components/sidebar/QuirkyYamlTrustDialog'
import { Button } from '@/components/ui/button'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { installToolApi, useToolFixture } from '../Tools/file-data'

const meta = { title: 'Shell/Permissions' } satisfies Meta
export default meta
type Story = StoryObj<typeof meta>

function notificationPermissionStory(
  state: MacNotificationPermissionState,
  message: string,
  activateSettings = false
): Story {
  const openSystemSettings = fn<Window['api']['notifications']['openSystemSettings']>(
    async () => {}
  )
  const setup = () => {
    openSystemSettings.mockClear()
    return installToolApi({ notifications: { openSystemSettings } })
  }
  function NotificationPermissionExample() {
    const ready = useToolFixture(setup)
    return ready ? (
      <div className="max-w-2xl p-6">
        <MacNotificationPermissionCard state={state} />
      </div>
    ) : null
  }
  return {
    render: () => <NotificationPermissionExample />,
    async play({ canvas, userEvent }) {
      await waitFor(() => expect(canvas.getByText(message)).toBeVisible())
      if (activateSettings) {
        await userEvent.click(canvas.getByRole('button', { name: 'Open System Settings' }))
        await expect(openSystemSettings).toHaveBeenCalledTimes(1)
      }
    }
  }
}

export const CheckingNotificationPermission = notificationPermissionStory(
  'checking',
  'Checking notification permission…'
)
export const AwaitingMacOsDecision = notificationPermissionStory(
  'awaiting-permission',
  'Click Allow in the macOS dialog.'
)
export const NotificationPermissionEnabled = notificationPermissionStory(
  'enabled',
  'Notifications are enabled'
)
export const NotificationPermissionBlocked = notificationPermissionStory(
  'blocked',
  'macOS is not delivering Quirky notifications',
  true
)

function DiskAccessExample({ promptCount }: { promptCount: number }) {
  const [outcome, setOutcome] = useState<string | null>(null)
  return (
    <div className="p-6">
      {outcome === null ? (
        <FullDiskAccessNudgeToast
          promptCount={promptCount}
          onEnable={() => setOutcome('Full Disk Access settings requested')}
          onClose={() => setOutcome('Notice closed')}
          onDontShowAgain={() => setOutcome('Future notices muted')}
        />
      ) : (
        <output>{outcome}</output>
      )}
    </div>
  )
}

export const FileAccessPrompt: Story = {
  render: () => <DiskAccessExample promptCount={1} />,
  async play({ canvas }) {
    await expect(canvas.getByText('macOS showed a file access prompt')).toBeVisible()
  }
}

export const RepeatedFileAccessPrompts: Story = {
  render: () => <DiskAccessExample promptCount={5} />,
  async play({ canvas, userEvent }) {
    await expect(canvas.getByText('macOS showed 5 file access prompts')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Turn on Full Disk Access' }))
    await expect(canvas.getByRole('status')).toHaveTextContent(
      'Full Disk Access settings requested'
    )
  }
}

function TrustExample({ prompt }: { prompt: AppState['modalData'] }) {
  return (
    <div className="p-6">
      <Button
        variant="outline"
        onClick={() =>
          useAppStore.setState({ activeModal: 'confirm-quirky-yaml-hooks', modalData: prompt })
        }
      >
        Reopen hook prompt
      </Button>
      <QuirkyYamlTrustDialog />
    </div>
  )
}

function trustStory(options: {
  overrides?: AppState['modalData']
  title: RegExp
  checkbox: boolean
  action?: 'reset' | 'approve' | 'archive'
}): Story {
  const onResolve = fn<(decision: 'run' | 'skip') => void>()
  const approveScript = fn<AppState['markQuirkyHookScriptConfirmed']>()
  const alwaysTrust = fn<AppState['markQuirkyHookRepoAlwaysTrusted']>()
  const prompt = {
    repoId: 'fixture-relay',
    repoName: 'Relay',
    scriptKind: 'setup',
    scriptContent: 'pnpm install --frozen-lockfile',
    contentHash: 'fixture-reviewed-script',
    allowRepoWide: true,
    onResolve,
    ...options.overrides
  }
  return {
    beforeEach() {
      const {
        activeModal,
        modalData,
        closeModal,
        markQuirkyHookScriptConfirmed,
        markQuirkyHookRepoAlwaysTrusted
      } = useAppStore.getState()
      onResolve.mockClear()
      approveScript.mockClear()
      alwaysTrust.mockClear()
      useAppStore.setState({
        activeModal: 'confirm-quirky-yaml-hooks',
        modalData: prompt,
        closeModal: () => useAppStore.setState({ activeModal: 'none', modalData: {} }),
        markQuirkyHookScriptConfirmed: approveScript,
        markQuirkyHookRepoAlwaysTrusted: alwaysTrust
      })
      return () =>
        useAppStore.setState({
          activeModal,
          modalData,
          closeModal,
          markQuirkyHookScriptConfirmed,
          markQuirkyHookRepoAlwaysTrusted
        })
    },
    render: () => <TrustExample prompt={prompt} />,
    async play({ canvas, canvasElement, userEvent }) {
      const body = within(canvasElement.ownerDocument.body)
      const lookup = { name: options.title }
      const dialogScope = () => within(body.getByRole('dialog', lookup))
      const script = String(prompt.scriptContent)
      await waitFor(() => expect(dialogScope().getByText(script)).toBeVisible())
      const scope = dialogScope()
      await (options.checkbox
        ? expect(scope.getByRole('checkbox')).not.toBeChecked()
        : expect(scope.queryByRole('checkbox')).not.toBeInTheDocument())
      if (options.action === 'reset') {
        await userEvent.click(scope.getByRole('checkbox'))
        await userEvent.keyboard('{Escape}')
        await waitFor(() => expect(body.queryByRole('dialog')).not.toBeInTheDocument())
        await expect(onResolve).toHaveBeenCalledWith('skip')
        await expect(alwaysTrust).not.toHaveBeenCalled()
        await userEvent.click(canvas.getByRole('button', { name: 'Reopen hook prompt' }))
        await waitFor(() => expect(dialogScope().getByText(script)).toBeVisible())
        const reopened = dialogScope()
        await expect(reopened.getByRole('checkbox')).not.toBeChecked()
        await userEvent.click(reopened.getByRole('checkbox'))
        await userEvent.click(reopened.getByRole('button', { name: 'Run hooks' }))
        await expect(alwaysTrust).toHaveBeenCalledWith('fixture-relay')
        await expect(onResolve).toHaveBeenLastCalledWith('run')
      } else if (options.action === 'approve') {
        await expect(scope.getByText(/nothing runs now/i)).toBeVisible()
        await userEvent.click(scope.getByRole('button', { name: 'Approve' }))
        await expect(approveScript).toHaveBeenCalledWith(
          'fixture-relay',
          'setup',
          'fixture-reviewed-script'
        )
      } else if (options.action === 'archive') {
        await expect(scope.getByText('/fixture/shared-relay')).toBeVisible()
        await userEvent.click(scope.getByRole('button', { name: "Don't run" }))
        await expect(onResolve).toHaveBeenCalledWith('skip')
      }
      if (options.action) {
        await waitFor(() => expect(body.queryByRole('dialog')).not.toBeInTheDocument())
      }
    }
  }
}

export const FirstHookApproval = trustStory({
  title: /run setup script from relay/i,
  checkbox: true,
  action: 'reset'
})
export const ChangedHook = trustStory({
  overrides: { previouslyApproved: true },
  title: /setup script changed/i,
  checkbox: true
})
export const ReviewOnlyApproval = trustStory({
  overrides: { reviewOnly: true },
  title: /run setup script from relay/i,
  checkbox: true,
  action: 'approve'
})
export const CreatedBranchHookDiffers = trustStory({
  overrides: { createdBranchReview: true, allowRepoWide: false },
  title: /branch has different setup commands/i,
  checkbox: false
})
export const SharedFolderArchiveHook = trustStory({
  overrides: {
    localFolderArchive: true,
    scriptKind: 'archive',
    scriptContent: 'node scripts/archive.mjs',
    sharedFolder: '/fixture/shared-relay'
  },
  title: /run archive script from relay/i,
  checkbox: false,
  action: 'archive'
})
