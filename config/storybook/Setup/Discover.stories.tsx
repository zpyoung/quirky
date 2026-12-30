import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import FeatureWallModal from '@/components/feature-wall/FeatureWallModal'
import FeatureTipsModal from '@/components/feature-tips/FeatureTipsModal'
import { SessionSearchTipDialog } from '@/components/feature-tips/SessionSearchTipDialog'
import type { SessionSearchTipStage } from '@/components/feature-tips/use-session-search-tip-setup'
import { ImportFromOrcaFirstLaunchOffer } from '@/components/import-from-orca/ImportFromOrcaFirstLaunchOffer'
import { ImportFromOrcaReport } from '@/components/import-from-orca/ImportFromOrcaReport'
import { ImportFromOrcaSettingsSection } from '@/components/import-from-orca/ImportFromOrcaSettingsSection'
import { resetImportOfferStateForTests } from '@/components/import-from-orca/import-from-orca-offer-state'
import { localPreflightContextKey, getLocalPreflightContext } from '@/lib/local-preflight-context'
import { getProviderRuntimeContextKey } from '@/lib/provider-runtime-context'
import { useAppStore } from '@/store'
import { FEATURE_TIPS, type FeatureTipId } from '../../../src/shared/feature-tips'
import type { GlobalSettings } from '../../../src/shared/global-settings-types'
import { storyEnvironment } from '../environment'
import {
  githubStatus,
  importReports,
  pinStorageKeys,
  setupSettings,
  setupShell,
  updateSetupSettings,
  useSetupSession
} from './setup-data'

type Args = {
  surface: 'wall' | 'tip' | 'search-tip' | 'import-offer' | 'import-settings' | 'import-report'
  tip: FeatureTipId
  searchStage: SessionSearchTipStage
  importResult: keyof typeof importReports | 'busy'
  chatDefault: boolean
  cliBusy: boolean
}

const wallStorageKeys = [
  'visitedWorkflows',
  'completedWorkflows',
  'visitedAgentSteps',
  'completedAgentSteps',
  'visitedWorkbenchSteps',
  'completedWorkbenchSteps',
  'visitedReviewSteps',
  'completedReviewSteps'
].map((key) => `quirky.featureWall.${key}.v1`)
const importDismissedKey = 'importFromOrca.offerDismissed'

function DiscoveryModal({ args, theme }: { args: Args; theme: GlobalSettings['theme'] }) {
  const ready = useSetupSession(() => {
    const isWall = args.surface === 'wall'
    const settings = { ...setupSettings(theme), defaultAgentOpensChat: args.chatDefault }
    const closeModal = (): void => useAppStore.setState({ activeModal: 'none' })
    return {
      prepare: isWall ? () => pinStorageKeys(wallStorageKeys) : undefined,
      store: {
        activeModal: isWall ? 'feature-wall' : 'feature-tips',
        modalData: isWall ? { source: 'help_menu' } : { tipId: args.tip },
        closeModal,
        settings,
        updateSettings: updateSetupSettings,
        updateSettingsOrThrow: updateSetupSettings,
        openSettingsPage: () => {},
        openSettingsTarget: () => {},
        showAiVaultSearch: () => {},
        markFeatureTipsSeen: () => {},
        nativeChatUpgradeTipVariant: args.chatDefault ? 'standard' : 'keep-terminal',
        preflightStatus: githubStatus(true, true),
        preflightStatusChecked: true,
        preflightStatusContextKey: localPreflightContextKey(
          getLocalPreflightContext(useAppStore.getState())
        ),
        linearStatusContextKey: getProviderRuntimeContextKey(settings),
        jiraStatusContextKey: getProviderRuntimeContextKey(settings),
        linearStatusChecked: true,
        jiraStatusChecked: true,
        refreshPreflightStatus: async () => {},
        checkLinearConnection: async () => {},
        checkJiraConnection: async () => {},
        fetchRateLimits: async () => {}
      },
      api: {
        app: { getFeatureWallAssetBaseUrl: async () => '' },
        shell: setupShell,
        cli: {
          install: () =>
            args.cliBusy
              ? new Promise(() => {})
              : Promise.reject(new TypeError('Could not write the CLI launcher.'))
        },
        runtime: {
          call: async () => ({
            id: 'setup-story',
            ok: false,
            error: { code: 'unavailable', message: 'This story has no runtime accounts.' }
          })
        }
      }
    }
  })
  if (!ready) {
    return null
  }
  return args.surface === 'wall' ? <FeatureWallModal /> : <FeatureTipsModal />
}

