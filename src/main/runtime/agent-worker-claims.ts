import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { z } from 'zod'
import { writeDurableSecureJsonFile } from '../../shared/secure-file'
import { isTuiAgent } from '../../shared/tui-agent-config'
import type { TuiAgent } from '../../shared/tui-agent'

/** A launch is claimable only briefly, by the caller that made it, before anything can reuse it. */
const LAUNCH_CLAIM_WINDOW_MS = 10 * 60_000
const RETIRED_RETENTION_MS = 30 * 24 * 60 * 60_000

/** One worker launch this host ran, as `agent.launch` returned it, keyed by who asked. */
export type AgentWorkerLaunch =
  | { kind: 'structured'; sessionId: string }
  | {
      kind: 'terminal'
      launchHandle: string
      paneKey: string | null
      worktreeId: string
      /** The TUI agent the pane's launch line runs, when the launch named one. */
      agent: TuiAgent | null
    }

const claimSchema = z.object({
  tokenHash: z.string(),
  callerKey: z.string(),
  assignmentId: z.string(),
  attempt: z.number().int().min(1),
  kind: z.enum(['structured', 'terminal']),
  sessionId: z.string().nullable(),
  /** The session lease generation the worker held when claimed. */
  runtimeFence: z.number().nullable(),
  ptyId: z.string().nullable(),
  /** The PTY execution the worker ran in when claimed; a respawn is another process. */
  incarnationId: z.string().nullable(),
  worktreeId: z.string().nullable(),
  /** A terminal worker's agent; once seen in front of its pane, the bare shell means it exited. */
  agent: z
    .custom<TuiAgent>((value) => isTuiAgent(value))
    .nullable()
    .default(null),
  agentSeen: z.boolean().default(false),
  state: z.enum(['active', 'retired']),
  claimedAt: z.number(),
  retiredAt: z.number().nullable()
})
export type AgentWorkerClaim = z.infer<typeof claimSchema>

export type AgentWorkerClaimRefusal =
  | 'not-launched-by-caller'
  | 'claimed-elsewhere'
  | 'unproven'
  | 'unknown-claim'
  | 'wrong-caller'
  | 'retired'
  | 'stale-attempt'
  | 'launch-unbound'
  | 'launch-proof-mismatch'

export class AgentWorkerClaimRefused extends Error {
  constructor(readonly reason: AgentWorkerClaimRefusal) {
    super(reason)
  }
}

function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

/** The hash a launch's `workerOrigin` commits to for this proof. */
export function workerLaunchProofHash(proof: string): string {
  return hashToken(proof)
}

function proofMatches(proof: string | null, proofHash: string): boolean {
  if (proof === null) {
    return false
  }
  const presented = Buffer.from(hashToken(proof), 'hex')
  const expected = Buffer.from(proofHash, 'hex')
  return presented.length === expected.length && timingSafeEqual(presented, expected)
}

/**
 * What a claim presents besides its caller: the launch proof, and whether this caller must have
 * one. A caller the host can tell apart only as a device, not as the session behind it, must.
 */
export type AgentWorkerClaimPresentation = { launchProof: string | null; requireBound: boolean }

/** Which launch a claim asks for: the session id, or the terminal handle `agent.launch` returned. */
export type AgentWorkerLaunchRef =
  | { kind: 'structured'; sessionId: string }
  | { kind: 'terminal'; launchHandle: string }

function launchKey(launch: AgentWorkerLaunchRef): string {
  return launch.kind === 'structured' ? `s:${launch.sessionId}` : `t:${launch.launchHandle}`
}

/**
 * The execution host's own record of which caller launched which worker, and the opaque claims
 * that alone authorize reading or stopping one. A claim names the assignment attempt it serves and
 * pins the exact process (session lease generation, or PTY incarnation) proven when it was made;
 * nothing a caller sends later can widen it to another session, pane or process.
 */
export class AgentWorkerClaims {
  private readonly launches = new Map<
    string,
    { callerKey: string; at: number; agent: TuiAgent | null; proofHash: string | null }
  >()
  private claims: AgentWorkerClaim[] | null = null

  constructor(
    private readonly file: string | null,
    private readonly now: () => number = Date.now
  ) {}

  /**
   * Called by `agent.launch` on this host for every worker it started. The first record of a
   * launch stands: a replay of it, by anyone, never rebinds it to another proof. True when the
   * launch is bound to `proofHash`, so the caller may be told its origin was recorded.
   */
  noteLaunch(callerKey: string, launch: AgentWorkerLaunch, proofHash: string | null): boolean {
    const at = this.now()
    for (const [key, seen] of this.launches) {
      if (at - seen.at > LAUNCH_CLAIM_WINDOW_MS) {
        this.launches.delete(key)
      }
    }
    const existing = this.launches.get(launchKey(launch))
    if (existing !== undefined) {
      return proofHash !== null && existing.proofHash === proofHash
    }
    this.launches.set(launchKey(launch), {
      callerKey,
      at,
      agent: launch.kind === 'terminal' ? launch.agent : null,
      proofHash
    })
    return proofHash !== null
  }

