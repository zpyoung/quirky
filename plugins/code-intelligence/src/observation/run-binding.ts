import { isTrajectoryIdentifier } from '@quirky/plugin-sdk/trajectory'
import { z } from 'zod'
import { digestOf } from '../content-digest'
import { THIS_HOST } from '../refresh/index-request'
import { indexView } from '../refresh/index-view'

export const identifier = z.string().refine(isTrajectoryIdentifier)

/** The one test run an approval covers. An export has to name the same values itself. */
export const runBinding = z.strictObject({
  workspaceId: indexView.workspaceId,
  /** `service.name` of the program that recorded the spans. */
  source: identifier,
  environment: identifier,
  run: identifier,
  /** A commit, or the manifest digest of a folder or of a checkout with changes. */
  build: z
    .strictObject({
      kind: z.enum(['commit', 'manifest']),
      digest: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)
    })
    .refine(({ kind, digest }) => kind === 'commit' || digest.length === 64),
  /** Key of a workstream member, when the run belongs to one. */
  member: identifier.nullable().default(null)
})
export type RunBinding = z.output<typeof runBinding>

export function bindingDigest(projectKey: string, binding: RunBinding): string {
  const { workspaceId, source, environment, run, build, member } = binding
  return digestOf([
    'run',
    THIS_HOST,
    projectKey,
    workspaceId,
    source,
    environment,
    run,
    build.kind,
    build.digest,
    member
  ])
}

/** The same for every delivery of one span, and different in any other run or project. */
export function spanIdentity(binding: string, traceId: string, spanId: string): string {
  return digestOf(['span', binding, traceId.toLowerCase(), spanId.toLowerCase()])
}

export type ObservedName =
  | 'operation'
  | 'step'
  | 'file'
  | 'symbol'
  | 'stream'
  | 'trace'
  | 'step_manifest'
  | 'source_map'

/**
 * Stands for a value the recorded program chose, which could be a secret. Compare it with the same
 * digest of a name you already know.
 */
export function observedName(projectKey: string, kind: ObservedName, value: string): string {
  return digestOf([kind, THIS_HOST, projectKey, value])
}
