// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { LoopCreateInputSchema } from '../../../shared/fork-loops/loop-types'
import { LoopSetupDialog } from './LoopSetupDialog'
import type { LoopSetupPrefill } from './loops-slice'

type MockState = {
  settings: { defaultTuiAgent: string; disabledTuiAgents: string[] }
  loopsById: Record<string, unknown>
  repos: { id: string; kind?: 'git' | 'folder' }[]
  applyLoopSnapshot: ReturnType<typeof vi.fn>
}

const mocks = vi.hoisted(() => {
  const state: MockState = {
    settings: { defaultTuiAgent: 'claude', disabledTuiAgents: [] },
    loopsById: {},
    repos: [{ id: 'wt-1', kind: 'git' }],
    applyLoopSnapshot: vi.fn()
  }
  const detectedIds: string[] = ['claude', 'gemini']
  const hostId: string = 'local'
  const capabilities: { known: string[] | null } = { known: null }
  return { state, detectedIds, hostId, capabilities, create: vi.fn(), rpc: vi.fn() }
})

vi.mock('@/store', () => ({
  useAppStore: Object.assign(
    (selector: (state: typeof mocks.state) => unknown) => selector(mocks.state),
    { getState: () => mocks.state }
  )
}))
vi.mock('@/hooks/useDetectedAgents', () => ({
  useDetectedAgents: () => ({ detectedIds: mocks.detectedIds })
}))
vi.mock('@/lib/resolved-worktree-execution-host', () => ({
  getResolvedExecutionHostIdForWorktree: () => mocks.hostId
}))
vi.mock('@/runtime/runtime-rpc-client', () => ({
  callRuntimeRpc: async (target: unknown, method: string, params: unknown) =>
    method === 'loops:list' ? [] : mocks.rpc(target, method, params)
}))
vi.mock('@/runtime/local-runtime-capabilities', () => ({
  readLocalRuntimeCapabilitiesOrUnknown: () => mocks.capabilities.known,
  subscribeLocalRuntimeCapabilityObservation: () => () => undefined
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

// Radix Select mounts its content in a portal only once opened; the native swap keeps every
// option in the document so tests drive it with a plain change event.
vi.mock('@/components/ui/select', () => ({
  Select: ({
    value,
    disabled,
    onValueChange,
    children
  }: {
    value: string
    disabled?: boolean
    onValueChange: (value: string) => void
    children: React.ReactNode
  }) => (
    <select
      value={value}
      disabled={disabled}
      onChange={(event) => onValueChange(event.currentTarget.value)}
    >
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: React.ReactNode }) => (
    <option value={value}>{children}</option>
  )
}))

// Monaco does not run under happy-dom; a labelled textarea stands in for the prompt editor.
vi.mock('@/components/automations/AutomationEditorPromptEditor', () => ({
  getAutomationPromptEditorRoot: () => null,
  AutomationEditorPromptEditor: ({
    value,
    ariaLabel,
    onChange
  }: {
    value: string
    ariaLabel: string
    onChange: (value: string) => void
  }) => (
    <textarea
      aria-label={ariaLabel}
      value={value}
      onChange={(event) => onChange(event.currentTarget.value)}
    />
  )
}))

vi.mock('@/components/agent/AgentLaunchPicker', () => ({
  default: ({
    value,
    ariaLabel = 'Agent',
    onValueChange
  }: {
    value: { agent: string | null }
    ariaLabel?: string
    onValueChange: (pick: { agent: string }) => void
  }) => (
    <select
      aria-label={ariaLabel}
      value={value.agent ?? ''}
      onChange={(event) => onValueChange({ agent: event.currentTarget.value })}
    >
      {mocks.detectedIds.map((agent) => (
        <option key={agent} value={agent}>
          {agent}
        </option>
      ))}
    </select>
  )
}))

function renderDialog(prefill?: LoopSetupPrefill): { onOpenChange: ReturnType<typeof vi.fn> } {
  const onOpenChange = vi.fn()
  render(
    <TooltipProvider>
      <LoopSetupDialog open worktreeId="wt-1" prefill={prefill} onOpenChange={onOpenChange} />
    </TooltipProvider>
  )
  return { onOpenChange }
}

function selectWithOption(value: string): HTMLElement {
  const select = screen
    .getAllByRole('combobox')
    .find((element) => element.querySelector(`option[value="${value}"]`))
  if (!select) {
    throw new Error(`no select offers ${value}`)
  }
  return select
}

function sessionPolicy(): string | undefined {
  const checked = ['Fresh', 'Continue'].find(
    (name) => screen.getByRole('radio', { name }).getAttribute('aria-checked') === 'true'
  )
  return checked?.toLowerCase()
}

async function submittedInput(): Promise<ReturnType<typeof LoopCreateInputSchema.parse>> {
  fireEvent.click(screen.getByRole('button', { name: 'Start loop' }))
  await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1))
  return mocks.create.mock.calls[0][0]
}