  /**
   * Claims a worker for one assignment attempt: only the caller that launched it, only within the
   * window, only with the proof its launch was bound to, and only once proven to be the process
   * now running. A later attempt of the same assignment by the same caller takes the claim over;
   * anyone else is refused.
   */
  claim(
    callerKey: string,
    launch: AgentWorkerLaunchRef,
    owner: { assignmentId: string; attempt: number },
    proof: Pick<
      AgentWorkerClaim,
      'runtimeFence' | 'ptyId' | 'incarnationId' | 'worktreeId' | 'agentSeen'
    >,
    presented: AgentWorkerClaimPresentation
  ): string {
    this.assertClaimable(callerKey, launch, presented)
    const seen = this.launches.get(launchKey(launch))
    if (seen === undefined) {
      throw new AgentWorkerClaimRefused('not-launched-by-caller')
    }
    const same = (claim: AgentWorkerClaim): boolean =>
      claim.state === 'active' &&
      (launch.kind === 'structured'
        ? claim.sessionId === launch.sessionId
        : claim.ptyId !== null && claim.ptyId === proof.ptyId)
    const holders = this.all().filter(same)
    if (
      holders.some(
        (claim) =>
          claim.callerKey !== callerKey ||
          claim.assignmentId !== owner.assignmentId ||
          claim.attempt > owner.attempt
      )
    ) {
      throw new AgentWorkerClaimRefused('claimed-elsewhere')
    }
    const token = randomBytes(32).toString('base64url')
    const at = this.now()
    const next = this.all().map((claim) =>
      same(claim) ? { ...claim, state: 'retired' as const, retiredAt: at } : claim
    )
    next.push({
      tokenHash: hashToken(token),
      callerKey,
      assignmentId: owner.assignmentId,
      attempt: owner.attempt,
      kind: launch.kind,
      sessionId: launch.kind === 'structured' ? launch.sessionId : null,
      ...proof,
      agent: seen.agent,
      state: 'active',
      claimedAt: at,
      retiredAt: null
    })
    this.save(next)
    this.launches.delete(launchKey(launch))
    return token
  }

  /**
   * Refuses a claim that isn't this caller's to make, before anything about the process is read:
   * a launch someone else made or one past its window, a bound launch without its proof, and an
   * unbound launch from a caller that must bind.
   */
  assertClaimable(
    callerKey: string,
    launch: AgentWorkerLaunchRef,
    presented: AgentWorkerClaimPresentation
  ): void {
    const seen = this.launches.get(launchKey(launch))
    if (
      seen === undefined ||
      seen.callerKey !== callerKey ||
      this.now() - seen.at > LAUNCH_CLAIM_WINDOW_MS
    ) {
      throw new AgentWorkerClaimRefused('not-launched-by-caller')
    }
    if (seen.proofHash !== null) {
      if (!proofMatches(presented.launchProof, seen.proofHash)) {
        throw new AgentWorkerClaimRefused('launch-proof-mismatch')
      }
    } else if (presented.requireBound || presented.launchProof !== null) {
      throw new AgentWorkerClaimRefused('launch-unbound')
    }
  }

  /** The active claim behind `token`, for exactly this caller and assignment attempt. */
  authorize(
    callerKey: string,
    token: string,
    owner: { assignmentId: string; attempt: number }
  ): AgentWorkerClaim {
    const claim = this.all().find((entry) => entry.tokenHash === hashToken(token))
    if (claim === undefined) {
      throw new AgentWorkerClaimRefused('unknown-claim')
    }
    if (claim.callerKey !== callerKey) {
      throw new AgentWorkerClaimRefused('wrong-caller')
    }
    if (claim.state === 'retired') {
      throw new AgentWorkerClaimRefused('retired')
    }
    if (claim.assignmentId !== owner.assignmentId || claim.attempt !== owner.attempt) {
      throw new AgentWorkerClaimRefused('stale-attempt')
    }
    return claim
  }

  /** The TUI agent a still-claimable launch runs, null when it named none or isn't claimable. */
  launchedAgent(launch: AgentWorkerLaunchRef): TuiAgent | null {
    return this.launches.get(launchKey(launch))?.agent ?? null
  }

  /** Records that the claimed pane once ran its agent in front, so a later bare shell is its exit. */
  noteAgentSeen(claim: AgentWorkerClaim): void {
    this.save(
      this.all().map((entry) =>
        entry.tokenHash === claim.tokenHash ? { ...entry, agentSeen: true } : entry
      )
    )
  }

  /** Ends a claim once its worker is stopped or proven gone; it never authorizes anything again. */
  retire(claim: AgentWorkerClaim): void {
    const at = this.now()
    this.save(
      this.all().map((entry) =>
        entry.tokenHash === claim.tokenHash ? { ...entry, state: 'retired', retiredAt: at } : entry
      )
    )
  }

  private all(): AgentWorkerClaim[] {
    if (this.claims === null) {
      this.claims = this.load()
    }
    return this.claims
  }

  private load(): AgentWorkerClaim[] {
    if (this.file === null) {
      return []
    }
    try {
      const parsed = z.array(claimSchema).safeParse(JSON.parse(readFileSync(this.file, 'utf8')))
      return parsed.success ? parsed.data : []
    } catch {
      return []
    }
  }

  private save(claims: AgentWorkerClaim[]): void {
    const at = this.now()
    this.claims = claims.filter(
      (claim) => claim.retiredAt === null || at - claim.retiredAt < RETIRED_RETENTION_MS
    )
    if (this.file !== null) {
      writeDurableSecureJsonFile(this.file, this.claims)
    }
  }
}
