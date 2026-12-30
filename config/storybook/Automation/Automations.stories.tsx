import type { Meta, StoryObj } from '@storybook/react-vite'
import { useRef, useState } from 'react'
import { expect, waitFor, within } from 'storybook/test'
import { AutomationsListPanel } from '@/components/automations/AutomationsListPanel'
import { AutomationsDetailPane } from '@/components/automations/AutomationsDetailPane'
import { AutomationDeleteDialog } from '@/components/automations/AutomationDeleteDialogs'
import { AutomationRunsDashboard } from '@/components/automations/AutomationRunsDashboard'
import { AutomationsPageTopBar } from '@/components/automations/AutomationsPageTopBar'
import { buildAutomationRunsDashboardEntries } from '@/components/automations/automation-runs-dashboard-model'
import {
  makeAutomationListRow,
  makeRun,
  makeScopedExternalManager
} from '@/components/automations/automations-page-fixtures'
import { buildExternalAutomationListEntries } from '@/components/automations/external-automation-list-entries'
import type { Automation, AutomationRun } from '../../../src/shared/automations-types'
import {
  buildAutomationListViewItems,
  EMPTY_AUTOMATION_LIST_FILTER,
  filterAutomationListRows,
  filterExternalAutomationListEntries,
  nextAutomationListSort,
  sortAutomationListViewItems,
  type AutomationListSort
} from '@/components/automations/automation-list-view'
import type { AutomationPaneTab } from '@/components/automations/automation-page-state'
import type { AutomationListRow } from '@/components/automations/automation-list-row-identity'
import type { AutomationTemplate } from '@/components/automations/automation-templates'
import { storyEnvironment } from '../environment'
import {
  automationHostCatalog,
  automationProjects,
  automationRows,
  automationRuns,
  noop,
  NOW,
  saveAutomationDraft,
  storyAutomation
} from './automation-data'
import { AutomationEditorScenario } from './Editor.stories'
import { RunDetails } from './Runs.stories'

type Scenario =
  | 'list'
  | 'empty'
  | 'loading'
  | 'unavailable'
  | 'restricted'
  | 'detail'
  | 'external'
  | 'run-restricted'
  | 'history-empty'
  | 'history-unavailable'
  | 'prompt-preview'