function SessionSearchExample({ stage }: { stage: SessionSearchTipStage }) {
  const [open, setOpen] = useState(true)
  const [currentStage, setCurrentStage] = useState(stage)
  const tip = FEATURE_TIPS.find(({ id }) => id === 'agent-session-search')
  if (!tip) {
    throw new TypeError('Session search tip is missing from the feature tip registry')
  }
  return (
    <SessionSearchTipDialog
      open={open}
      tip={tip}
      primaryBusy={false}
      stage={currentStage}
      status={
        currentStage === 'ready'
          ? {
              enabled: true,
              phase: 'current',
              filesIndexed: 42,
              filesDue: 0,
              filesFailed: 0,
              messagesIndexed: 218,
              degradedRoots: [],
              lastReconcileAt: 1,
              lastSweepCompletedAt: 1,
              generation: 1
            }
          : null
      }
      onOpenChange={setOpen}
      onPrimaryAction={() =>
        currentStage === 'offer' ? setCurrentStage('indexing') : setOpen(false)
      }
      onSettingsClick={() => setOpen(false)}
    />
  )
}

function ImportExample({ args }: { args: Args }) {
  const ready = useSetupSession(() => {
    let runs = 0
    return {
      prepare:
        args.surface === 'import-offer'
          ? () => {
              const restore = pinStorageKeys([importDismissedKey])
              resetImportOfferStateForTests()
              return () => {
                resetImportOfferStateForTests()
                restore()
              }
            }
          : undefined,
      api: {
        importFromOrca: {
          detect: async () => ({ sourceFound: true, quirkyHasRepos: false, offerFirstRun: true }),
          run: ({ mode }) => {
            runs += 1
            if (args.importResult === 'busy') {
              return new Promise(() => {})
            }
            const result =
              args.surface === 'import-settings' && args.importResult === 'rollback' && runs > 1
                ? importReports.complete
                : importReports[args.importResult]
            return Promise.resolve({ ...result, mode })
          }
        }
      }
    }
  })
  if (!ready) {
    return null
  }
  if (args.surface === 'import-offer') {
    return <ImportFromOrcaFirstLaunchOffer />
  }
  return (
    <div className="mx-auto max-w-3xl p-8">
      {args.surface === 'import-report' && args.importResult !== 'busy' ? (
        <ImportFromOrcaReport report={importReports[args.importResult]} />
      ) : (
        <ImportFromOrcaSettingsSection />
      )}
    </div>
  )
}

const meta: Meta<Args> = {
  title: 'Setup/Discover',
  args: {
    surface: 'wall',
    tip: 'cmd-j-palette',
    searchStage: 'offer',
    importResult: 'denied',
    chatDefault: false,
    cliBusy: false
  },
  render: (args, { id, globals }) => {
    const { theme } = storyEnvironment(globals)
    const key = `${id}:${theme}:${JSON.stringify(args)}`
    if (args.surface === 'search-tip') {
      return <SessionSearchExample key={key} stage={args.searchStage} />
    }
    return args.surface === 'wall' || args.surface === 'tip' ? (
      <DiscoveryModal key={key} args={args} theme={theme} />
    ) : (
      <ImportExample key={key} args={args} />
    )
  }
}
export default meta
type Story = StoryObj<Args>

