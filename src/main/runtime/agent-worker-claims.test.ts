import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  AgentWorkerClaimRefused,
  AgentWorkerClaims,
  workerLaunchProofHash
} from './agent-worker-claims'

// caller keys as the host derives them: the desktop's bot session locally, a device when paired
const BOT = 'avatar:bot-session-lead'
const OTHER_BOT = 'avatar:bot-session-other'
const PAIRED_A = 'paired:device-a'
const PAIRED_B = 'paired:device-b'
const SESSION = { kind: 'structured', sessionId: 'session-worker' } as const
const PROOF = {
  runtimeFence: 3,
  ptyId: null,
  incarnationId: null,
  worktreeId: null,
  agentSeen: false
}
// an in-process avatar session claims as itself; a paired device must present its launch's proof
const LOCAL = { launchProof: null, requireBound: false }
const SECRET_A = 'secret-of-bot-a-on-the-desktop-0000000000'
const SECRET_B = 'secret-of-bot-b-on-the-desktop-1111111111'
const paired = (launchProof: string | null) => ({ launchProof, requireBound: true })
const FIX_1 = { assignmentId: 'basg_fix', attempt: 1 }
const FIX_2 = { assignmentId: 'basg_fix', attempt: 2 }

let root: string
let now: number
let claims: AgentWorkerClaims

