import { z } from 'zod'
import type { AvatarTarget, AvatarTargetKind } from './avatar-types'

export type AvatarVerbEffect = 'read' | 'mutate'

/** `core` verbs are listed in the avatar tool's schema; every other verb is found with `verbs.find`. */
export type AvatarVerbTier = 'core' | 'found'

/**
 * `scoped` verbs hold when their target is out of the turn's scope or unknown; `free` verbs are
 * housekeeping writes that skip those checks.
 */
export type AvatarVerbAuthority = 'scoped' | 'free'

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
  /** The RPC method this call runs: the only one for a plain verb, the route chosen for an intent verb. */
  method: string
  params: unknown
  /** What you would approve, comparable across two `prepare` calls to catch a request that changed. */
  requestDigest: string
  target: AvatarTarget | null
  /** Why the built params are refused, or null. */
  refusal: string | null
  stopsWork: boolean
  /** This call is destructive: the verb's `destructive` flag evaluated on its params. */
  destructive: boolean
  /** This call starts work: the verb's `startsWork` flag evaluated on its params and route. */
  startsWork: boolean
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
  /** For an RPC verb, true when any call may start work; the prepared call says whether this one does. */
  startsWork?: true
  /** A read whose result Quirky records as an `AvatarCheck`, so claims about it can carry a chip. */
  checkable?: true
  /** Absent means `found`. */
  tier?: AvatarVerbTier
  /** Extra words `verbs.find` matches besides the name and summary. */
  keywords?: readonly string[]
}

/** A verb that runs one RPC method, locally or on a paired host. */
export type AvatarRpcVerb<N extends string = string> = AvatarVerbCommon<N> & {
  binding: 'rpc'
  tier: AvatarVerbTier
  keywords: readonly string[]
  /** The only method of a plain verb; the first of `methods` for an intent verb. */
  method: string
  /** Every method this verb may run. */
  methods: readonly string[]
  /** Some call may be destructive; the gate adds its `destructive` reason whatever the method's classification. */
  destructive: boolean
  authority: AvatarVerbAuthority
  args: z.ZodType
  prepare(
    rawArgs: unknown,
    hostId: string
  ): { ok: true; call: PreparedAvatarCall } | { ok: false; error: z.ZodError }
}

/** A verb the avatar host handles itself. It maps to no RPC method and never crosses a socket. */
export type AvatarInHostVerb<N extends string = string> = AvatarVerbCommon<N> & {
  binding: 'in-host'
  tier: AvatarVerbTier
  keywords: readonly string[]
  authority: AvatarVerbAuthority
  method: null
  args: z.ZodType
}

export type AvatarVerb<N extends string = string> = AvatarRpcVerb<N> | AvatarInHostVerb<N>

type RpcVerbSpecBase<N extends string, A, P> = Omit<AvatarVerbCommon<N>, 'startsWork'> & {
  args: z.ZodType<A>
  requestDigest?: (params: P) => string
  /** `true` for every call, or a test of one call's params. */
  destructive?: true | ((params: P) => boolean)
  /** `true` for every call, or a test of one call's params and the method it routes to. */
  startsWork?: true | ((params: P, method: string) => boolean)
  authority?: AvatarVerbAuthority
  stopsWork?: true | ((params: P) => boolean)
  target?: (args: A, hostId: string) => AvatarTarget | null
  constrain?: (params: P) => string | null
  irreversible?: (params: P, targetState: AvatarTargetState) => boolean
  scopeChange?: (params: P, targetState: AvatarTargetState) => boolean
  shellCommands?: (params: P) => string[]
  prompts?: (params: P) => string[]
  uncapped?: (params: P) => boolean
}

type RpcVerbSpec<N extends string, A, P> = RpcVerbSpecBase<N, A, P> &
  (
    | {
        method: string
        toParams: (args: A) => P
        methods?: undefined
        routes?: undefined
      }
    | {
        /** Chooses the method from the args; it must return one of `methods`. */
        routes: (args: A) => { method: string; params: P }
        methods: readonly [string, ...string[]]
        method?: undefined
        toParams?: undefined
      }
  )

