import { useState, type ReactNode } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, fn, waitFor, within } from 'storybook/test'
import { CrashReportDialogSurface } from '@/components/crash-report/CrashReportDialogSurface'
import { RichMarkdownErrorBoundary } from '@/components/editor/RichMarkdownErrorBoundary'
import { RecoverableRenderErrorBoundary } from '@/components/error-boundaries/RecoverableRenderErrorBoundary'
import { Button } from '@/components/ui/button'
import type { CrashReportRecord } from '../../../src/shared/crash-reporting'
import { installToolApi, useToolFixture } from '../Tools/file-data'

const meta = { title: 'Shell/Recovery' } satisfies Meta
export default meta
type Story = StoryObj<typeof meta>

function UnavailablePane({ failed }: { failed: boolean }) {
  if (failed) {
    throw new Error('Fixture pane could not render')
  }
  return <p>Workspace pane restored</p>
}

function RecoveryExample({
  surface = 'workspace-shell'
}: {
  surface?: 'workspace-shell' | 'app-root' | 'overlay' | 'rich-markdown-editor'
}) {
  const [pane, setPane] = useState(0)
  const [armed, setArmed] = useState(true)
  const failed = pane === 0 && armed
  const paneContent = <UnavailablePane failed={failed} />
  return (
    <div
      className="space-y-3 p-6"
      onClickCapture={(event) => {
        if (
          event.target instanceof Element &&
          event.target.closest('button')?.textContent?.trim() === 'Retry'
        ) {
          setArmed(false)
        }
      }}
    >
      <Button variant="outline" onClick={() => setPane((current) => 1 - current)}>
        Switch pane
      </Button>
      {surface === 'rich-markdown-editor' ? (
        <RichMarkdownErrorBoundary fileId={`fixture-pane-${pane}`}>
          {paneContent}
        </RichMarkdownErrorBoundary>
      ) : (
        <RecoverableRenderErrorBoundary
          boundaryId={`storybook.${surface}`}
          surface={surface}
          compact={surface === 'overlay'}
          resetKey={pane}
          reportAsCrash={false}
          title={surface === 'app-root' ? 'Quirky hit a renderer error.' : undefined}
          description={
            surface === 'app-root'
              ? 'The app shell could not finish rendering. Retry to remount it, or relaunch Quirky if the error persists.'
              : undefined
          }
        >
          {paneContent}
        </RecoverableRenderErrorBoundary>
      )}
    </div>
  )
}

export const ContainedRenderFailure: Story = {
  render: () => <RecoveryExample />,
  async play({ canvas, userEvent }) {
    await expect(canvas.getByRole('alert')).toHaveTextContent(
      'The rest of the app is still running.'
    )
    await userEvent.click(canvas.getByRole('button', { name: 'Retry' }))
    await expect(await canvas.findByText('Workspace pane restored')).toBeVisible()
    await expect(canvas.queryByRole('alert')).not.toBeInTheDocument()
  }
}

export const RendererRootFailure: Story = {
  render: () => <RecoveryExample surface="app-root" />,
  async play({ canvas }) {
    await expect(canvas.getByRole('alert')).toHaveTextContent('Quirky hit a renderer error.')
    await expect(canvas.getByRole('button', { name: 'Retry' })).toBeVisible()
  }
}

export const CompactOverlayFailure: Story = {
  render: () => <RecoveryExample surface="overlay" />,
  async play({ canvas, userEvent }) {
    await expect(canvas.getByRole('alert')).toHaveTextContent('This part of Quirky hit an error.')
    await userEvent.click(canvas.getByRole('button', { name: 'Switch pane' }))
    await expect(await canvas.findByText('Workspace pane restored')).toBeVisible()
  }
}

function CrashBridge({ setup, children }: { setup: () => () => void; children: ReactNode }) {
  const ready = useToolFixture(setup)
  return ready ? children : null
}

const setupRendererErrorBridge = () =>
  installToolApi({
    crashReports: {
      recordRendererError: async () => ({ ok: true, report: null, deduped: false })
    }
  })

export const RichEditorFailure: Story = {
  render: () => (
    <CrashBridge setup={setupRendererErrorBridge}>
      <RecoveryExample surface="rich-markdown-editor" />
    </CrashBridge>
  ),
  async play({ canvas, userEvent }) {
    await waitFor(() => expect(canvas.getByText(/switch to source mode/i)).toBeVisible())
    await userEvent.click(canvas.getByRole('button', { name: 'Switch pane' }))
    await expect(await canvas.findByText('Workspace pane restored')).toBeVisible()
  }
}

