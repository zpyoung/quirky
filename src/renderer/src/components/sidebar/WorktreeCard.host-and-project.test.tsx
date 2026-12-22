import { beforeEach, describe, expect, it } from 'vitest'
import { PINNED_GROUP_KEY } from '../../../../shared/sidebar-list/group-keys'
import type { Repo } from '../../../../shared/repo-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { buildRows } from './worktree-list/grouping/build-rows.test-fixture'
import type { WorktreeCardProps } from './worktree-card-model'
import {
  DETAILED_LEGACY_CARDS,
  DETAILED_NEW_CARDS,
  cardStore,
  cardView,
  makeRepo,
  makeWorktree,
  renderCard,
  resetCardFixture
} from './worktree-card-fixture'

const repoIcon = { type: 'emoji', emoji: '🦊' } as const

describe('WorktreeCard pinned repo icon', () => {
  const repo = makeRepo({ repoIcon })
  const renderPinned = (
    worktree: Partial<Worktree> = {},
    props: Partial<WorktreeCardProps> = {}
  ): string =>
    renderCard({ displayName: 'Pinned tree', isPinned: true, ...worktree }, { repo, ...props })

  beforeEach(() => {
    resetCardFixture()
    cardStore.worktreeCardProperties = []
  })

  it('shows the repo icon and project name for pinned cards even when the repo badge is hidden', () => {
    // grouped-by-repo hides the normal badge; the pinned icon must still show
    const markup = renderPinned({}, { inPinnedSection: true, hideRepoBadge: true })

    expect(markup).toContain('🦊')
    expect(markup).toContain('Project quirky')
    expect(markup).toContain('>quirky</span>')
  })

  it('does not render the leading pinned repo icon for non-pinned cards', () => {
    const markup = renderPinned({ isPinned: false })

    expect(markup).not.toContain('🦊')
    expect(markup).not.toContain('Project quirky')
  })

  it('uses the pinned-style repo icon in new card style instead of a metadata-row badge', () => {
    cardStore.settings = DETAILED_NEW_CARDS
    cardStore.worktreeCardProperties = ['status']

    const markup = renderPinned({ isPinned: false })

    expect(markup).toContain('🦊')
    expect(markup).toContain('Project quirky')
    expect(markup).toContain('>quirky</span>')
    expect(markup).not.toContain('data-worktree-card-meta-row=""')
  })

  it('shows the project name on ungrouped compact cards and hides it when grouped by project', () => {
    cardStore.settings = { compactWorktreeCards: true, experimentalNewWorktreeCardStyle: false }
    const worktree = { isPinned: false, displayName: 'main' }

    const ungrouped = renderPinned(worktree)
    expect(ungrouped).toContain('>quirky</span>')
    expect(ungrouped).toContain('Project quirky')

    const groupedByProject = renderPinned(worktree, { hideRepoBadge: true })
    expect(groupedByProject).not.toContain('>quirky</span>')
    expect(groupedByProject).not.toContain('Project quirky')
  })
})