export const FeatureWall: Story = {
  play: async ({ canvasElement, userEvent }) => {
    const body = within(canvasElement.ownerDocument.body)
    const dialog = await body.findByRole('dialog', { name: 'Get to know Quirky' })
    const wall = within(dialog)
    const workspaces = wall.getByRole('tab', { name: /Workspaces/ })
    await expect(workspaces).toHaveAttribute('aria-selected', 'true')
    workspaces.focus()
    await userEvent.keyboard('{ArrowDown}')
    await expect(wall.getByRole('tab', { name: /Tasks/ })).toHaveAttribute('aria-selected', 'true')
    await userEvent.keyboard('{Home}')
    await expect(workspaces).toHaveAttribute('aria-selected', 'true')
  }
}

async function selectFeatureWallWorkflow(
  canvasElement: HTMLElement,
  userEvent: Parameters<NonNullable<Story['play']>>[0]['userEvent'],
  name: RegExp
): Promise<void> {
  const body = within(canvasElement.ownerDocument.body)
  const dialog = await body.findByRole('dialog', { name: 'Get to know Quirky' })
  const tab = within(dialog).getByRole('tab', { name })
  await userEvent.click(tab)
  await expect(tab).toHaveAttribute('aria-selected', 'true')
}

export const FeatureWallTasks: Story = {
  play: async ({ canvasElement, userEvent }) => {
    await selectFeatureWallWorkflow(canvasElement, userEvent, /Tasks/)
  }
}

export const FeatureWallAgents: Story = {
  play: async ({ canvasElement, userEvent }) => {
    await selectFeatureWallWorkflow(canvasElement, userEvent, /Agents/)
  }
}

export const FeatureWallWorkbench: Story = {
  play: async ({ canvasElement, userEvent }) => {
    await selectFeatureWallWorkflow(canvasElement, userEvent, /Workbench/)
  }
}

export const FeatureWallCodeReview: Story = {
  play: async ({ canvasElement, userEvent }) => {
    await selectFeatureWallWorkflow(canvasElement, userEvent, /Code Review/)
  }
}

export const CommandPaletteTip: Story = {
  args: { surface: 'tip', tip: 'cmd-j-palette' },
  play: async ({ canvasElement, userEvent }) => {
    const body = within(canvasElement.ownerDocument.body)
    const dialog = await waitFor(async () => {
      const candidate = body.getByRole('dialog', { name: /^Jump to a worktree with / })
      await expect(candidate).toBeVisible()
      return candidate
    })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Got it' }))
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
  }
}

export const VoiceDictationTip: Story = {
  args: { surface: 'tip', tip: 'voice-dictation' },
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(() =>
      expect(body.getByRole('dialog', { name: 'Dictate into any pane' })).toBeVisible()
    )
  }
}

export const CliSetupTip: Story = {
  args: { surface: 'tip', tip: 'quirky-cli' },
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(() =>
      expect(
        body.getByRole('dialog', { name: 'Let agents drive Quirky with the Quirky CLI' })
      ).toBeVisible()
    )
  }
}

export const CliSetupInstalling: Story = {
  args: { surface: 'tip', tip: 'quirky-cli', cliBusy: true },
  play: async ({ canvasElement, userEvent }) => {
    const body = within(canvasElement.ownerDocument.body)
    const install = await waitFor(async () => {
      const dialog = body.getByRole('dialog', {
        name: 'Let agents drive Quirky with the Quirky CLI'
      })
      const button = within(dialog).getByRole('button', { name: 'Install CLI & Skills' })
      await expect(button).toBeVisible()
      return button
    })
    await userEvent.click(install)
    await waitFor(() => {
      const dialog = body.getByRole('dialog', {
        name: 'Let agents drive Quirky with the Quirky CLI'
      })
      return expect(within(dialog).getByRole('button', { name: 'Installing...' })).toBeDisabled()
    })
  }
}

export const NativeChatUpgradeTip: Story = {
  args: { surface: 'tip', tip: 'native-chat-upgrade' },
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(async () => {
      const dialog = within(body.getByRole('dialog', { name: 'Native chat got an upgrade' }))
      await expect(dialog.getByRole('button', { name: 'Enable Now' })).toBeVisible()
      await expect(dialog.getByRole('button', { name: 'Leave Off' })).toBeVisible()
    })
  }
}