function refusal(work: () => unknown): string {
  try {
    work()
  } catch (error) {
    if (error instanceof AgentWorkerClaimRefused) {
      return error.reason
    }
    throw error
  }
  throw new Error('expected a refusal')
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'quirky-worker-claims-'))
  now = 1_000_000
  claims = new AgentWorkerClaims(join(root, 'claims.json'), () => now)
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('worker claims on the execution host', () => {
  it('refuses to claim a real session the caller never launched', () => {
    claims.noteLaunch(BOT, { kind: 'structured', sessionId: 'session-users-own-chat' }, null)
    expect(refusal(() => claims.claim(OTHER_BOT, SESSION, FIX_1, PROOF, LOCAL))).toBe(
      'not-launched-by-caller'
    )
    expect(
      refusal(() =>
        claims.claim(
          BOT,
          { kind: 'structured', sessionId: 'session-never-launched' },
          FIX_1,
          PROOF,
          LOCAL
        )
      )
    ).toBe('not-launched-by-caller')
  })

  it('lets only the launching caller claim, and only that caller use the claim', () => {
    claims.noteLaunch(PAIRED_A, SESSION, workerLaunchProofHash(SECRET_A))
    // the right proof from another device still isn't the launching caller
    expect(refusal(() => claims.claim(PAIRED_B, SESSION, FIX_1, PROOF, paired(SECRET_A)))).toBe(
      'not-launched-by-caller'
    )
    const token = claims.claim(PAIRED_A, SESSION, FIX_1, PROOF, paired(SECRET_A))
    expect(claims.authorize(PAIRED_A, token, FIX_1)).toMatchObject({
      sessionId: 'session-worker',
      runtimeFence: 3
    })
    expect(refusal(() => claims.authorize(PAIRED_B, token, FIX_1))).toBe('wrong-caller')
    expect(refusal(() => claims.authorize(PAIRED_A, 'forged-token-forged-token', FIX_1))).toBe(
      'unknown-claim'
    )
  })

  it('binds a claim to its attempt: a retry takes it over and the old attempt is refused', () => {
    claims.noteLaunch(BOT, SESSION, null)
    const first = claims.claim(BOT, SESSION, FIX_1, PROOF, LOCAL)
    expect(refusal(() => claims.authorize(BOT, first, FIX_2))).toBe('stale-attempt')
    claims.noteLaunch(BOT, SESSION, null)
    const second = claims.claim(BOT, SESSION, FIX_2, PROOF, LOCAL)
    expect(refusal(() => claims.authorize(BOT, first, FIX_1))).toBe('retired')
    expect(claims.authorize(BOT, second, FIX_2).attempt).toBe(2)
    // an older attempt can't take the worker back
    claims.noteLaunch(BOT, SESSION, null)
    expect(refusal(() => claims.claim(BOT, SESSION, FIX_1, PROOF, LOCAL))).toBe('claimed-elsewhere')
  })

  it('refuses a second assignment claiming a worker another one holds', () => {
    claims.noteLaunch(BOT, SESSION, null)
    claims.claim(BOT, SESSION, FIX_1, PROOF, LOCAL)
    claims.noteLaunch(BOT, SESSION, null)
    expect(
      refusal(() =>
        claims.claim(BOT, SESSION, { assignmentId: 'basg_other', attempt: 1 }, PROOF, LOCAL)
      )
    ).toBe('claimed-elsewhere')
  })

  it('keeps claims across a restart, but never a launch, and closes the claim window', () => {
    claims.noteLaunch(BOT, SESSION, null)
    const token = claims.claim(BOT, SESSION, FIX_1, PROOF, LOCAL)
    claims.noteLaunch(BOT, { kind: 'structured', sessionId: 'session-late' }, null)
    const restarted = new AgentWorkerClaims(join(root, 'claims.json'), () => now)
    expect(restarted.authorize(BOT, token, FIX_1).sessionId).toBe('session-worker')
    expect(
      refusal(() =>
        restarted.claim(BOT, { kind: 'structured', sessionId: 'session-late' }, FIX_1, PROOF, LOCAL)
      )
    ).toBe('not-launched-by-caller')
    restarted.noteLaunch(BOT, { kind: 'structured', sessionId: 'session-slow' }, null)
    now += 11 * 60_000
    expect(
      refusal(() =>
        restarted.claim(BOT, { kind: 'structured', sessionId: 'session-slow' }, FIX_1, PROOF, LOCAL)
      )
    ).toBe('not-launched-by-caller')
  })

  it('never authorizes a retired claim again', () => {
    claims.noteLaunch(BOT, SESSION, null)
    const token = claims.claim(BOT, SESSION, FIX_1, PROOF, LOCAL)
    claims.retire(claims.authorize(BOT, token, FIX_1))
    expect(refusal(() => claims.authorize(BOT, token, FIX_1))).toBe('retired')
  })

  it('tells two bots on one paired desktop apart by the proof each launch was bound to', () => {
    expect(claims.noteLaunch(PAIRED_A, SESSION, workerLaunchProofHash(SECRET_A))).toBe(true)
    expect(refusal(() => claims.claim(PAIRED_A, SESSION, FIX_1, PROOF, paired(SECRET_B)))).toBe(
      'launch-proof-mismatch'
    )
    expect(refusal(() => claims.claim(PAIRED_A, SESSION, FIX_1, PROOF, paired(null)))).toBe(
      'launch-proof-mismatch'
    )
    // a refused claim spends nothing: the bot that launched it still claims it
    const token = claims.claim(PAIRED_A, SESSION, FIX_1, PROOF, paired(SECRET_A))
    expect(claims.authorize(PAIRED_A, token, FIX_1).sessionId).toBe('session-worker')
  })

  it('never rebinds a launch to another proof on a replay', () => {
    expect(claims.noteLaunch(PAIRED_A, SESSION, workerLaunchProofHash(SECRET_A))).toBe(true)
    expect(claims.noteLaunch(PAIRED_A, SESSION, workerLaunchProofHash(SECRET_B))).toBe(false)
    expect(claims.noteLaunch(PAIRED_A, SESSION, null)).toBe(false)
    expect(refusal(() => claims.claim(PAIRED_A, SESSION, FIX_1, PROOF, paired(SECRET_B)))).toBe(
      'launch-proof-mismatch'
    )
    expect(claims.claim(PAIRED_A, SESSION, FIX_1, PROOF, paired(SECRET_A))).toBeTruthy()
  })

  it('refuses a paired device an unbound launch, its own included, with or without a proof', () => {
    expect(claims.noteLaunch(PAIRED_A, SESSION, null)).toBe(false)
    expect(refusal(() => claims.claim(PAIRED_A, SESSION, FIX_1, PROOF, paired(null)))).toBe(
      'launch-unbound'
    )
    expect(refusal(() => claims.claim(PAIRED_A, SESSION, FIX_1, PROOF, paired(SECRET_A)))).toBe(
      'launch-unbound'
    )
    // the host's own avatar session is told apart by the host, so its unbound launch is claimable
    claims.noteLaunch(BOT, { kind: 'structured', sessionId: 'session-local' }, null)
    expect(
      claims.claim(BOT, { kind: 'structured', sessionId: 'session-local' }, FIX_1, PROOF, LOCAL)
    ).toBeTruthy()
  })
})
