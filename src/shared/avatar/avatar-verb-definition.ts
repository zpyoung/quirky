import type { z } from 'zod'
import type { AvatarTarget, AvatarTargetKind } from './avatar-types'

export type AvatarVerbEffect = 'read' | 'mutate'

/**
 * What the gate learned about a mutation's target from the owner host before deciding. Absent
 * facts are unknown, and every check that needs one fails closed.
 */
export type AvatarTargetState = {
  /** Commits on the target's branch that its upstream doesn't have; the base isn't compared. */
  unmergedCommitCount?: number | null
  /** The call would replace an objective the target already has. */
  replacesExistingObjective?: boolean
}

/** Everything the gate needs from one parsed call, computed from the verb's own args. */
export type PreparedAvatarCall = {
  params: unknown
  target: AvatarTarget | null
  /** Why the built params are refused, or null. */
  refusal: string | null
  stopsWork: boolean
  /** Every command string the call would make Quirky run, verbatim. */
  shellCommands: string[]
  /** Every prompt the call would hand an agent, verbatim. */
  prompts: string[]
  irreversible: (targetState: AvatarTargetState) => boolean
  scopeChange: (targetState: AvatarTargetState) => boolean
  /** The call starts a loop with no iteration cap, so it never reaches the cap that stops it for you. */
  uncapped: boolean
}

export type AvatarVerbCommon<N extends string> = {
  name: N
  /** The matching CLI command's `quirky agent-context` summary, where one exists. */
  summary: string
  effect: AvatarVerbEffect
  startsWork?: true
  /** A read whose result Quirky records as an `AvatarCheck`, so claims about it can carry a chip. */
  checkable?: true
}

/** A verb that runs one RPC method, locally or on a paired host. */
export type AvatarRpcVerb<N extends string = string> = AvatarVerbCommon<N> & {
  binding: 'rpc'
  method: string
  args: z.ZodType
  prepare(
    rawArgs: unknown,
    hostId: string
  ): { ok: true; call: PreparedAvatarCall } | { ok: false; error: z.ZodError }
}

/** A verb the avatar host handles itself. It maps to no RPC method and never crosses a socket. */
export type AvatarInHostVerb<N extends string = string> = AvatarVerbCommon<N> & {
  binding: 'in-host'
  method: null
  args: z.ZodType
}

export type AvatarVerb<N extends string = string> = AvatarRpcVerb<N> | AvatarInHostVerb<N>

type RpcVerbSpec<N extends string, A, P> = AvatarVerbCommon<N> & {
  method: string
  args: z.ZodType<A>
  toParams: (args: A) => P
  stopsWork?: true | ((params: P) => boolean)
  target?: (args: A, hostId: string) => AvatarTarget | null
  constrain?: (params: P) => string | null
  irreversible?: (params: P, targetState: AvatarTargetState) => boolean
  scopeChange?: (params: P, targetState: AvatarTargetState) => boolean
  shellCommands?: (params: P) => string[]
  prompts?: (params: P) => string[]
  uncapped?: (params: P) => boolean
}

export function rpcVerb<const N extends string, A, P>(
  spec: RpcVerbSpec<N, A, P>
): AvatarRpcVerb<N> {
  const {
    toParams,
    stopsWork,
    target,
    constrain,
    irreversible,
    scopeChange,
    shellCommands,
    prompts,
    uncapped,
    ...meta
  } = spec
  return {
    ...meta,
    binding: 'rpc',
    prepare(rawArgs, hostId) {
      const parsed = spec.args.safeParse(rawArgs)
      if (!parsed.success) {
        return { ok: false, error: parsed.error }
      }
      const params = toParams(parsed.data)
      return {
        ok: true,
        call: {
          params,
          target: target?.(parsed.data, hostId) ?? null,
          refusal: constrain?.(params) ?? null,
          stopsWork: stopsWork === true || (typeof stopsWork === 'function' && stopsWork(params)),
          shellCommands: shellCommands?.(params) ?? [],
          prompts: prompts?.(params) ?? [],
          irreversible: (state) => irreversible?.(params, state) ?? false,
          scopeChange: (state) => scopeChange?.(params, state) ?? false,
          uncapped: uncapped?.(params) ?? false
        }
      }
    }
  }
}

export function inHostVerb<const N extends string>(
  spec: AvatarVerbCommon<N> & { args: z.ZodType }
): AvatarInHostVerb<N> {
  return { ...spec, binding: 'in-host', method: null }
}

export function targetOf(
  kind: AvatarTargetKind,
  id: string,
  hostId: string,
  repoId: string | null = null
): AvatarTarget {
  return { kind, id, hostId, repoId }
}
