import { beforeEach, describe, expect, it, vi } from 'vitest'
import { STRUCTURED_AGENT_SESSION_RESUME_HISTORY_RUNTIME_CAPABILITY } from '../../../../shared/protocol-version'
import type { AiVaultSession } from '../../../../shared/ai-vault-types'

const mocks = vi.hoisted(() => ({
  owner: vi.fn<() => string | null>(() => 'local'),
  localCapabilities: vi.fn<() => readonly string[] | null>(() => []),
  state: { runtimeStatusByEnvironmentId: new Map<string, unknown>() }
}))

vi.mock('@/store', () => ({ useAppStore: { getState: () => mocks.state } }))
vi.mock('@/runtime/structured-agent-session-owner', () => ({
  resolveStructuredAgentSessionOwner: mocks.owner
}))
vi.mock('@/runtime/local-runtime-capabilities', () => ({
  readLocalRuntimeCapabilitiesOrUnknown: mocks.localCapabilities
}))
// The route's own feasibility is pinned elsewhere; this suite pins the host rule on top of it.
vi.mock('@/lib/agent-session-launch-plan', () => ({
  structuredAgentSessionLaunchFeasible: () => true
}))

import { resolveAiVaultSessionResumeInChatForWorkspace } from './ai-vault-session-resume-in-chat-workspace'

const PAIRED_WORKSPACE = 'repo-1::/srv/quirky'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields eligibility reads are staged.
const codexSession = {
  id: 'codex-1',
  agent: 'codex',
  executionHostId: 'local',
  cwd: '/Users/me/quirky',
  filePath: '/Users/me/.codex/sessions/rollout-1.jsonl',
  messageCount: 4,
  previewMessages: []
} as unknown as AiVaultSession

function resumeInChat(session = codexSession) {
  return resolveAiVaultSessionResumeInChatForWorkspace({
    session,
    resumeState: { blocked: true, worktreeId: null, usesSessionWorktree: false },
    activeWorkspaceId: PAIRED_WORKSPACE,
    targetState: { folderWorkspaces: [], projectGroups: [], repos: [], worktreesByRepo: {} },
    settings: null
  })
}

beforeEach(() => {
  mocks.localCapabilities.mockReturnValue([
    STRUCTURED_AGENT_SESSION_RESUME_HISTORY_RUNTIME_CAPABILITY
  ])
  mocks.state.runtimeStatusByEnvironmentId = new Map([
    [
      'server-1',
      { status: { capabilities: [STRUCTURED_AGENT_SESSION_RESUME_HISTORY_RUNTIME_CAPABILITY] } }
    ]
  ])
})

describe('resuming a conversation from history in a chat', () => {
  // The conversation's transcript is on this machine, which the server cannot read; the
  // terminal resume refuses that target for the same reason.
  it("is not offered in a paired server's workspace for a conversation recorded here", () => {
    mocks.owner.mockReturnValue('runtime:server-1')

    expect(resumeInChat()).toEqual({ available: false, reason: 'workspace' })
  })

  it('offers a paired row only through its recording host', () => {
    const row: AiVaultSession = { ...codexSession, executionHostId: 'runtime:server-1' }
    mocks.owner.mockReturnValue('runtime:server-1')
    expect(resumeInChat(row)).toEqual({ available: true, workspaceId: PAIRED_WORKSPACE })
    mocks.owner.mockReturnValue('runtime:another-server')
    expect(resumeInChat(row)).toEqual({ available: false, reason: 'workspace' })
  })

  it('is offered in a workspace on the machine that recorded it', () => {
    mocks.owner.mockReturnValue('local')

    expect(resumeInChat()).toEqual({ available: true, workspaceId: PAIRED_WORKSPACE })
  })

  it('asks the host that would run it whether it can resume, not another', () => {
    mocks.owner.mockReturnValue('local')
    mocks.localCapabilities.mockReturnValue([])

    expect(resumeInChat()).toEqual({ available: false, reason: 'workspace' })
  })

  it("resolves this machine's folder path when a paired host's folder shares its id", () => {
    mocks.owner.mockReturnValue('local')
    const folder = (executionHostId: string, folderPath: string) => ({
      id: 'folder-a',
      folderPath,
      executionHostId
    })
    const result = resolveAiVaultSessionResumeInChatForWorkspace({
      session: { ...codexSession, cwd: '/local/a' },
      resumeState: { blocked: true, worktreeId: null, usesSessionWorktree: false },
      activeWorkspaceId: 'folder:folder-a',
      targetState: {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: path resolution reads only id, folderPath and executionHostId.
        folderWorkspaces: [
          folder('runtime:server-1', '/remote/a'),
          folder('local', '/local/a')
        ] as never,
        projectGroups: [],
        repos: [],
        worktreesByRepo: {}
      },
      settings: null
    })

    expect(result).toEqual({ available: true, workspaceId: 'folder:folder-a' })
  })
})
