import type { StoryEnvironment } from '../environment'

export type OwnershipScreen =
  | 'overview'
  | 'proposals'
  | 'changes'
  | 'detail'
  | 'unverified'
  | 'domains'
  | 'rules'
  | 'consultation'
  | 'pilot'
  | 'stored-data'
  | 'empty'
  | 'no-projects'
  | 'loading'
  | 'read-only'
  | 'denied'
  | 'retry'

export const ownershipProjects = {
  project: 'project:atlas',
  folder: 'folder:design-notes'
}
export const ownershipChangeId = 'change-session-recovery'
export const at = Date.UTC(2026, 11, 14, 14)
export const actor = 'Morgan Lee'
const revision = 'a4d18bd87ea08614fd716004472c05d55523b1090'
const heldTitle = 'Recover workspace sessions after restart'
const ruleText = 'Keep session identifiers stable across desktop restarts.'
const memberKey = 'repo:atlas'
const sessionDomain = {
  id: 'sessions',
  label: 'Workspace sessions',
  roots: ['src/sessions/'],
  contracts: ['src/sessions/types.ts']
}
const terminalDomain = {
  id: 'terminal',
  label: 'Terminal lifecycle',
  roots: ['src/terminal/'],
  contracts: ['src/terminal/protocol.ts']
}
const agent = { id: 'session-reviewer', label: 'Session reviewer' }

export const verdicts = ['useful', 'false-objection', 'missed', 'clean'] as const
export type Verdict = (typeof verdicts)[number]
type Domain = typeof sessionDomain & {
  memberKey: string
  enforced: boolean
  owner: { agent: string; model: null } | null
}
type OwnershipMap = {
  state: 'adopted' | 'proposed'
  memberKey: string
  digest: string
  id: string
  revision: number
  sourceRevision: string
  integrationRef: string | null
  path: string
  actor: string
  at: number
  domains: (typeof sessionDomain)[]
  mechanisms: {
    id: string
    domain: string
    behavior: string
    modules: string[]
    exceptions: { id: string; approvedBy: string; rationale: string; paths: string[] }[]
  }[]
}
type Rule = {
  id: string
  domain: string
  state: 'proposed' | 'active' | 'retired'
  stale: boolean
  text: string
  paths: string[]
  mechanisms: string[]
  basis: { mechanism: string; digest: string }[]
  proposedBy: string
  decidedBy: string | null
  at: number
}
type Review = {
  domain: string
  label: string
  enforced: boolean
  coverage: { covered: boolean; by: { kind: string; reference: string }[]; reasons: string[] }
  constraints: string[]
  consultation: {
    state: string
    outcome: string | null
    deadlineAt: number
    overdue: boolean
  } | null
  basis: string
  mechanisms: string[]
  classes: string[]
  pathCount: number
}
export type Change = {
  id: string
  title: string
  status: 'open' | 'closed'
  phase: 'plan' | 'diff'
  workspaceId: string
  lead: string
  updatedAt: number
  checked: boolean
  unverified: string | null
  head: string | null
  assessment: {
    verdict: Verdict
    minutes: number | null
    note: string
    actor: string
    at: number
  } | null
  exceptions: { domain: string; reason: string; paths: number; actor: string; at: number }[]
  authorizations: never[]
  held: boolean
  domains: Review[]
}

export type OwnershipData = {
  settings: {
    domains: Domain[]
    automaticConsultation: boolean
    consultationTurnedOn: { actor: string; at: number; reviewedChanges: number } | null
  }
  agents: (typeof agent)[]
  maps: OwnershipMap[]
  rules: Rule[]
  changes: Change[]
}

function makeMap(state: OwnershipMap['state'], folder: boolean): OwnershipMap {
  const domain = folder
    ? { id: 'notes', label: 'Design notes', roots: ['notes/'], contracts: [] }
    : sessionDomain
  return {
    state,
    memberKey: folder ? 'folder:design-notes' : memberKey,
    digest: `fixture-${state}-map`,
    id: folder ? 'design-notes-ownership' : 'atlas-ownership',
    revision: state === 'adopted' ? 1 : 2,
    sourceRevision: revision,
    integrationRef: folder ? null : 'refs/heads/main',
    path: 'config/ownership-map.json',
    actor: state === 'adopted' ? actor : 'Map scout',
    at,
    domains: folder || state === 'adopted' ? [domain] : [domain, terminalDomain],
    mechanisms: [
      {
        id: folder ? 'design-note-index' : 'session-recovery',
        domain: domain.id,
        behavior: folder ? 'Index decisions by project' : 'Restore active workspace sessions',
        modules: [folder ? 'notes/index.md' : 'src/sessions/restore.ts'],
        exceptions: []
      }
    ]
  }
}

function makeChange(title: string, id: string, patch: Partial<Change> = {}): Change {
  return {
    id,
    title,
    status: 'open',
    phase: 'diff',
    workspaceId: `worktree:atlas::/Users/story/Atlas/${id}`,
    lead: 'Taylor Chen',
    updatedAt: at,
    checked: true,
    unverified: null,
    head: revision,
    assessment: null,
    exceptions: [],
    authorizations: [],
    held: false,
    domains: [],
    ...patch
  }
}

