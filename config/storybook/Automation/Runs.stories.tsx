import type { Meta, StoryObj } from '@storybook/react-vite'
import { useLayoutEffect, useState } from 'react'
import { expect, waitFor } from 'storybook/test'
import { AutomationRunsDashboard } from '@/components/automations/AutomationRunsDashboard'
import { AutomationRunDetailsPage } from '@/components/automations/AutomationRunDetailsPage'
import { buildAutomationRunsDashboardEntries } from '@/components/automations/automation-runs-dashboard-model'
import {
  canRerunAutomationRun,
  getAutomationRunViewState
} from '@/components/automations/automation-run-view-state'
import { makeRun } from '@/components/automations/automations-page-fixtures'
import type {
  Automation,
  AutomationRun,
  AutomationRunOutputSnapshot
} from '../../../src/shared/automations-types'
import { storyEnvironment } from '../environment'
import { automationRows, automationRuns, HOUR, noop, NOW } from './automation-data'

type Scenario =
  | 'dashboard'
  | 'empty'
  | 'loading'
  | 'partial'
  | 'detail'
  | 'failed'
  | 'precheck'
  | 'preview'
  | 'rerunning'
  | 'no-output'
  | 'queued'
const COMPLETE_OUTPUT = 'Dependency audit finished. No new risks found.'
const PREVIEW_OUTPUT = 'Dependency audit started. Checking dependencies…'

function RunPreviewFixture({ run, onBack }: { run: AutomationRun; onBack: () => void }) {
  const [ready, setReady] = useState(false)
  useLayoutEffect(() => {
    const api = window.api
    const target = api ?? window
    const key = api ? 'runtime' : 'api'
    const previous = Object.getOwnPropertyDescriptor(target, key)
    let attempts = 0
    const call: typeof window.api.runtime.call = async ({ method, params }) => {
      const request =
        typeof params === 'object' && params !== null && 'runId' in params ? params.runId : null
      const shouldFail = attempts === 0
      await Promise.resolve()
      if (method !== 'automation.runs' || request !== run.id || shouldFail) {
        attempts += 1
        return {
          id: 'storybook-run-preview',
          ok: false,
          error: { code: 'unavailable', message: 'The saved output request timed out.' }
        }
      }
      return {
        id: 'storybook-run-preview',
        ok: true,
        result: { run },
        _meta: { runtimeId: 'storybook' }
      }
    }
    Object.defineProperty(target, key, {
      configurable: true,
      value: api ? { ...api.runtime, call } : { runtime: { call } }
    })
    setReady(true)
    return () => {
      if (previous) {
        Object.defineProperty(target, key, previous)
      } else {
        Reflect.deleteProperty(target, key)
      }
    }
  }, [run])
  if (!ready) {
    return null
  }
  const outputSnapshot: AutomationRunOutputSnapshot = {
    format: 'plain_text',
    content: PREVIEW_OUTPUT,
    capturedAt: NOW - HOUR,
    truncated: true
  }
  const preview = { ...run, outputSnapshot }
  return <RunDetails run={preview} runs={[preview]} onBack={onBack} fenced />
}

export function RunDetails({
  automation,
  run,
  runs,
  onBack,
  onSelect = noop,
  fenced = false,
  rerunning = false,
  onRerun = noop
}: {
  automation?: Automation
  run: AutomationRun
  runs: AutomationRun[]
  onBack: () => void
  onSelect?: (run: AutomationRun) => void
  fenced?: boolean
  rerunning?: boolean
  onRerun?: () => void
}) {
  const [row] = useState(() => automationRows()[0])
  return (
    <AutomationRunDetailsPage
      automation={automation ?? row.automation}
      run={run}
      runs={runs}
      history={{
        automationId: run.automationId,
        rowKey: row.key,
        ownerKey: null,
        navigation: { automationId: run.automationId, runId: run.id },
        reloadToken: 0,
        capturedOwner: fenced
          ? {
              owner: { authority: { kind: 'desktop' }, selector: { kind: 'self' } },
              selector: null
            }
          : null,
        authority: fenced ? { kind: 'desktop' } : null,
        runs,
        notice: null
      }}
      relativeNow={NOW}
      workspaceDisplay={null}
      viewState={getAutomationRunViewState({
        run,
        workspaceExists: false,
        terminalTargetExists: false
      })}
      canRerun={canRerunAutomationRun({ automation: automation ?? row.automation, run })}
      isRerunPending={rerunning}
      onRerun={onRerun}
      onOpenWorkspace={noop}
      onSelectRun={onSelect}
      onBack={onBack}
    />
  )
}