const rendererCrash: CrashReportRecord = {
  id: 'fixture-renderer-crash',
  createdAt: '2026-12-01T12:30:00.000Z',
  status: 'pending',
  source: 'renderer',
  processType: 'renderer',
  reason: 'crashed',
  exitCode: 1,
  appVersion: '2026.12.1',
  platform: 'darwin',
  osRelease: '25.1.0',
  arch: 'arm64',
  electronVersion: '39.1.0',
  chromeVersion: '142.0.0.0',
  details: { activeView: 'workspace' },
  breadcrumbs: [{ createdAt: '2026-12-01T12:29:59.000Z', name: 'workspace_route_changed' }]
}

const recoveredCrash: CrashReportRecord = {
  ...rendererCrash,
  id: 'fixture-contained-crash',
  processType: 'react-render',
  reason: 'react-error-boundary',
  exitCode: null,
  details: {
    boundaryId: 'editor.rich-markdown',
    surface: 'rich-markdown-editor',
    errorMessage: 'Could not render the active document'
  }
}

function CrashDialogExample({
  initialReport,
  loading = false
}: {
  initialReport: CrashReportRecord | null
  loading?: boolean
}) {
  const [report, setReport] = useState(initialReport)
  const [open, setOpen] = useState(true)
  return (
    <div className="p-6">
      <Button variant="outline" onClick={() => setOpen(true)}>
        Report a crash
      </Button>
      <CrashReportDialogSurface
        open={open}
        report={report}
        loading={loading}
        onOpenChange={setOpen}
        onReportChange={setReport}
      />
    </div>
  )
}

function crashStory(
  report: CrashReportRecord | null,
  title: string,
  visibleCopy: string,
  loading = false,
  exerciseCopy = false
): Story {
  const copy = fn<Window['api']['crashReports']['copyLatestDiagnostics']>(async () => ({
    ok: true
  }))
  const dismiss = fn<Window['api']['crashReports']['dismiss']>(async () =>
    report ? { ...report, status: 'dismissed' } : null
  )
  const setup = () => {
    copy.mockClear()
    dismiss.mockClear()
    return installToolApi({ crashReports: { copyLatestDiagnostics: copy, dismiss } })
  }
  return {
    render: () => (
      <CrashBridge setup={setup}>
        <CrashDialogExample initialReport={report} loading={loading} />
      </CrashBridge>
    ),
    async play({ canvasElement, userEvent }) {
      const body = within(canvasElement.ownerDocument.body)
      const lookup = { name: title }
      const dialogScope = () => within(body.getByRole('dialog', lookup))
      await waitFor(() => expect(dialogScope().getByText(visibleCopy)).toBeVisible())
      const scope = dialogScope()
      const copyButton = scope.getByRole('button', { name: 'Copy Details' })
      if (loading) {
        await expect(copyButton).toBeDisabled()
      }
      if (exerciseCopy && report) {
        const notes = 'Switched to the review tab.'
        await userEvent.type(scope.getByRole('textbox'), notes)
        await waitFor(() =>
          expect(dialogScope().getByText(notes, { selector: 'pre', exact: false })).toBeVisible()
        )
        await userEvent.click(copyButton)
        await expect(copy).toHaveBeenCalledWith({ reportId: report.id, notes })
        await userEvent.keyboard('{Escape}')
        await waitFor(() =>
          expect(body.queryByRole('dialog', { name: title })).not.toBeInTheDocument()
        )
        await expect(dismiss).toHaveBeenCalledWith({ reportId: report.id })
      }
    }
  }
}

export const UnexpectedExitReport = crashStory(
  rendererCrash,
  'Quirky closed unexpectedly',
  'renderer crashed (exit 1)',
  false,
  true
)
export const RecoverableUiReport = crashStory(
  recoveredCrash,
  'Quirky hit a recoverable UI error',
  'React render error in rich-markdown-editor'
)
export const ReportLoading = crashStory(
  null,
  'Report a crash',
  'Checking for crash reports...',
  true
)
export const NoCapturedReport = crashStory(
  null,
  'Report a crash',
  'No automatic crash report was captured. You can still send details and include recent diagnostic logs when available.'
)