function AutomationScenario({ scenario, name }: { scenario: Scenario; name?: string }) {
  const [rows, setRows] = useState(() => (scenario === 'empty' ? [] : automationRows()))
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState(EMPTY_AUTOMATION_LIST_FILTER)
  const [sort, setSort] = useState<AutomationListSort | null>(null)
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [externalKey, setExternalKey] = useState<string | null>(null)
  const [externalEntries] = useState(() =>
    scenario === 'external'
      ? buildExternalAutomationListEntries([makeScopedExternalManager({ canManage: false })])
      : []
  )
  const [activeDetail, setActiveDetail] = useState(
    scenario.startsWith('history-') ||
      scenario === 'detail' ||
      scenario === 'prompt-preview' ||
      scenario === 'run-restricted'
  )
  const [tab, setTab] = useState<AutomationPaneTab>(
    scenario.startsWith('history-') ? 'runs' : 'overview'
  )
  const [retried, setRetried] = useState(false)
  const [editor, setEditor] = useState<{
    template?: AutomationTemplate
    record?: Automation
  } | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<Automation | null>(null)
  const [dontAskDeleteAgain, setDontAskDeleteAgain] = useState(false)
  const confirmButtonRef = useRef<HTMLButtonElement>(null)
  const [{ repoMap, worktreeMap }] = useState(automationProjects)
  const [runs, setRuns] = useState(() => (scenario === 'empty' ? [] : automationRuns()))
  const [run, setRun] = useState<AutomationRun | null>(null)
  const [showDashboard, setShowDashboard] = useState(false)
  const nextId = useRef(1)
  const loading = scenario === 'loading'
  const failed = scenario === 'unavailable' && !retried
  const source = loading || failed ? [] : rows
  const normalizedQuery = query.trim().toLowerCase()
  const visible = filterAutomationListRows(source, filter).flatMap((row) => {
    const record = name && row === rows[0] ? { ...row.automation, name } : row.automation
    if (!record.name.toLowerCase().includes(normalizedQuery)) {
      return []
    }
    return [record === row.automation ? row : { ...row, automation: record }]
  })
  const visibleExternal = filterExternalAutomationListEntries(externalEntries, filter).filter(
    (entry) => entry.job.name.toLowerCase().includes(normalizedQuery)
  )
  const selectedExternal = externalEntries.find((entry) => entry.key === externalKey) ?? null
  const selected = rows.find((row) => row.key === selectedKey) ?? rows[0]
  const automation = selected?.automation ?? null
  const selectedRuns = runs.filter((item) => item.automationId === automation?.id)
  const deleteAutomation = (target: Automation): void => {
    setRows((current) => current.filter((row) => row.automation.id !== target.id))
    setRuns((current) => current.filter((item) => item.automationId !== target.id))
    setActiveDetail(false)
    setSelectedKey(null)
    setDeleteTarget(null)
  }
  const requestDelete = (target: Automation): void => {
    if (dontAskDeleteAgain) {
      deleteAutomation(target)
    } else {
      setDeleteTarget(target)
    }
  }
  const runNow = (target: Automation): void => {
    const id = `manual-${nextId.current++}`
    setSelectedKey(rows.find((row) => row.automation.id === target.id)?.key ?? null)
    setRuns((current) => [
      makeRun({
        id,
        automationId: target.id,
        title: `${target.name} · manual`,
        status: 'pending',
        trigger: 'manual',
        scheduledFor: NOW,
        createdAt: NOW,
        startedAt: null,
        dispatchedAt: null
      }),
      ...current
    ])
    setTab('runs')
    setActiveDetail(true)
  }
  const toggleRow = (target: AutomationListRow): void => {
    setRows((current) =>
      current.map((row) =>
        row.key === target.key
          ? { ...row, automation: { ...row.automation, enabled: !row.automation.enabled } }
          : row
      )
    )
  }

  return (
    <div className="flex h-[42rem] min-h-0 flex-col bg-background text-foreground">
      {showDashboard ? (
        <AutomationsPageTopBar
          pageView={run ? 'run' : 'runs'}
          isDetailOpen={false}
          runPageOrigin="runs"
          showAutomationsList={() => {
            setRun(null)
            setShowDashboard(false)
            setActiveDetail(false)
          }}
          showRunsDashboard={() => setRun(null)}
          showAutomationDetails={noop}
        />
      ) : null}
      {run ? (
        <RunDetails
          automation={rows.find((row) => row.automation.id === run.automationId)?.automation}
          run={run}
          runs={runs.filter((item) => item.automationId === run.automationId)}
          onBack={() => setRun(null)}
          onSelect={setRun}
          onRerun={() => {
            const record = rows.find((row) => row.automation.id === run.automationId)?.automation
            if (record) {
              runNow(record)
              setRun(null)
              setShowDashboard(false)
            }
          }}
        />
      ) : showDashboard ? (
        <AutomationRunsDashboard
          rows={rows}
          entries={buildAutomationRunsDashboardEntries(
            rows,
            new Map(
              rows.map((row) => [
                row.key,
                runs.filter((item) => item.automationId === row.automation.id)
              ])
            )
          )}
          failures={[]}
          loading={false}
          hasMore={false}
          onLoadMore={noop}
          now={NOW}
          onRefresh={noop}
          onOpenRun={(entry) => setRun(runs.find((item) => item.id === entry.run.id) ?? null)}
        />
      ) : activeDetail ? (
        <AutomationsDetailPane
          selected={
            scenario === 'prompt-preview' && automation
              ? {
                  ...automation,
                  prompt: `${'Review dependencies and report actionable risks.\n'.repeat(12)}End of the audit instructions.`
                }
              : automation
          }
          selectedExternal={selectedExternal}
          selectedRuns={
            scenario === 'history-empty' || (scenario === 'history-unavailable' && !retried)
              ? []
              : selectedRuns
          }
          selectedRunsNotice={
            scenario === 'history-unavailable' && !retried
              ? {
                  message: 'The run history request timed out.',
                  recovery: 'retry',
                  severity: 'failure'
                }
              : null
          }
          activePaneTab={tab}
          relativeNow={NOW}
          externalActionKey={null}
          selectedRepoDisplayName="quirky"
          selectedRepoDefaultBaseRef="main"
          selectedWorkspaceName="New workspace per run"
          selectedHostEntry={null}
          hostLabelById={new Map()}
          selectedRunNowAvailability={
            scenario === 'run-restricted'
              ? {
                  canRunNow: false,
                  reason: 'ssh-auth-needed',
                  message: 'Reconnect to the host before running.'
                }
              : null
          }
          worktreeMap={worktreeMap}
          onActivePaneTabChange={setTab}
          requestExternalAction={noop}
          runNow={runNow}
          openEditDialog={(record) => setEditor({ record })}
          toggleAutomation={() => selected && toggleRow(selected)}
          requestDeleteAutomation={requestDelete}
          openAutomationRunPage={setRun}
          onBackToList={() => setActiveDetail(false)}
          recoverSelectedRuns={() => setRetried(true)}
        />
      ) : (
        <AutomationsListPanel
          rail={{
            count: loading || failed ? null : source.length + externalEntries.length,
            projectCount: source.length && !externalEntries.length ? 1 : null,
            loading,
            loadError: failed ? 'Could not load automations.' : null
          }}
          hasListItems={source.length + externalEntries.length > 0}
          hasFilteredListItems={visible.length + visibleExternal.length > 0}
          listSearchQuery={query}
          isListSearchQueryTooLarge={false}
          onListSearchQueryChange={setQuery}
          listFilter={filter}
          onListFilterChange={setFilter}
          searchCounts={{
            hostRowCount: source.length + externalEntries.length,
            visibleRowCount: visible.length + visibleExternal.length,
            searchActive: Boolean(query.trim())
          }}
          hostCatalog={automationHostCatalog(source)}
          externalManagersUncheckedNotice={null}
          onSelectHost={noop}
          onRecoverHost={noop}
          sortedListItems={sortAutomationListViewItems(
            buildAutomationListViewItems({ rows: visible, externalEntries: visibleExternal }),
            sort,
            'en'
          )}
          listSort={sort}
          onListSortChange={(field) => setSort((current) => nextAutomationListSort(current, field))}
          selectedRowKey={selectedKey}
          selectedExternalKey={externalKey}
          selectedExternal={selectedExternal}
          relativeNow={NOW}
          repoMap={repoMap}
          worktreeMap={worktreeMap}
          projectHostSetups={[]}
          sshConnectionStates={new Map()}
          runtimeStatusByEnvironmentId={new Map()}
          hostTargetFor={() => ({ kind: 'local' })}
          isActionEnabled={() => scenario !== 'restricted'}
          externalActionKey={null}
          selectAutomationRow={setSelectedKey}
          selectExternalKey={setExternalKey}
          setActivePaneTab={setTab}
          runNow={(row) => {
            setExternalKey(null)
            runNow(row.automation)
          }}
          openEditDialog={(row) => setEditor({ record: row.automation })}
          toggleAutomation={toggleRow}
          requestDeleteAutomation={(row) => requestDelete(row.automation)}
          requestExternalAction={noop}
          openCreateDialog={(template) => setEditor({ template })}
          canCreateAutomation={scenario !== 'restricted'}
          onOpenDetail={() => setActiveDetail(true)}
          onRefresh={() => setRetried(true)}
          isRefreshing={loading}
          onOpenRuns={() => setShowDashboard(true)}
        />
      )}
      {editor ? (
        <AutomationEditorScenario
          mode={editor.record ? 'edit' : 'create'}
          template={editor.template}
          record={editor.record}
          onDismiss={() => setEditor(null)}
          onSave={(draft) => {
            if (editor.record) {
              const record = saveAutomationDraft(draft, editor.record)
              setRows((current) =>
                current.map((row) =>
                  row.automation.id === record.id ? { ...row, automation: record } : row
                )
              )
            } else {
              const record = saveAutomationDraft(draft, {
                ...storyAutomation(),
                id: `automation-${nextId.current++}`,
                createdAt: NOW
              })
              setRows((current) => [...current, makeAutomationListRow({ automation: record })])
            }
          }}
        />
      ) : null}
      <AutomationDeleteDialog
        deleteTarget={deleteTarget}
        dontAskDeleteAgain={dontAskDeleteAgain}
        confirmButtonRef={confirmButtonRef}
        onOpenChange={(open) => {
          if (!open) {
            setDeleteTarget(null)
          }
        }}
        onDontAskAgainToggle={() => setDontAskDeleteAgain((current) => !current)}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => {
          if (deleteTarget) {
            deleteAutomation(deleteTarget)
          }
        }}
      />
    </div>
  )
}