function RunsScenario({ scenario }: { scenario: Scenario }) {
  const [rows] = useState(automationRows)
  const [runs] = useState(automationRuns)
  const [run, setRun] = useState<AutomationRun | null>(() => {
    if (scenario === 'failed' || scenario === 'rerunning') {
      return runs[1]
    }
    if (scenario === 'detail' || scenario === 'preview') {
      return runs[0]
    }
    if (scenario === 'queued') {
      return makeRun({
        id: 'run-audit-queued',
        title: 'Queued dependency audit',
        status: 'pending',
        trigger: 'manual',
        scheduledFor: NOW,
        createdAt: NOW,
        startedAt: null,
        dispatchedAt: null
      })
    }
    if (scenario === 'no-output') {
      return { ...runs[0], id: 'run-no-output', outputSnapshot: null }
    }
    if (scenario === 'precheck') {
      return makeRun({
        id: 'run-precheck-skipped',
        title: 'Skipped dependency audit',
        status: 'skipped_precheck',
        scheduledFor: NOW - HOUR,
        startedAt: null,
        dispatchedAt: null,
        createdAt: NOW - HOUR,
        precheckResult: {
          command: 'test -f package.json',
          exitCode: 1,
          timedOut: false,
          durationMs: 20,
          stdout: '',
          stderr: 'package.json is not present in this workspace.',
          stdoutTruncated: false,
          stderrTruncated: false,
          error: null,
          startedAt: NOW - HOUR,
          completedAt: NOW - HOUR + 20
        }
      })
    }
    return null
  })
  const [refreshed, setRefreshed] = useState(false)
  const [rerunning, setRerunning] = useState(scenario === 'rerunning')
  const entries =
    scenario === 'empty' || scenario === 'loading'
      ? []
      : buildAutomationRunsDashboardEntries(rows, new Map([[rows[0].key, runs]]))
  return (
    <div className="flex min-h-[42rem] flex-col bg-background p-4 text-foreground">
      {run && scenario === 'preview' ? (
        <RunPreviewFixture run={run} onBack={() => setRun(null)} />
      ) : run ? (
        <RunDetails
          run={run}
          runs={runs}
          onBack={() => setRun(null)}
          onSelect={setRun}
          rerunning={rerunning}
          onRerun={() => setRerunning(true)}
        />
      ) : (
        <AutomationRunsDashboard
          rows={rows}
          entries={entries}
          failures={
            scenario === 'partial' && !refreshed
              ? [
                  {
                    row: rows[1],
                    scope: 'local',
                    notice: {
                      message: 'Run history request timed out.',
                      recovery: 'retry',
                      severity: 'failure'
                    }
                  }
                ]
              : []
          }
          loading={scenario === 'loading'}
          hasMore={false}
          onLoadMore={noop}
          now={NOW}
          onRefresh={() => setRefreshed(true)}
          onOpenRun={(entry) => setRun(runs.find((item) => item.id === entry.run.id) ?? null)}
        />
      )}
    </div>
  )
}

const meta = {
  title: 'Automation/Runs',
  component: RunsScenario,
  excludeStories: ['RunDetails'],
  args: { scenario: 'dashboard' },
  parameters: { layout: 'fullscreen' },
  render(args, { globals }) {
    const { data } = storyEnvironment(globals)
    const scenario =
      args.scenario === 'dashboard' && data === 'empty'
        ? 'empty'
        : args.scenario === 'dashboard' && data === 'error'
          ? 'partial'
          : args.scenario
    return <RunsScenario key={scenario} scenario={scenario} />
  }
} satisfies Meta<typeof RunsScenario>