describe('WorktreeCard host badge toggle', () => {
  const HOST_LABEL = 'gpu-vm'
  const hostRepo = (overrides: Partial<Repo> = {}): Repo => makeRepo({ repoIcon, ...overrides })
  const renderHosted = (props: Partial<WorktreeCardProps> = {}): string =>
    renderCard(
      { displayName: 'Host tree' },
      { repo: hostRepo(), hostContextLabel: HOST_LABEL, ...props }
    )

  beforeEach(() => {
    resetCardFixture()
    cardView.hideTooltipContent = true
    cardStore.worktreeCardProperties = []
    cardStore.settings = DETAILED_LEGACY_CARDS
  })

  it('shows the execution-host label when the host card property is enabled', () => {
    cardStore.worktreeCardProperties = ['host']

    expect(renderHosted()).toContain(HOST_LABEL)
  })

  it('hides the execution-host label when the host card property is off', () => {
    cardStore.worktreeCardProperties = ['status']

    expect(renderHosted()).not.toContain(HOST_LABEL)
  })

  it.each(['detailed', 'compact', 'new'])(
    'renders planned owner text once in %s cards',
    (style) => {
      cardStore.settings = {
        compactWorktreeCards: style === 'compact',
        experimentalNewWorktreeCardStyle: style === 'new'
      }
      const owner = hostRepo({ displayName: 'Backend checkout' })
      const parentRepo = hostRepo({ id: 'parent-repo', displayName: 'Frontend checkout' })
      const parent = makeWorktree({
        id: 'parent',
        repoId: parentRepo.id,
        instanceId: 'parent-instance'
      })
      const child = makeWorktree({ instanceId: 'child-instance' })
      const graph = {
        [child.id]: {
          worktreeId: child.id,
          worktreeInstanceId: 'child-instance',
          parentWorktreeId: parent.id,
          parentWorktreeInstanceId: 'parent-instance',
          origin: 'cli' as const,
          capture: { source: 'explicit-cli-flag' as const, confidence: 'explicit' as const },
          createdAt: 1
        }
      }
      for (const mode of ['repo', 'none', 'workspace-status', 'pr-status'] as const) {
        for (const pinned of [false, true]) {
          const trees = [{ ...parent, isPinned: pinned }, child]
          const rows = buildRows(
            mode,
            trees,
            new Map([
              [owner.id, owner],
              [parentRepo.id, parentRepo]
            ]),
            null,
            new Set(),
            undefined,
            undefined,
            undefined,
            graph,
            new Map(trees.map((row) => [row.id, row])),
            true
          )
          for (const row of rows) {
            if (row.type !== 'item') {
              continue
            }
            const rowRepo = row.repo ?? owner
            const markup = renderHosted({
              worktree: row.worktree,
              repo: rowRepo,
              hideRepoBadge: mode === 'repo' && !row.showProjectName,
              showProjectName: row.showProjectName,
              inPinnedSection: row.sectionKey === PINNED_GROUP_KEY
            })
            const shouldShowProject = mode !== 'repo' || pinned || row.worktree.id !== parent.id
            expect(markup.includes(rowRepo.displayName)).toBe(shouldShowProject)
            expect(markup).not.toContain(HOST_LABEL)
          }
        }
      }
    }
  )
})