export function makeData(
  screen: OwnershipScreen,
  empty: boolean,
  folder: boolean,
  environment: StoryEnvironment
): OwnershipData {
  const data: OwnershipData = {
    settings: { domains: [], automaticConsultation: false, consultationTurnedOn: null },
    agents: [],
    maps: [],
    rules: [],
    changes: []
  }
  if (empty) {
    return data
  }
  const map = makeMap('adopted', folder)
  const enforced =
    !folder &&
    ['overview', 'changes', 'detail', 'unverified', 'domains', 'pilot', 'read-only'].includes(
      screen
    )
  if (screen === 'domains' && !folder) {
    map.domains.push(terminalDomain)
    map.mechanisms.push({
      id: 'terminal-detach',
      domain: terminalDomain.id,
      behavior: 'Detach sessions without closing the shell',
      modules: ['src/terminal/detach.ts'],
      exceptions: []
    })
  }
  data.maps.push(map)
  data.agents.push(agent)
  data.settings.domains = map.domains.map((domain) => ({
    ...domain,
    memberKey: map.memberKey,
    enforced: enforced && domain.id === sessionDomain.id,
    owner: domain.id === sessionDomain.id ? { agent: agent.id, model: null } : null
  }))
  if (screen === 'overview' || screen === 'proposals') {
    data.maps.push(makeMap('proposed', folder))
  }
  const domain = data.settings.domains[0]
  if (['overview', 'changes', 'detail', 'rules', 'stored-data', 'read-only'].includes(screen)) {
    const rule: Rule = {
      id: 'rule-stable-sessions',
      domain: domain.id,
      text: folder ? 'Index design notes by project.' : ruleText,
      state: 'proposed',
      stale: false,
      paths: domain.roots,
      mechanisms: [],
      basis: [],
      proposedBy: 'Map scout',
      decidedBy: null,
      at
    }
    data.rules.push(rule, {
      ...rule,
      id: 'rule-recovery-order',
      text: 'Restore saved workspaces before opening new sessions.',
      state: 'active',
      stale: screen === 'rules',
      decidedBy: actor
    })
  }
  if (
    !['overview', 'changes', 'detail', 'unverified', 'consultation', 'pilot', 'read-only'].includes(
      screen
    )
  ) {
    return data
  }
  const consultation = screen === 'pilot' || screen === 'read-only'
  if (consultation) {
    data.settings.automaticConsultation = true
    data.settings.consultationTurnedOn = { actor, at, reviewedChanges: 5 }
  }
  const review: Review = {
    domain: domain.id,
    label: domain.label,
    enforced,
    coverage: { covered: false, by: [], reasons: ['contract', 'waiting_for_person'] },
    constraints: [],
    consultation: {
      state: 'waiting-person',
      outcome: null,
      overdue: true,
      deadlineAt: at - 3_600_000
    },
    basis: 'fixture-ownership-review',
    mechanisms: map.mechanisms.map(({ id }) => id),
    classes: ['contract'],
    pathCount: 3
  }
  const title =
    environment.content === 'longNames'
      ? `${heldTitle} without reopening archived sessions or losing the selected workspace`
      : environment.content === 'unicode'
        ? 'Recover sessions · セッション復元'
        : heldTitle
  data.changes.push(
    makeChange(folder ? 'Reorganize the design decision index' : title, ownershipChangeId, {
      ...(folder ? { workspaceId: ownershipProjects.folder } : {}),
      held: enforced,
      domains: screen === 'unverified' ? [] : [review],
      unverified: screen === 'unverified' ? 'diff_too_large' : null
    })
  )
  if (screen === 'consultation' || consultation) {
    const reviewedChanges: { title: string; verdict: Verdict }[] = [
      { title: 'Keep pinned sessions', verdict: 'useful' },
      { title: 'Trim archived session history', verdict: 'clean' },
      { title: 'Preserve the active workspace', verdict: 'missed' },
      { title: 'Recover editor groups', verdict: 'clean' },
      { title: 'Restore the dock layout', verdict: 'false-objection' }
    ]
    data.changes.push(
      ...reviewedChanges.map(({ title: reviewedTitle, verdict: result }, index) =>
        makeChange(reviewedTitle, `change-reviewed-${index + 1}`, {
          status: 'closed',
          updatedAt: at - (index + 1) * 86_400_000,
          assessment: { verdict: result, minutes: index + 2, note: '', actor, at },
          domains: [
            {
              ...review,
              coverage: {
                covered: true,
                by: [{ kind: 'decision', reference: `answer-${index + 1}` }],
                reasons: []
              },
              consultation:
                consultation && index < 2
                  ? { state: 'settled', outcome: 'approve', overdue: false, deadlineAt: at }
                  : null
            }
          ]
        })
      )
    )
  } else if (screen !== 'unverified') {
    data.changes.push(
      makeChange('Retain pinned sessions', 'change-pinned', {
        updatedAt: at - 60_000,
        domains: [
          {
            ...review,
            coverage: {
              covered: true,
              by: [{ kind: 'rule', reference: 'rule-recovery-order' }],
              reasons: []
            },
            consultation: null
          }
        ]
      }),
      makeChange('Move archived sessions', 'change-archive', {
        status: 'closed',
        updatedAt: at - 120_000
      }),
      makeChange('Plan editor group recovery', 'change-editor-plan', {
        phase: 'plan',
        checked: false,
        head: null,
        updatedAt: at - 180_000
      })
    )
  }
  if (environment.data === 'overloaded') {
    data.changes.push(
      ...Array.from({ length: 43 }, (_, index) =>
        makeChange(`Review workspace restart case ${index + 1}`, `change-restart-${index + 1}`, {
          updatedAt: at - (index + 1) * 86_400_000
        })
      )
    )
  }
  return data
}