export default meta
type Story = StoryObj<typeof meta>

export const Dashboard: Story = {
  async play({ canvas, userEvent }) {
    await expect(canvas.getByText('Successful · 24h')).toBeVisible()
    const search = canvas.getByRole('textbox', { name: 'Search runs…' })
    await userEvent.type(search, 'Previous')
    await expect(await canvas.findByText('Previous dependency audit')).toBeVisible()
    await waitFor(() =>
      expect(canvas.queryByText('Dependency audit', { exact: true })).not.toBeInTheDocument()
    )
    await userEvent.clear(search)
    await userEvent.click(await canvas.findByText('Dependency audit', { exact: true }))
    await expect(canvas.getByText(COMPLETE_OUTPUT)).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Back to runs' }))
    await expect(await canvas.findByText('Successful · 24h')).toBeVisible()
  }
}

export const Empty: Story = {
  args: { scenario: 'empty' },
  async play({ canvas }) {
    await expect(canvas.getByText('No runs yet')).toBeVisible()
  }
}

export const Loading: Story = {
  args: { scenario: 'loading' },
  async play({ canvas }) {
    await expect(canvas.getByText('Loading runs…')).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Refresh runs' })).toBeDisabled()
  }
}

export const PartialHistory: Story = {
  args: { scenario: 'partial' },
  async play({ canvas, userEvent }) {
    await expect(canvas.getByText(/Counts include available history only/)).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Refresh runs' }))
    await expect(
      canvas.queryByText(/Counts include available history only/)
    ).not.toBeInTheDocument()
    await expect(await canvas.findByText('Dependency audit', { exact: true })).toBeVisible()
  }
}

export const RunDetail: Story = {
  args: { scenario: 'detail' },
  async play({ canvas, userEvent }) {
    await expect(canvas.getByText(COMPLETE_OUTPUT)).toBeVisible()
    await userEvent.keyboard('j')
    await expect(canvas.getByText('The agent executable could not be found.')).toBeVisible()
    await userEvent.keyboard('k')
    await expect(canvas.getByText(COMPLETE_OUTPUT)).toBeVisible()
  }
}

export const DispatchFailed: Story = {
  args: { scenario: 'failed' },
  async play({ canvas, userEvent }) {
    await expect(canvas.getByText('The agent executable could not be found.')).toBeVisible()
    const rerun = canvas.getByRole('button', { name: 'Rerun' })
    await userEvent.click(rerun)
    await expect(rerun).toBeDisabled()
  }
}

export const Rerunning: Story = {
  args: { scenario: 'rerunning' },
  async play({ canvas }) {
    await expect(canvas.getByRole('button', { name: 'Rerun' })).toBeDisabled()
  }
}

export const PrecheckSkipped: Story = {
  args: { scenario: 'precheck' },
  async play({ canvas }) {
    await expect(canvas.getByText('Precheck skipped')).toBeVisible()
    await expect(canvas.getByText('package.json is not present in this workspace.')).toBeVisible()
  }
}

export const OutputPreview: Story = {
  args: { scenario: 'preview' },
  async play({ canvas, userEvent }) {
    await expect(await canvas.findByRole('alert')).toHaveTextContent(
      "Couldn't load the full output."
    )
    await expect(canvas.getByText('Latest saved output')).toBeVisible()
    await expect(canvas.getByText(PREVIEW_OUTPUT)).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Retry' }))
    await expect(await canvas.findByText(COMPLETE_OUTPUT)).toBeVisible()
    await expect(canvas.queryByText('Latest saved output')).not.toBeInTheDocument()
  }
}

export const Queued: Story = {
  args: { scenario: 'queued' },
  async play({ canvas }) {
    await expect(canvas.getByText('Queued', { exact: true })).toBeVisible()
    await expect(canvas.queryByRole('button', { name: 'Rerun' })).not.toBeInTheDocument()
  }
}

export const NoOutput: Story = {
  args: { scenario: 'no-output' },
  async play({ canvas }) {
    await expect(canvas.getByText('No output content available.')).toBeVisible()
  }
}
