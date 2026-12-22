// Test-only (never imported by production code): the window-lane launch parity table for row 8
// (an agent started together with its workspace: a work item's "start agent", the folder-workspace
// composer). Renderer suites assert the real producer + pane send `request`; main suites feed it to
// pty:spawn and assert `provider`. C4 moves these launchers onto the pane trigger: the request then
// carries the launch instead of a command, and every provider fact here must hold unchanged.
import type {
  LaunchClient,
  LaunchWorkspace,
  WindowLaunchCase,
  WindowLaunchProducer,
  WindowProviderFacts,
  WindowRequestFacts
} from './launch-parity-window-request.test-fixture'
import { POSIX_PATH } from './launch-parity-window-cases.test-fixture'

const SKIP = '--dangerously-skip-permissions'
const POSIX_CLAUDE = `claude '${SKIP}'`
const POSIX_CODEX = "codex '--dangerously-bypass-approvals-and-sandbox'"
const BOB = "fix Bob's bug"
// Longer than one typed line can safely hold, and multi-line: main's window still puts it on argv.
const LONG_NOTE = `${'Read the failing test output and fix the cause. '.repeat(12)}\nThen run it again.`

const ZSH = { shellOverride: '/bin/zsh' }
const repo = (path: string, extra: Partial<LaunchWorkspace> = {}): LaunchWorkspace => ({
  kind: 'repo',
  path,
  ...extra
})
const folder = (path: string): LaunchWorkspace => ({ kind: 'folder', path })
const draft = { kind: 'work-item', agent: 'claude', delivery: 'draft', text: BOB } as const
const note = (text: string): WindowLaunchProducer => ({
  kind: 'folder-composer',
  agent: 'claude',
  note: text
})

function start(
  name: string,
  client: LaunchClient,
  workspace: LaunchWorkspace,
  producer: WindowLaunchProducer,
  request: WindowRequestFacts,
  provider: WindowProviderFacts,
  settings?: Record<string, unknown>
): WindowLaunchCase {
  return { name, row: 8, client, workspace, producer, request, provider, settings }
}

export const WORKSPACE_START_LAUNCH_CASES: WindowLaunchCase[] = [
  // A work item's context is a draft: Claude takes it on argv.
  start(
    'work item, macOS repo, draft rides argv',
    'darwin',
    repo(POSIX_PATH),
    draft,
    { command: `${POSIX_CLAUDE} --prefill 'fix Bob'"'"'s bug'`, agentCommand: POSIX_CLAUDE },
    ZSH
  ),
  // Fix checks submit after the agent is ready: the command carries no prompt, the window pastes it,
  // and main's prompt-less Codex start is typed without waiting for the shell to be ready.
  start(
    'work item, submit after ready',
    'darwin',
    repo(POSIX_PATH),
    { kind: 'work-item', agent: 'codex', delivery: 'submit-after-ready', text: BOB },
    { command: POSIX_CODEX, agentCommand: POSIX_CODEX, shellReady: false },
    ZSH
  ),
  // The composer's note is an auto-submitted prompt on argv.
  start(
    'folder composer, macOS folder, note rides argv',
    'darwin',
    folder(POSIX_PATH),
    note(BOB),
    { command: `${POSIX_CLAUDE} -- 'fix Bob'"'"'s bug'`, agentCommand: POSIX_CLAUDE },
    ZSH
  ),
  // main's window carries a prompt on argv at any length, where the host would paste a long one.
  start(
    'folder composer, long multi-line note rides argv',
    'darwin',
    folder(POSIX_PATH),
    note(LONG_NOTE),
    {
      command: `${POSIX_CLAUDE} -- '${LONG_NOTE}'`,
      agentCommand: POSIX_CLAUDE
    },
    ZSH
  )
]