const meta = {
  title: 'Automation/Automations',
  component: AutomationScenario,
  args: { scenario: 'list' },
  parameters: { layout: 'fullscreen' },
  render(args, { globals }) {
    const environment = storyEnvironment(globals)
    const scenario =
      args.scenario === 'list' && environment.data === 'empty'
        ? 'empty'
        : args.scenario === 'list' && environment.data === 'error'
          ? 'unavailable'
          : args.scenario
    const name =
      environment.content === 'unicode'
        ? '夜間リポジトリ監査'
        : environment.content === 'longNames'
          ? 'Nightly dependency and release readiness audit for the desktop workspace'
          : undefined
    return <AutomationScenario key={scenario} scenario={scenario} name={name} />
  }
} satisfies Meta<typeof AutomationScenario>

export default meta
type Story = StoryObj<typeof meta>

export const List: Story = {
  async play({ canvas, userEvent }) {
    const search = canvas.getByRole('textbox', { name: 'Search automations' })
    await expect(canvas.getByText('Nightly repo audit')).toBeVisible()
    await userEvent.type(search, 'missing')
    await expect(canvas.getByText('No automations match your search')).toBeVisible()
    await userEvent.keyboard('{Escape}')
    await expect(search).toHaveValue('')
    await userEvent.type(search, 'release')
    await userEvent.keyboard('{ArrowDown}{Enter}')
    await expect(canvas.getByRole('heading', { name: 'Prepare release notes' })).toBeVisible()
  }
}

