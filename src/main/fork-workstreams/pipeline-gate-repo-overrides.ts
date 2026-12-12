import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import type {
  EvidenceGateCheck,
  MemberGateCheckResult,
  PeerGateCheckSpec,
  PipelineGateOverridesByStage,
  PipelineGateRepoOverride,
  PipelineStage,
  RepoGateOverrideCheck
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import { sha256Hex } from './pipeline-locked-tests'

const REPO_GATE_OVERRIDE_CHECKS = ['shell', 'tests-pass', 'draft-pr-open']
export function repoGateOverridePayloadSha256(input: {
  check?: string
  command?: string
  timeoutSeconds?: number
}): string {
  return sha256Hex(
    [input.check ?? '', input.command ?? '', String(input.timeoutSeconds ?? '')].join('\n')
  )
}
export function authorizeRepoGateOverride(
  input: {
    repoId: string
    check?: RepoGateOverrideCheck
    command?: string
    timeoutSeconds?: number
  },
  source: PipelineGateRepoOverride['authorization']['source'] = 'owner-local-config'
): PipelineGateRepoOverride {
  return {
    ...input,
    authorization: { source, payloadSha256: repoGateOverridePayloadSha256(input) }
  }
}
export function verifyRepoGateOverride(override: PipelineGateRepoOverride): boolean {
  const authorization = override.authorization
  if (!authorization) {
    return false
  }
  if (
    authorization.source !== 'owner-local-config' &&
    authorization.source !== 'approved-shared-config'
  ) {
    return false
  }
  return authorization.payloadSha256 === repoGateOverridePayloadSha256(override)
}
export function sameRepoGateOverridePayload(
  a: PipelineGateRepoOverride,
  b: PipelineGateRepoOverride
): boolean {
  return (
    a.repoId === b.repoId &&
    a.check === b.check &&
    a.command === b.command &&
    a.timeoutSeconds === b.timeoutSeconds
  )
}
export type EffectiveGate = {
  check: EvidenceGateCheck
  command: string | undefined
  timeoutSeconds: number
}
// Why: only a store-resolved override may reach here; a snapshot/YAML override is checked for equality against the store by the caller, never trusted on its digest alone.
export function resolveEffectiveGate(args: {
  check: EvidenceGateCheck
  command?: string
  timeoutSeconds: number
  repoId: string | null
  override?: PipelineGateRepoOverride
}): { gate: EffectiveGate } | { error: string } {
  const gate: EffectiveGate = {
    check: args.check,
    command: args.command,
    timeoutSeconds: args.timeoutSeconds
  }
  const override = args.override
  if (!override || !args.repoId || override.repoId !== args.repoId) {
    return { gate }
  }
  if (args.check === 'test-fails-now' || args.check === 'fails-at-base-passes-now') {
    return { gate }
  }
  if (!verifyRepoGateOverride(override)) {
    return {
      error:
        'Per-repo pipeline gate override for this repository is not authorized; refusing to run its command.'
    }
  }
  if (override.check !== undefined && !REPO_GATE_OVERRIDE_CHECKS.includes(override.check)) {
    return { error: 'Per-repo pipeline gate override requests a check that cannot be overridden.' }
  }
  const timeoutSeconds =
    override.timeoutSeconds !== undefined &&
    Number.isInteger(override.timeoutSeconds) &&
    override.timeoutSeconds >= 1 &&
    override.timeoutSeconds <= 86400
      ? override.timeoutSeconds
      : args.timeoutSeconds
  if (override.check === 'draft-pr-open') {
    return { gate: { check: 'draft-pr-open', command: undefined, timeoutSeconds } }
  }
  if (override.check !== undefined) {
    if (!override.command?.trim()) {
      return { error: 'Per-repo pipeline gate override is missing a command.' }
    }
    return {
      gate: { check: override.check, command: override.command, timeoutSeconds }
    }
  }
  if (args.check !== 'shell' && args.check !== 'tests-pass') {
    return { gate }
  }
  if (!override.command?.trim()) {
    return { error: 'Per-repo pipeline gate override is missing a command.' }
  }
  return { gate: { check: args.check, command: override.command, timeoutSeconds } }
}

export type GateOverridesForRepo = (
  repoId: string
) => Promise<PipelineGateOverridesByStage> | PipelineGateOverridesByStage
export async function resolveStoreGateOverride(
  gateOverridesForRepo: GateOverridesForRepo | undefined,
  args: {
    gate: Extract<PipelineStage['gate'], { kind: 'evidence' }>
    memberKey: string
    hostId: string
    repoId: string | null
    stageId: string
  }
): Promise<
  { ok: true; override?: PipelineGateRepoOverride } | { ok: false; result: MemberGateCheckResult }
> {
  const { gate, memberKey, hostId, repoId, stageId } = args
  const refuse = (summary: string) => ({
    ok: false as const,
    result: {
      memberKey,
      hostId,
      status: 'check-error' as const,
      summary,
      outputTail: null
    }
  })
  if (!repoId) {
    return { ok: true }
  }
  if (gate.check === 'test-fails-now' || gate.check === 'fails-at-base-passes-now') {
    return { ok: true }
  }
  const snapshotOverride = gate.repoGateOverrides?.find((candidate) => candidate.repoId === repoId)
  if (!gateOverridesForRepo) {
    return snapshotOverride
      ? refuse(
          'Per-repo pipeline gate override cannot be verified against trusted owner config; refusing to run its command.'
        )
      : { ok: true }
  }
  let storeOverride: PipelineGateRepoOverride | undefined
  try {
    const byStage = await gateOverridesForRepo(repoId)
    const candidate = byStage[stageId]
    storeOverride = candidate?.repoId === repoId ? candidate : undefined
  } catch (error) {
    return refuse(
      `Could not read trusted per-repo gate overrides: ${error instanceof Error ? error.message : String(error)}`
    )
  }
  if (
    snapshotOverride &&
    (!storeOverride || !sameRepoGateOverridePayload(snapshotOverride, storeOverride))
  ) {
    return refuse(
      'Per-repo pipeline gate override in the pipeline snapshot does not match trusted owner config; refusing to run its command.'
    )
  }
  return { ok: true, override: storeOverride }
}
export async function resolveStageEffectiveGate(
  gateOverridesForRepo: GateOverridesForRepo | undefined,
  args: {
    gate: Extract<PipelineStage['gate'], { kind: 'evidence' }>
    memberKey: string
    hostId: string
    repoId: string | null
    stageId: string
  }
): Promise<{ ok: true; gate: EffectiveGate } | { ok: false; result: MemberGateCheckResult }> {
  const storeOverride = await resolveStoreGateOverride(gateOverridesForRepo, args)
  if (!storeOverride.ok) {
    return storeOverride
  }
  const effective = resolveEffectiveGate({
    check: args.gate.check,
    command: args.gate.command,
    timeoutSeconds: args.gate.timeoutSeconds,
    repoId: args.repoId,
    override: storeOverride.override
  })
  if ('error' in effective) {
    return {
      ok: false as const,
      result: {
        memberKey: args.memberKey,
        hostId: args.hostId,
        status: 'check-error' as const,
        summary: effective.error,
        outputTail: null
      }
    }
  }
  return { ok: true as const, gate: effective.gate }
}

export async function resolvePeerEffectiveGate(
  gateOverridesForRepo: GateOverridesForRepo | undefined,
  args: { spec: PeerGateCheckSpec; repoId: string | null; memberKey: string }
): Promise<{ effective: EffectiveGate } | { result: MemberGateCheckResult }> {
  const { spec, repoId, memberKey } = args
  const effective: EffectiveGate = {
    check: spec.check,
    command: spec.command,
    timeoutSeconds: spec.timeoutSeconds
  }
  if (
    !repoId ||
    !spec.stageId ||
    !gateOverridesForRepo ||
    spec.check === 'test-fails-now' ||
    spec.check === 'fails-at-base-passes-now'
  ) {
    return { effective }
  }
  let override: PipelineGateRepoOverride | undefined
  try {
    override = (await gateOverridesForRepo(repoId))[spec.stageId]
  } catch (error) {
    return {
      result: {
        memberKey,
        hostId: LOCAL_EXECUTION_HOST_ID,
        status: 'check-error' as const,
        summary: `Could not read trusted per-repo gate overrides: ${error instanceof Error ? error.message : String(error)}`,
        outputTail: null
      }
    }
  }
  if (override?.repoId !== repoId) {
    return { effective }
  }
  const resolved = resolveEffectiveGate({
    check: spec.check,
    command: spec.command,
    timeoutSeconds: spec.timeoutSeconds,
    repoId,
    override
  })
  if ('error' in resolved) {
    return {
      result: {
        memberKey,
        hostId: LOCAL_EXECUTION_HOST_ID,
        status: 'check-error' as const,
        summary: resolved.error,
        outputTail: null
      }
    }
  }
  return { effective: resolved.gate }
}