/**
 * The digest of a request when its verb gives none: the method and params as canonical JSON, with
 * keys sorted and undefined values dropped. Shared code has no hash, and the string itself is
 * stable and comparable.
 */
export function defaultRequestDigest(method: string, params: unknown): string {
  return canonicalJson({ method, params })
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item) ?? 'null').join(',')}]`
  }
  if (typeof value === 'object' && value !== null) {
    // Object.keys returns a fresh array; mobile's Hermes has no toSorted
    const entries = Object.keys(value)
      .sort()
      .flatMap((key) => {
        const encoded = canonicalJson(Reflect.get(value, key))
        return encoded === undefined ? [] : [`${JSON.stringify(key)}:${encoded}`]
      })
    return `{${entries.join(',')}}`
  }
  return JSON.stringify(value)
}

function routing<A, P>(
  spec:
    | { method: string; toParams: (args: A) => P; routes?: undefined; methods?: undefined }
    | {
        routes: (args: A) => { method: string; params: P }
        methods: readonly [string, ...string[]]
      }
): {
  route: (args: A) => { method: string; params: P }
  declaredMethods: readonly [string, ...string[]]
} {
  if (spec.routes !== undefined) {
    return { route: spec.routes, declaredMethods: spec.methods }
  }
  const { method, toParams } = spec
  return {
    route: (args) => ({ method, params: toParams(args) }),
    declaredMethods: [method]
  }
}

export function rpcVerb<const N extends string, A, P>(
  spec: RpcVerbSpec<N, A, P>
): AvatarRpcVerb<N> {
  const {
    toParams: _toParams,
    routes: _routes,
    methods: _methods,
    method: _method,
    requestDigest,
    destructive,
    authority,
    tier,
    keywords,
    startsWork,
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
  const { route, declaredMethods } = routing(spec)
  return {
    ...meta,
    ...(startsWork === undefined ? {} : { startsWork: true as const }),
    binding: 'rpc',
    tier: tier ?? 'found',
    keywords: keywords ?? [],
    method: declaredMethods[0],
    methods: declaredMethods,
    destructive: destructive !== undefined,
    authority: authority ?? 'scoped',
    prepare(rawArgs, hostId) {
      const parsed = spec.args.safeParse(rawArgs)
      if (!parsed.success) {
        return { ok: false, error: parsed.error }
      }
      const routed = route(parsed.data)
      if (!declaredMethods.includes(routed.method)) {
        return {
          ok: false,
          error: new z.ZodError([
            {
              code: 'custom',
              path: ['method'],
              message: `${spec.name} cannot route to ${routed.method}`,
              input: routed.method
            }
          ])
        }
      }
      const { params } = routed
      return {
        ok: true,
        call: {
          method: routed.method,
          params,
          requestDigest: requestDigest?.(params) ?? defaultRequestDigest(routed.method, params),
          target: target?.(parsed.data, hostId) ?? null,
          refusal: constrain?.(params) ?? null,
          stopsWork: stopsWork === true || (typeof stopsWork === 'function' && stopsWork(params)),
          destructive:
            destructive === true || (typeof destructive === 'function' && destructive(params)),
          startsWork:
            startsWork === true ||
            (typeof startsWork === 'function' && startsWork(params, routed.method)),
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
  spec: AvatarVerbCommon<N> & { args: z.ZodType; authority?: AvatarVerbAuthority }
): AvatarInHostVerb<N> {
  return {
    ...spec,
    binding: 'in-host',
    tier: spec.tier ?? 'found',
    keywords: spec.keywords ?? [],
    authority: spec.authority ?? 'scoped',
    method: null
  }
}

export function targetOf(
  kind: AvatarTargetKind,
  id: string,
  hostId: string,
  repoId: string | null = null
): AvatarTarget {
  return { kind, id, hostId, repoId }
}