describe('WorktreeCard SSH reconnect prompt', () => {
  const TARGET = 'ssh-target-1'
  const sshRepo = (overrides: Partial<Repo> = {}): Repo =>
    makeRepo({ displayName: 'Remote repo', connectionId: TARGET, ...overrides })
  const runtimeRepo = (environmentId: string): Repo =>
    sshRepo({ connectionId: undefined, executionHostId: `runtime:${environmentId}` })
  const remoteWorkspace: Partial<Worktree> = {
    id: 'worktree-1',
    path: '/repo/worktrees/one',
    displayName: 'Remote workspace',
    branch: 'remote-workspace'
  }
  const renderRemote = (
    repo: Repo = sshRepo(),
    worktree: Partial<Worktree> = {},
    props: Partial<WorktreeCardProps> = {}
  ): string => renderCard({ ...remoteWorkspace, ...worktree }, { repo, ...props })
  const setTarget = (status: string): void => {
    cardStore.sshConnectionStates.set(TARGET, { status })
    cardStore.sshTargetLabels.set(TARGET, 'Remote target')
  }

  beforeEach(() => {
    resetCardFixture()
  })

  // Supersedes the old "does not auto-open the blocking reconnect dialog" assertion:
  // the dialog is gone, so no card state can open one.
  it('offers an inline reconnect control and never a blocking dialog for a disconnected SSH worktree', () => {
    setTarget('disconnected')

    const markup = renderRemote(sshRepo(), {}, { isActive: true })

    expect(markup).toContain('Connect to SSH host Remote target')
    expect(markup).toContain('Connect')
    expect(markup).not.toContain('ssh-disconnected-dialog')
    // Why: a card-root opacity composites the whole subtree, so it would dim the control's
    // destructive tint and spinner in the exact state the control exists for.
    expect(markup).not.toContain('opacity-60')
  })

  it('names the failure state in the control verb rather than a generic Connect', () => {
    setTarget('auth-failed')

    const markup = renderRemote()

    expect(markup).toContain('Reconnect SSH host Remote target')
    expect(markup).toContain('authentication failed')
  })

  it('renders the passive host glyph, not a control, when the SSH host is connected', () => {
    setTarget('connected')

    const markup = renderRemote()

    expect(markup).toContain('Project on SSH host Remote target')
    expect(markup).not.toContain('Connect to SSH host')
  })

  // Why: the control keys off repo.connectionId, which is orthogonal to workspace kind —
  // a folder workspace on a disconnected SSH host must get the same affordance.
  it('offers the control for a folder workspace on a disconnected SSH host', () => {
    setTarget('error')

    expect(renderRemote(sshRepo({ kind: 'folder' }))).toContain(
      'Retry SSH connection to Remote target'
    )
  })

  // Why: ssh:listTargets filters runtime-owned targets out, so "absent from the target list"
  // is not evidence of removal — deriving targetRemoved from it would put every ephemeral-VM
  // workspace card into the dead "host removed" state.
  it('never reports a runtime-owned SSH target as removed', () => {
    const markup = renderRemote(sshRepo({ connectionId: 'runtime-ssh-abc123' }))

    expect(markup).not.toContain('was removed')
    expect(markup).toContain('Project on SSH host')
  })

  // Why: a removed host can never connect, so the card must not offer a Connect that only fails.
  it('reports a removed SSH host once the target list no longer carries it', () => {
    cardStore.sshConnectionStates.set(TARGET, { status: 'error' })
    cardStore.removedSshTargetLabels.set(TARGET, 'Remote target (removed)')

    const markup = renderRemote()

    expect(markup).toContain('was removed')
    expect(markup).not.toContain('Retry SSH connection')
  })

  it('marks a runtime-host worktree disconnected once a probe finds it unreachable', () => {
    cardStore.runtimeEnvironments = [{ id: 'env-1', name: 'Remote Mac' }]
    cardStore.runtimeStatusByEnvironmentId.set('env-1', { status: null })

    expect(renderRemote(runtimeRepo('env-1'))).toContain('Remote Mac disconnected')
  })

  // Why: "not probed yet" is not "probed and unreachable" — collapsing them painted every
  // remote card destructive and dimmed between launch and the first probe answering.
  it('leaves a runtime-host worktree undimmed before its first probe answers', () => {
    cardStore.runtimeEnvironments = [{ id: 'env-1', name: 'Remote Mac' }]

    const markup = renderRemote(runtimeRepo('env-1'))

    expect(markup).not.toContain('Remote Mac disconnected')
    expect(markup).toContain('Project on Remote Mac')
    expect(markup).not.toContain('opacity-60')
  })

  it('distinguishes connected worktrees on different Quirky servers', () => {
    cardStore.runtimeEnvironments = [
      { id: 'env-1', name: 'Remote Mac' },
      { id: 'env-2', name: 'Build Linux' }
    ]
    cardStore.runtimeStatusByEnvironmentId.set('env-1', { status: { runtimeId: 'r1' } })
    cardStore.runtimeStatusByEnvironmentId.set('env-2', { status: { runtimeId: 'r2' } })

    const remoteMacMarkup = renderRemote(runtimeRepo('env-2'), {
      runtimeOwnerEnvironmentId: 'env-1'
    })
    const buildLinuxMarkup = renderRemote(runtimeRepo('env-2'))

    expect(remoteMacMarkup).toContain('Project on Remote Mac')
    expect(buildLinuxMarkup).toContain('Project on Build Linux')
  })

  it('reads nested SSH readiness from the owning HUB instead of client-local SSH state', () => {
    cardStore.runtimeStatusByEnvironmentId.set('hub-1', { status: { runtimeId: 'hub-runtime' } })
    cardStore.sshConnectionStates.set(TARGET, { status: 'disconnected' })
    cardStore.sshTargetLabels.set(TARGET, 'Misleading client-local target')
    cardStore.sshStateByEnvironment.set('hub-1', {
      connectionStates: new Map([[TARGET, { status: 'connected' }]]),
      targetLabels: new Map([[TARGET, 'HUB private target']]),
      removedTargetLabels: new Map(),
      targetsHydrated: true
    })
    const worktree = {
      hostId: `ssh:${TARGET}` as const,
      runtimeOwnerEnvironmentId: 'hub-1'
    }
    cardStore.worktreesByRepo = {
      'repo-1': [makeWorktree({ ...remoteWorkspace, ...worktree })]
    }

    const markup = renderRemote(sshRepo(), worktree)

    expect(markup).not.toContain('SSH disconnected')
    expect(markup).toContain('data-ssh-target-label="HUB private target"')
    expect(markup).not.toContain('Misleading client-local target')
  })
})