export const NativeChatAlreadyDefault: Story = {
  args: { surface: 'tip', tip: 'native-chat-upgrade', chatDefault: true },
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(async () => {
      const dialog = within(body.getByRole('dialog', { name: 'Native chat got an upgrade' }))
      await expect(dialog.getByRole('button', { name: 'Got It' })).toBeVisible()
      await expect(dialog.queryByRole('button', { name: 'Enable Now' })).not.toBeInTheDocument()
    })
  }
}

export const SessionSearchTip: Story = {
  args: { surface: 'search-tip' },
  play: async ({ canvasElement, userEvent }) => {
    const body = within(canvasElement.ownerDocument.body)
    const enable = await waitFor(async () => {
      const dialog = body.getByRole('dialog', { name: 'Search every agent session' })
      const button = within(dialog).getByRole('button', { name: 'Turn on session search' })
      await expect(button).toBeVisible()
      return button
    })
    await userEvent.click(enable)
    await waitFor(() =>
      expect(body.getByRole('heading', { name: 'Indexing your agent sessions' })).toBeVisible()
    )
  }
}

export const SessionSearchIndexing: Story = {
  args: { surface: 'search-tip', searchStage: 'indexing' },
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(async () => {
      const dialog = body.getByRole('dialog', { name: 'Indexing your agent sessions' })
      await expect(dialog).toBeVisible()
      await expect(within(dialog).getByRole('status')).toHaveTextContent('Finding your sessions…')
    })
  }
}

export const SessionSearchReady: Story = {
  args: { surface: 'search-tip', searchStage: 'ready' },
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(() => {
      const dialog = body.getByRole('dialog', { name: 'Session search is ready' })
      return expect(within(dialog).getByRole('button', { name: 'Start searching' })).toBeVisible()
    })
  }
}

export const OrcaFirstLaunchOffer: Story = {
  args: { surface: 'import-offer' },
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(() => {
      const dialog = body.getByRole('dialog', { name: 'Import your setup from Orca Dev?' })
      return expect(within(dialog).getByRole('button', { name: 'Not now' })).toBeVisible()
    })
  }
}

export const OrcaKeychainDenied: Story = {
  args: { surface: 'import-report', importResult: 'denied' },
  play: async ({ canvas }) => {
    await expect(
      await canvas.findByText(/Access to the Orca Dev keychain item was denied/)
    ).toBeVisible()
  }
}

export const OrcaImportRunning: Story = {
  args: { surface: 'import-offer', importResult: 'busy' },
  play: async ({ canvasElement, userEvent }) => {
    const body = within(canvasElement.ownerDocument.body)
    const dialog = await body.findByRole('dialog', { name: 'Import your setup from Orca Dev?' })
    const offer = within(dialog)
    await userEvent.click(offer.getByRole('button', { name: 'Import from Orca Dev' }))
    await expect(await offer.findByRole('button', { name: 'Importing...' })).toBeDisabled()
    await expect(offer.getByRole('button', { name: 'Not now' })).toBeDisabled()
  }
}

export const OrcaImportFinished: Story = {
  args: { surface: 'import-report', importResult: 'complete' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('Import finished.')).toBeVisible()
    await expect(canvas.getByText('worktrees')).toBeVisible()
  }
}

export const OrcaNothingNew: Story = {
  args: { surface: 'import-report', importResult: 'empty' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('Nothing new to import.')).toBeVisible()
  }
}

export const OrcaImportRollback: Story = {
  args: { surface: 'import-report', importResult: 'rollback' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(/everything it wrote was rolled back/)).toBeVisible()
  }
}

export const OrcaImportRetry: Story = {
  args: { surface: 'import-settings', importResult: 'rollback' },
  play: async ({ canvas, userEvent }) => {
    const retry = await canvas.findByRole('button', { name: 'Import from Orca Dev' })
    await userEvent.click(retry)
    await expect(await canvas.findByText('Import did not finish.')).toBeVisible()
    await userEvent.click(retry)
    await expect(await canvas.findByText('Import finished.')).toBeVisible()
    await expect(canvas.queryByText('Import did not finish.')).not.toBeInTheDocument()
  }
}
