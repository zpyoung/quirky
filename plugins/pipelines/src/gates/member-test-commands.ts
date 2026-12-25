import type { ScopeMember } from '../contracts/workstreams-scope-v1'
import type { ScopeTestMetadataRequest } from '../contracts/workstreams-test-metadata-v1'
import type { PipelineStage } from '../domain/pipeline-schema'
import type { MemberTestCommand, StageRunState } from '../engine/run-state'
import { ProviderUnavailableError, type WorkstreamsScopePort } from '../engine/scope-port'
import { testCommandRepoKey, type TestCommandOverrides } from '../library/test-command-overrides'
import type { GateEvaluationSummary, GateExecutionPorts } from './gate-evaluator'
import { FOLDER_CHECK_UNAVAILABLE, makeResult, usesMemberTestCommands } from './gate-member-results'
import { discoverTestCommand } from './test-command-discovery'

export type TestCommandSources = {
  scope: Pick<WorkstreamsScopePort, 'testMetadata'>
  overrides: Pick<TestCommandOverrides, 'list'>
  readWorkspaceState: GateExecutionPorts['readWorkspaceState']
}

const UNREADABLE_REASON: Record<string, string> = {
  peer_unsupported: 'This workspace is on another computer, so Quirky cannot read its test setup.',
  peer_offline: 'This workspace is on another computer that is offline.',
  scope_denied: 'Pipelines is not allowed to read this workspace.',
  not_found: 'This workspace is no longer in the workstream.',
  unreachable: 'This workspace could not be reached.',
  incompatible: 'Update Workstreams so Pipelines can read test setup.',
  not_enabled: 'Turn on Workstreams for this project so Pipelines can read test setup.'
}

function unavailable(reason: string): MemberTestCommand {
  return {
    status: 'unavailable',
    reason: UNREADABLE_REASON[reason] ?? 'Quirky could not read this workspace.',
    candidates: []
  }
}

async function readAndDiscover(
  sources: TestCommandSources,
  projectKey: string,
  member: ScopeMember,
  target: ScopeTestMetadataRequest['target']
): Promise<MemberTestCommand> {
  const state = await sources
    .readWorkspaceState({ projectKey, workspaceId: member.workspaceId, hostId: member.hostId })
    .catch(() => null)
  // An SSH workspace can be labelled local; only the execution host knows it is remote.
  if (
    state?.state === 'unavailable' &&
    (state.reason === 'peer_unsupported' || state.reason === 'peer_offline')
  ) {
    return unavailable(state.reason)
  }
  let metadata: Awaited<ReturnType<WorkstreamsScopePort['testMetadata']>>
  try {
    metadata = await sources.scope.testMetadata(projectKey, { target })
  } catch (error) {
    return unavailable(error instanceof ProviderUnavailableError ? error.reason : 'read_failed')
  }
  if (metadata.status === 'unavailable') {
    return unavailable(metadata.reason)
  }
  const found = discoverTestCommand(metadata.facts)
  return found.status === 'found'
    ? {
        status: 'resolved',
        command: found.command,
        cwd: null,
        source: 'discovered',
        evidence: found.evidence
      }
    : {
        status: found.status,
        reason: found.reason,
        candidates: found.candidates.map((candidate) => candidate.command)
      }
}

/**
 * Chooses each Git member's test command: the project's override, else what its manifests say.
 * Reads only; the same command and folder go to the member's host whether it is local or a peer.
 */
export async function resolveMemberTestCommands(
  sources: TestCommandSources,
  projectKey: string,
  members: readonly ScopeMember[],
  targetOf: (member: ScopeMember) => ScopeTestMetadataRequest['target']
): Promise<Record<string, MemberTestCommand>> {
  const overrides = sources.overrides.list(projectKey)
  const resolved: Record<string, MemberTestCommand> = {}
  for (const member of members) {
    if (member.kind === 'folder') {
      continue
    }
    const override = overrides[testCommandRepoKey(member)]
    resolved[member.memberKey] = override
      ? {
          status: 'resolved',
          command: override.command,
          cwd: override.cwd,
          source: 'override',
          evidence: null
        }
      : await readAndDiscover(sources, projectKey, member, targetOf(member))
  }
  return resolved
}

/** What each stage with a known test command will run per member, before any run starts. */
export async function previewTestCommands(
  sources: TestCommandSources,
  projectKey: string,
  stages: readonly PipelineStage[],
  members: readonly ScopeMember[],
  targetOf: (member: ScopeMember) => ScopeTestMetadataRequest['target']
) {
  const checks = stages.flatMap((stage) =>
    stage.gate.kind === 'evidence' &&
    (stage.gate.check === 'tests-pass' || stage.gate.check === 'shell')
      ? [{ stage, gate: stage.gate }]
      : []
  )
  const chosen = checks.some(({ gate }) => usesMemberTestCommands(gate))
    ? await resolveMemberTestCommands(sources, projectKey, members, targetOf)
    : {}
  return checks.map(({ stage, gate }) => ({
    stageId: stage.id,
    stageName: stage.name,
    members: members.map((member) => {
      const literal = gate.command?.trim()
      const command: MemberTestCommand =
        member.kind === 'folder'
          ? { status: 'unavailable', reason: FOLDER_CHECK_UNAVAILABLE, candidates: [] }
          : literal
            ? {
                status: 'resolved',
                command: gate.command ?? literal,
                cwd: null,
                source: 'definition',
                evidence: null
              }
            : (chosen[member.memberKey] ?? unavailable('read_failed'))
      return {
        memberKey: member.memberKey,
        label: member.label,
        hostId: member.hostId,
        repoKey: member.kind === 'git' ? testCommandRepoKey(member) : null,
        command
      }
    })
  }))
}

/** Stops the whole check when any Git member has no single command, so nothing runs half-configured. */
export function unresolvedTestCommands(
  stage: PipelineStage,
  stageState: StageRunState,
  members: readonly ScopeMember[],
  at: string
): GateEvaluationSummary | null {
  if (!usesMemberTestCommands(stage.gate)) {
    return null
  }
  const degradedReasons: string[] = []
  const problems: string[] = []
  const results = members.map((member) => {
    const result = (
      command: Parameters<typeof makeResult>[2],
      outcome: 'unavailable' | 'skipped',
      reason: string,
      diagnostic: string
    ) =>
      makeResult(member, 'tests-pass', command, outcome, reason, diagnostic, null, stageState, at)
    if (member.kind === 'folder') {
      return result(null, 'unavailable', 'folder_workspace', FOLDER_CHECK_UNAVAILABLE)
    }
    const chosen = stageState.testCommands?.[member.memberKey] ?? unavailable('read_failed')
    if (chosen.status === 'resolved') {
      return result(
        chosen,
        'skipped',
        'not_run',
        'Not run, because another project in this check has no test command.'
      )
    }
    degradedReasons.push(`test_command_${chosen.status}:${member.memberKey}`)
    problems.push(`${member.label}: ${chosen.reason}`)
    return result(null, 'unavailable', `test_command_${chosen.status}`, chosen.reason)
  })
  if (problems.length === 0) {
    return null
  }
  return {
    outcome: 'needs-approval',
    results,
    degradedReasons,
    reason: `Quirky ran no tests, because it could not choose a test command. ${problems.join(' ')} Set the command under Test commands in Pipelines, then send this back to check again.`
  }
}