export const Templates: Story = {
  args: { scenario: 'empty' },
  async play({ canvas, canvasElement, userEvent }) {
    await expect(canvas.getByText('No automations across loaded hosts')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: /Release readiness/ }))
    const body = within(canvasElement.ownerDocument.body)
    const dialog = await body.findByRole('dialog', { name: 'Create automation' })
    await expect(within(dialog).getByRole('textbox', { name: 'Automation name' })).toHaveValue(
      'Release readiness review'
    )
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create' }))
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    await expect(canvas.getByText('Release readiness review')).toBeVisible()
  }
}

export const Loading: Story = {
  args: { scenario: 'loading' },
  async play({ canvas }) {
    await expect(canvas.getByLabelText('Loading automations')).toHaveAttribute('aria-busy', 'true')
  }
}

export const LoadUnavailable: Story = {
  args: { scenario: 'unavailable' },
  async play({ canvas, userEvent }) {
    await expect(canvas.getByText('Could not load automations.')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Retry' }))
    await expect(await canvas.findByText('Nightly repo audit')).toBeVisible()
  }
}

export const CreationUnavailable: Story = {
  args: { scenario: 'restricted' },
  async play({ canvas }) {
    await expect(canvas.getByRole('button', { name: 'New Automation' })).toBeDisabled()
  }
}

export const Detail: Story = {
  args: { scenario: 'detail' },
  async play({ canvas, userEvent }) {
    await expect(canvas.getByRole('heading', { name: 'Nightly repo audit' })).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Pause automation' }))
    await expect(canvas.getByRole('button', { name: 'Resume automation' })).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Resume automation' }))
    await expect(canvas.getByText('Enabled', { exact: true })).toBeVisible()
  }
}

export const ExternalReadOnly: Story = {
  args: { scenario: 'external' },
  async play({ canvas, userEvent }) {
    await userEvent.click(canvas.getByText('OpenClaw job'))
    await expect(canvas.getByText('Sweep')).toBeVisible()
    await expect(canvas.getByRole('switch', { name: 'OpenClaw job' })).toBeDisabled()
  }
}

export const RunUnavailable: Story = {
  args: { scenario: 'run-restricted' },
  async play({ canvas }) {
    await expect(canvas.getByRole('button', { name: 'Run Now' })).toBeDisabled()
    await expect(canvas.getByText('Reconnect to the host before running.')).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Edit automation' })).toBeEnabled()
  }
}

export const DeleteConfirmation: Story = {
  args: { scenario: 'detail' },
  async play({ canvas, canvasElement, userEvent }) {
    const body = within(canvasElement.ownerDocument.body)
    await userEvent.click(canvas.getByRole('button', { name: 'Delete automation' }))
    const dialog = await body.findByRole('dialog', { name: 'Delete Automation' })
    await expect(dialog).toHaveAccessibleDescription(/its run history/)
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await expect(canvas.queryByText('Nightly repo audit')).not.toBeInTheDocument()
    await expect(canvas.getByText('Prepare release notes')).toBeVisible()
  }
}

export const PromptPreview: Story = {
  args: { scenario: 'prompt-preview' },
  async play({ canvas, userEvent }) {
    await userEvent.click(await canvas.findByRole('button', { name: 'Show more' }))
    await expect(canvas.getByRole('button', { name: 'Show less' })).toHaveAttribute(
      'aria-expanded',
      'true'
    )
    await userEvent.click(canvas.getByRole('button', { name: 'Show less' }))
    await expect(canvas.getByRole('button', { name: 'Show more' })).toHaveAttribute(
      'aria-expanded',
      'false'
    )
  }
}

export const EmptyHistory: Story = {
  args: { scenario: 'history-empty' },
  async play({ canvas }) {
    await expect(canvas.getByText('No runs yet.')).toBeVisible()
  }
}

export const HistoryUnavailable: Story = {
  args: { scenario: 'history-unavailable' },
  async play({ canvas, userEvent }) {
    await expect(canvas.getByText('The run history request timed out.')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Retry' }))
    await expect(canvas.queryByText('The run history request timed out.')).not.toBeInTheDocument()
  }
}