function enterCheckCommand(): void {
  openAdvanced()
  fireEvent.change(screen.getByLabelText('Done check command'), { target: { value: 'pnpm test' } })
}

function chooseQueuePreset(): void {
  fireEvent.click(screen.getByRole('radio', { name: 'Queue' }))
}

function addQueueItem(body: string): void {
  fireEvent.change(screen.getByLabelText('New queue item'), { target: { value: body } })
  fireEvent.click(screen.getByRole('button', { name: 'Add to queue' }))
}

function queueBodies(): string[] {
  return screen
    .queryAllByLabelText(/^Queue item \d+$/)
    .map((element) => (element instanceof HTMLTextAreaElement ? element.value : ''))
}

function openAdvanced(): void {
  fireEvent.click(screen.getByRole('button', { name: 'Advanced' }))
}

beforeEach(() => {
  mocks.state.loopsById = {}
  mocks.state.repos = [{ id: 'wt-1', kind: 'git' }]
  mocks.state.applyLoopSnapshot.mockReset()
  mocks.detectedIds = ['claude', 'gemini']
  mocks.hostId = 'local'
  mocks.capabilities.known = null
  mocks.create.mockReset()
  mocks.create.mockImplementation(async () => ({ id: 'loop-1' }))
  Object.defineProperty(window, 'api', {
    value: { loops: { create: mocks.create } },
    configurable: true
  })
})

afterEach(cleanup)

describe('LoopSetupDialog', () => {
  it('pre-fills the iteration cap at 10 and lets it be cleared', () => {
    renderDialog()
    const cap = screen.getByLabelText('Maximum iterations')
    expect(cap).toHaveValue('10')
    fireEvent.change(cap, { target: { value: '' } })
    expect(cap).toHaveValue('')
  })

  it('shows cost fields only for Claude or Codex on a local host', () => {
    renderDialog()
    openAdvanced()
    expect(screen.getByLabelText('Maximum cost (USD)')).toBeInTheDocument()

    fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: 'gemini' } })
    expect(screen.queryByLabelText('Maximum cost (USD)')).not.toBeInTheDocument()
  })

  it('leaves out a final check cost whose field went away with the agent', async () => {
    mocks.capabilities.known = ['loops.v1', 'loops.adaptive.v1', 'loops.budget.v1']
    renderDialog()
    fireEvent.change(screen.getByLabelText('Prompt'), { target: { value: 'go' } })
    fireEvent.click(screen.getByRole('radio', { name: 'Adaptive' }))
    fireEvent.change(screen.getByLabelText('Required checks'), { target: { value: 'pnpm test' } })
    openAdvanced()
    fireEvent.change(screen.getByLabelText('Minutes'), { target: { value: '5' } })
    fireEvent.change(screen.getByLabelText('Cost (USD)'), { target: { value: '0' } })
    expect(screen.getByRole('button', { name: 'Start loop' })).toBeDisabled()

    fireEvent.change(screen.getByLabelText('Agent'), { target: { value: 'gemini' } })
    expect(screen.queryByLabelText('Cost (USD)')).not.toBeInTheDocument()
    const input = await submittedInput()
    expect(input.config.budget).toEqual({ finalChecks: { activeMinutes: 5 } })
  })

  describe('competing approaches', () => {
    const start = (): HTMLElement => screen.getByRole('button', { name: 'Start loop' })
    const change = (label: string, value: string): void => {
      fireEvent.change(screen.getByLabelText(label), { target: { value } })
    }
    const openRace = (...capabilities: string[]): void => {
      mocks.capabilities.known = ['loops.v1', 'loops.adaptive.v1', ...capabilities]
      renderDialog()
      change('Prompt', 'go')
      fireEvent.click(screen.getByRole('radio', { name: 'Adaptive' }))
      change('Required checks', 'pnpm test')
      openAdvanced()
    }

    it('creates a race with other agents, and leaves out a cost whose field went away', async () => {
      openRace('loops.races.v1')
      fireEvent.click(screen.getByRole('switch', { name: 'Competing approaches' }))
      change('Agent for worker 2', 'gemini')
      change('Cost per worker (USD)', '2')
      expect(start()).toBeDisabled()
      fireEvent.click(screen.getByLabelText('This work only changes files'))
      expect(screen.getByText(/Holds 2 × \$2\.00/)).toBeInTheDocument()
      change('Agent', 'gemini')
      expect(screen.queryByLabelText('Cost per worker (USD)')).not.toBeInTheDocument()
      const { config } = await submittedInput()
      expect(config.race).toMatchObject({
        approaches: [{ agent: 'claude' }, { agent: 'gemini' }],
        waves: 1,
        workerCostUsd: null,
        onStall: false,
        filesOnly: true
      })
    })

    it('names what is missing instead of starting', () => {
      openRace('loops.races.v1')
      fireEvent.click(screen.getByRole('switch', { name: 'Competing approaches' }))
      fireEvent.click(screen.getByLabelText('This work only changes files'))
      expect(start()).toBeEnabled()
      change('Minutes for the race', '30')
      expect(screen.getByText(/The workers alone may take 30 minutes/)).toBeInTheDocument()
      expect(start()).toBeDisabled()
    })

    it.each([
      ['a host without races', 'git' as const, [], 'Update Quirky on this host'],
      ['a folder workspace', 'folder' as const, ['loops.races.v1'], 'in a folder workspace']
    ])('are not offered on %s, with the reason', async (_name, kind, capabilities, why) => {
      mocks.state.repos = [{ id: 'wt-1', kind }]
      openRace(...capabilities)
      expect(screen.queryByRole('switch', { name: 'Competing approaches' })).toBeNull()
      expect(screen.getByText('Competing approaches').parentElement).toHaveTextContent(why)
      expect((await submittedInput()).config.race).toBeUndefined()
    })
  })

  it('hides cost fields for Claude on a remote host', () => {
    mocks.hostId = 'ssh:target-1'
    renderDialog()
    openAdvanced()
    expect(screen.queryByLabelText('Maximum cost (USD)')).not.toBeInTheDocument()
  })

  it('says before Start that an SSH workspace without its own Quirky cannot run loops', () => {
    mocks.hostId = 'ssh:box'
    renderDialog()
    fireEvent.change(screen.getByLabelText('Prompt'), { target: { value: 'go' } })

    expect(screen.getByRole('status')).toHaveTextContent("Quirky isn't running on its SSH host")
    expect(screen.getByRole('button', { name: 'Start loop' })).toBeDisabled()
  })

  describe('on a paired host', () => {
    const ownedBy = (capabilities: string[]): void => {
      mocks.hostId = 'runtime:env-a'
      Object.assign(mocks.state, {
        activeWorktreeId: 'wt-1',
        activeWorkspaceExecutionHostId: 'runtime:env-a',
        runtimeStatusByEnvironmentId: new Map([['env-a', { status: { capabilities } }]])
      })
    }

    afterEach(() => {
      Object.assign(mocks.state, {
        activeWorktreeId: undefined,
        activeWorkspaceExecutionHostId: undefined,
        runtimeEnvironments: undefined
      })
    })

    it('starts the loop there, and says a lost answer is not sent again', async () => {
      ownedBy(['loops.v1'])
      mocks.rpc.mockRejectedValueOnce(new Error('Remote runtime connection closed'))
      const { onOpenChange } = renderDialog()
      fireEvent.change(screen.getByLabelText('Prompt'), { target: { value: 'go' } })
      fireEvent.click(screen.getByRole('button', { name: 'Start loop' }))
      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith('Could not start the loop.', {
          description: "Quirky lost contact before the host answered. It won't send this again."
        })
      )

      mocks.rpc.mockResolvedValueOnce({ id: 'loop-1' })
      const start = screen.getByRole('button', { name: 'Start loop' })
      await waitFor(() => expect(start).toBeEnabled())
      fireEvent.click(start)
      await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
      expect(mocks.rpc).toHaveBeenCalledWith(
        { kind: 'environment', environmentId: 'env-a' },
        'loops:create',
        expect.objectContaining({ worktreeId: 'wt-1' })
      )
      expect(mocks.create).not.toHaveBeenCalled()
    })

    it('does not start a loop with a setting the host is too old for', async () => {
      ownedBy(['loops.v1'])
      renderDialog()
      fireEvent.change(screen.getByLabelText('Prompt'), { target: { value: 'go' } })
      openAdvanced()
      const select = screen
        .getAllByRole('combobox')
        .find((element) => element.querySelector('option[value="evidence-only"]'))
      fireEvent.change(select ?? document.body, { target: { value: 'evidence-only' } })
      expect(screen.getByText(/^Choose exact copies in Quirky on the computer/)).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Start loop' }))
      await waitFor(() =>
        expect(toast.error).toHaveBeenLastCalledWith('Could not start the loop.', {
          description: expect.stringContaining('too old to choose what new iterations inherit')
        })
      )
      expect(mocks.rpc).not.toHaveBeenCalledWith(
        expect.anything(),
        'loops:create',
        expect.objectContaining({ config: expect.objectContaining({ handoff: expect.anything() }) })
      )
    })

    it('offers progress advice only with a goal, and starts the loop with the choice', async () => {
      ownedBy(['loops.v1', 'loops.adaptive.v1', 'loops.referee.v1'])
      const { onOpenChange } = renderDialog()
      openAdvanced()
      expect(screen.queryByText('When the approach stops paying off')).not.toBeInTheDocument()
      fireEvent.click(screen.getByRole('radio', { name: 'Adaptive' }))
      fireEvent.change(screen.getByLabelText('Prompt'), { target: { value: 'fix the tests' } })
      fireEvent.change(screen.getByLabelText('Required checks'), { target: { value: 'pnpm test' } })
      fireEvent.change(selectWithOption('act'), { target: { value: 'act' } })
      mocks.rpc.mockResolvedValueOnce({ id: 'loop-1' })
      fireEvent.click(screen.getByRole('button', { name: 'Start loop' }))
      await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
      expect(mocks.rpc).toHaveBeenLastCalledWith(
        { kind: 'environment', environmentId: 'env-a' },
        'loops:create',
        expect.objectContaining({
          config: expect.objectContaining({
            adaptive: expect.objectContaining({ version: 1 }),
            referee: { version: 1, mode: 'act' }
          })
        })
      )
    })

    it('names the host that must be updated before approaches can compete', () => {
      ownedBy(['loops.v1', 'loops.adaptive.v1'])
      Object.assign(mocks.state, { runtimeEnvironments: [{ id: 'env-a', name: 'Studio' }] })
      renderDialog()
      fireEvent.click(screen.getByRole('radio', { name: 'Adaptive' }))
      openAdvanced()
      expect(screen.getByRole('note', { name: 'Competing approaches' })).toHaveTextContent(
        'Update Quirky on Studio to race approaches.'
      )
    })

    it('says before Start that the host is too old', () => {
      ownedBy([])
      renderDialog()
      fireEvent.change(screen.getByLabelText('Prompt'), { target: { value: 'go' } })

      expect(screen.getByRole('status')).toHaveTextContent('Update Quirky on the host.')
      expect(screen.getByRole('button', { name: 'Start loop' })).toBeDisabled()
    })
  })

  it('sets the session default when the preset changes', () => {
    renderDialog()
    expect(sessionPolicy()).toBe('fresh')
    fireEvent.click(screen.getByRole('radio', { name: 'On an interval' }))
    expect(sessionPolicy()).toBe('continue')
    fireEvent.click(screen.getByRole('radio', { name: 'Until done' }))
    expect(sessionPolicy()).toBe('fresh')
  })

  it('blocks submit when the interval is 0', () => {
    renderDialog()
    fireEvent.click(screen.getByRole('radio', { name: 'On an interval' }))
    fireEvent.change(screen.getByLabelText('Prompt'), { target: { value: 'poll the queue' } })
    fireEvent.change(screen.getByLabelText('Run every (minutes)'), { target: { value: '0' } })
    expect(screen.getByRole('button', { name: 'Start loop' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Start loop' }))
    expect(mocks.create).not.toHaveBeenCalled()
  })

  it('submits a LoopCreateInput for an until-done loop and closes', async () => {
    const { onOpenChange } = renderDialog()
    fireEvent.change(screen.getByLabelText('Prompt'), { target: { value: 'fix the tests' } })
    fireEvent.click(screen.getByRole('button', { name: 'Start loop' }))

    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1))
    const input = mocks.create.mock.calls[0][0]
    expect(LoopCreateInputSchema.safeParse(input).success).toBe(true)
    expect(input).toEqual({
      worktreeId: 'wt-1',
      name: 'fix the tests',
      agent: 'claude',
      preset: 'until-done',
      config: {
        promptSource: { kind: 'repeat', body: 'fix the tests' },
        pacing: { kind: 'on-idle' },
        sessionPolicy: 'fresh',
        done: {},
        caps: { maxIterations: 10 },
        noProgress: true,
        checkpointCommits: false,
        askBeforeNext: false,
        resumeAtLimitReset: false
      }
    })
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    expect(mocks.state.applyLoopSnapshot).toHaveBeenCalledWith({ id: 'loop-1' })
  })

  it('starts nothing from a prefilled draft until Start loop, then names the draft', async () => {
    renderDialog({ operationId: 'draft-1', name: 'Fix tests', prompt: 'Fix them' })
    expect(screen.getByLabelText('Prompt')).toHaveValue('Fix them')
    expect(mocks.create).not.toHaveBeenCalled()

    fireEvent.change(screen.getByLabelText('Prompt'), { target: { value: 'Fix them all' } })
    const input = await submittedInput()

    expect(LoopCreateInputSchema.safeParse(input).success).toBe(true)
    expect(input).toMatchObject({
      operationId: 'draft-1',
      name: 'Fix tests',
      config: { promptSource: { kind: 'repeat', body: 'Fix them all' } }
    })
  })

  it('sends what new iterations inherit only once it is chosen', async () => {
    renderDialog()
    fireEvent.change(screen.getByLabelText('Prompt'), { target: { value: 'fix the tests' } })
    openAdvanced()
    expect(screen.queryByLabelText('Files to point new sessions to')).not.toBeInTheDocument()
    const select = screen
      .getAllByRole('combobox')
      .find((element) => element.querySelector('option[value="evidence-only"]'))
    fireEvent.change(select ?? document.body, { target: { value: 'evidence-only' } })
    fireEvent.change(screen.getByLabelText('Files to point new sessions to'), {
      target: { value: ' docs/plan.md \n' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Start loop' }))

    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1))
    const input = LoopCreateInputSchema.parse(mocks.create.mock.calls[0][0])
    expect(input.config.handoff).toEqual({
      version: 1,
      policy: 'evidence-only',
      artifacts: [{ path: 'docs/plan.md' }]
    })
  })

  it('gives new sessions the exact copies chosen from the workspace of the loop', async () => {
    const copy = { id: 'copy-1', revision: 'rev-1', digest: 'd'.repeat(64) }
    mocks.rpc.mockResolvedValueOnce({
      available: true,
      result: {
        ok: true,
        value: {
          items: [
            {
              ...copy,
              label: 'limits.ts',
              origin: { kind: 'project-path', workspace: 'app', lines: null, uncommitted: false },
              characters: 10,
              capturedAt: 1
            }
          ],
          total: 1,
          nextCursor: null
        }
      }
    })
    renderDialog()
    fireEvent.change(screen.getByLabelText('Prompt'), { target: { value: 'fix the tests' } })
    openAdvanced()
    fireEvent.change(selectWithOption('clean'), { target: { value: 'clean' } })
    fireEvent.click(await screen.findByRole('checkbox', { name: 'limits.ts' }))
    expect(mocks.rpc).toHaveBeenLastCalledWith(
      { kind: 'local' },
      'plugins.readProvider',
      expect.objectContaining({ workspace: 'wt-1', name: 'inputs.list' })
    )

    expect((await submittedInput()).config.handoff).toEqual({
      version: 1,
      policy: 'clean',
      resources: [{ provider: 'quirky.project-resources', ...copy, required: true }]
    })
  })

  it('omits the cap from the payload once it is cleared', async () => {
    renderDialog()
    fireEvent.change(screen.getByLabelText('Prompt'), { target: { value: 'go' } })
    fireEvent.change(screen.getByLabelText('Maximum iterations'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Start loop' }))
    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1))
    expect(mocks.create.mock.calls[0][0].config.caps).toEqual({})
  })

  it('warns before submit when the worktree already has a running loop', () => {
    mocks.state.loopsById = {
      'loop-0': { id: 'loop-0', worktreeId: 'wt-1', state: 'running' }
    }
    renderDialog()
    expect(screen.getByText(/already has a running loop/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Start loop' })).toBeInTheDocument()
  })

  it('lists only detected agents', () => {
    mocks.detectedIds = ['claude']
    renderDialog()
    const options = screen.getAllByRole('combobox')[0].querySelectorAll('option')
    expect(Array.from(options, (option) => option.getAttribute('value'))).toEqual(['claude'])
  })

  it('explains why Start is disabled while the prompt is empty', () => {
    renderDialog()
    expect(screen.getByText('Enter a prompt to start the loop.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Start loop' })).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Prompt'), { target: { value: 'go' } })
    expect(screen.queryByText('Enter a prompt to start the loop.')).not.toBeInTheDocument()
  })

  it('defaults the interval anchor to from-end and sends wall-clock when chosen', async () => {
    renderDialog()
    fireEvent.click(screen.getByRole('radio', { name: 'On an interval' }))
    fireEvent.change(screen.getByLabelText('Prompt'), { target: { value: 'poll' } })
    expect(selectWithOption('wall-clock')).toHaveValue('from-end')
    fireEvent.change(selectWithOption('wall-clock'), { target: { value: 'wall-clock' } })
    const input = await submittedInput()
    expect(input.config.pacing).toEqual({ kind: 'interval', minutes: 30, anchor: 'wall-clock' })
  })

  it('pre-fills the check timeout at 300 seconds and runs the check every iteration', async () => {
    renderDialog()
    fireEvent.change(screen.getByLabelText('Prompt'), { target: { value: 'go' } })
    enterCheckCommand()
    expect(screen.getByLabelText('Check timeout (seconds)')).toHaveValue('300')
    expect(selectWithOption('on-claim')).toHaveValue('every-iteration')
    const input = await submittedInput()
    expect(input.config.done.check).toEqual({
      command: 'pnpm test',
      timeoutSeconds: 300,
      runWhen: 'every-iteration'
    })
  })

  it('rejects a check timeout outside 1 to 600 seconds', () => {
    renderDialog()
    fireEvent.change(screen.getByLabelText('Prompt'), { target: { value: 'go' } })
    enterCheckCommand()
    const timeout = screen.getByLabelText('Check timeout (seconds)')
    const start = screen.getByRole('button', { name: 'Start loop' })
    for (const invalid of ['0', '601', '1.5', '']) {
      fireEvent.change(timeout, { target: { value: invalid } })
      expect(start).toBeDisabled()
    }
    expect(screen.getByText('Enter 1 to 600 seconds.')).toBeInTheDocument()
    for (const valid of ['1', '600']) {
      fireEvent.change(timeout, { target: { value: valid } })
      expect(start).toBeEnabled()
    }
  })

  it('sends on-claim when the check is set to run on a completion claim', async () => {
    renderDialog()
    fireEvent.change(screen.getByLabelText('Prompt'), { target: { value: 'go' } })
    enterCheckCommand()
    fireEvent.change(selectWithOption('on-claim'), { target: { value: 'on-claim' } })
    const input = await submittedInput()
    expect(input.config.done.check?.runWhen).toBe('on-claim')
  })

  it('omits the active-minutes cap until it is filled in and rejects bad values', async () => {
    renderDialog()
    fireEvent.change(screen.getByLabelText('Prompt'), { target: { value: 'go' } })
    openAdvanced()
    const minutes = screen.getByLabelText('Maximum active minutes')
    const start = screen.getByRole('button', { name: 'Start loop' })
    expect(minutes).toHaveValue('')
    expect(start).toBeEnabled()
    fireEvent.change(minutes, { target: { value: '0' } })
    expect(start).toBeDisabled()
    fireEvent.change(minutes, { target: { value: '90' } })
    const input = await submittedInput()
    expect(input.config.caps).toEqual({ maxIterations: 10, maxActiveMinutes: 90 })
  })

  describe('queue preset', () => {
    it('disables Start until the queue has an item and explains why', () => {
      renderDialog()
      chooseQueuePreset()
      expect(screen.getByRole('button', { name: 'Start loop' })).toBeDisabled()
      expect(screen.getByText('Add at least one prompt to the queue.')).toBeInTheDocument()
      addQueueItem('first')
      expect(screen.getByRole('button', { name: 'Start loop' })).toBeEnabled()
      expect(screen.queryByText('Add at least one prompt to the queue.')).not.toBeInTheDocument()
    })

    it('no longer tells the user to add prompts from the rail', () => {
      renderDialog()
      chooseQueuePreset()
      expect(screen.queryByText(/loop rail/)).not.toBeInTheDocument()
    })

    it('sends the queue items in order', async () => {
      renderDialog()
      chooseQueuePreset()
      addQueueItem('first')
      addQueueItem('second')
      addQueueItem('third')
      const input = await submittedInput()
      expect(input.preset).toBe('queue')
      expect(input.queueItems).toEqual(['first', 'second', 'third'])
      expect(input.config.promptSource).toEqual({ kind: 'queue', repeatQueue: false })
    })

    it('reorders items and sends the new order', async () => {
      renderDialog()
      chooseQueuePreset()
      addQueueItem('first')
      addQueueItem('second')
      addQueueItem('third')
      fireEvent.click(screen.getByRole('button', { name: 'Move queue item 3 up' }))
      expect(queueBodies()).toEqual(['first', 'third', 'second'])
      fireEvent.click(screen.getByRole('button', { name: 'Move queue item 1 down' }))
      const input = await submittedInput()
      expect(input.queueItems).toEqual(['third', 'first', 'second'])
    })

    it('edits and removes items', async () => {
      renderDialog()
      chooseQueuePreset()
      addQueueItem('first')
      addQueueItem('second')
      fireEvent.change(screen.getByLabelText('Queue item 2'), { target: { value: 'second v2' } })
      fireEvent.click(screen.getByRole('button', { name: 'Remove queue item 1' }))
      const input = await submittedInput()
      expect(input.queueItems).toEqual(['second v2'])
    })

    it('blocks Start while an item is blank', () => {
      renderDialog()
      chooseQueuePreset()
      addQueueItem('first')
      fireEvent.change(screen.getByLabelText('Queue item 1'), { target: { value: '  ' } })
      expect(screen.getByRole('button', { name: 'Start loop' })).toBeDisabled()
    })

    it('keeps items out of other presets', async () => {
      renderDialog()
      chooseQueuePreset()
      addQueueItem('first')
      fireEvent.click(screen.getByRole('radio', { name: 'Until done' }))
      fireEvent.change(screen.getByLabelText('Prompt'), { target: { value: 'go' } })
      const input = await submittedInput()
      expect(input).not.toHaveProperty('queueItems')
    })
  })

  it('starts a loop with the exploration level that was chosen', async () => {
    mocks.capabilities.known = [
      'loops.v1',
      'loops.adaptive.v1',
      'loops.agents.v1',
      'loops.agent-rotation.v1'
    ]
    renderDialog()
    fireEvent.change(screen.getByLabelText('Prompt'), { target: { value: 'go' } })
    fireEvent.click(screen.getByRole('radio', { name: 'Adaptive' }))
    fireEvent.change(screen.getByLabelText('Required checks'), { target: { value: 'pnpm test' } })
    openAdvanced()
    fireEvent.change(selectWithOption('new-approach'), { target: { value: 'other-agents' } })
    expect(screen.getByRole('button', { name: 'Start loop' })).toBeDisabled()
    fireEvent.change(selectWithOption('new-approach'), { target: { value: 'new-approach' } })
    const input = await submittedInput()
    expect(input.config.agents).toEqual({
      version: 1,
      exploration: 'new-approach',
      pool: [],
      maxChanges: 4
    })
  })

  describe('checkpoint commits', () => {
    it('offers the option for a git worktree', () => {
      renderDialog()
      openAdvanced()
      expect(screen.getByLabelText('Commit a checkpoint after each iteration')).toBeInTheDocument()
    })

    it('hides the option for a folder workspace', () => {
      mocks.state.repos = [{ id: 'wt-1', kind: 'folder' }]
      renderDialog()
      openAdvanced()
      expect(
        screen.queryByLabelText('Commit a checkpoint after each iteration')
      ).not.toBeInTheDocument()
    })
  })
})
