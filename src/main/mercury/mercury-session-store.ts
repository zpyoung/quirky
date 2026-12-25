// Quirky's own record of the Mercury sessions it opened for one profile: which host session each
// chat maps to, the create request that made it, and every admission it submitted with the cursor
// it was last read at. It sits beside the profile's data, outside what the model can edit, holds
// no credential and no prompt text, and is never discarded when it can't be read, because an
// admission with an unknown outcome must stay visible.

import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { writeFileDurable } from '../durable-file-write'

const STORE_FILE = 'quirky-sessions.json'
const MAX_SESSIONS = 256
/** Terminal admissions kept per session for replay dedupe; unsettled ones are never dropped. */
const KEPT_TERMINAL_ADMISSIONS = 32
const MAX_PROMPTS = 64
const IDENTIFIER = z.string().min(1).max(256)

const cursorSchema = z.strictObject({
  lastSequence: z.number().int().min(0),
  replayEpoch: IDENTIFIER
})

export const MERCURY_ADMISSION_STATES = [
  /** Allocated and persisted; the submit has not been sent, or its answer was lost. */
  'submitting',
  'queued',
  'started',
  'parked',
  /** The owner holds it as unproven; only an explicit resolution settles it. */
  'unknown',
  'terminal'
] as const
export type MercuryAdmissionState = (typeof MERCURY_ADMISSION_STATES)[number]

const admissionSchema = z.strictObject({
  submissionId: IDENTIFIER,
  /** sha256 of the submitted text: a retry must resend exactly this payload. */
  textDigest: z.string().regex(/^[0-9a-f]{64}$/),
  admissionId: IDENTIFIER.nullable(),
  state: z.enum(MERCURY_ADMISSION_STATES),
  outcome: z.string().max(64).nullable(),
  /** Its receipt's owner generation, or the later owner that held nothing for a lost send. */
  authorityEpoch: z.number().int().min(0).nullable(),
  executionGeneration: z.number().int().min(0).nullable(),
  cursor: cursorSchema.nullable(),
  /** The owner the submit went out to; null until it leaves, or when it never reached a socket. */
  sentOn: z
    .strictObject({ instanceId: IDENTIFIER, authorityEpoch: z.number().int().min(0) })
    .nullable(),
  /** No answer came and nothing proves whether the owner admitted it; it is never resent. */
  unconfirmed: z.boolean(),
  cancelRequested: z.boolean(),
  updatedAt: z.number().int().min(0)
})
export type MercuryStoredAdmission = z.infer<typeof admissionSchema>

const promptSchema = z.strictObject({
  promptId: IDENTIFIER,
  kind: z.enum(['approval', 'clarification']),
  admissionId: IDENTIFIER.nullable(),
  executionGeneration: z.number().int().min(0),
  /** The owner generation that offered it: any other generation's answer is stale. */
  authorityEpoch: z.number().int().min(0),
  instanceId: IDENTIFIER
})
export type MercuryStoredPrompt = z.infer<typeof promptSchema>

const sessionSchema = z.strictObject({
  createRequestId: IDENTIFIER,
  title: z.string().max(512),
  cwd: z.string().max(4096).nullable(),
  sessionId: IDENTIFIER.nullable(),
  cursor: cursorSchema.nullable(),
  admissions: z.array(admissionSchema).max(1024),
  prompts: z.array(promptSchema).max(MAX_PROMPTS)
})
export type MercuryStoredSession = z.infer<typeof sessionSchema>

const storeSchema = z.strictObject({
  version: z.literal(1),
  sessions: z.record(IDENTIFIER, sessionSchema)
})
type StoreFile = z.infer<typeof storeSchema>

export class MercurySessionStoreUnreadableError extends Error {
  constructor() {
    super("Quirky can't read its record of this profile's Mercury sessions, so it left them alone.")
  }
}

export function mercuryTextDigest(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** A submission's record before it is sent, so a lost answer still leaves its identity. A caller
 *  that names `submissionId` keeps one identity across its own retries. */
export function newMercuryAdmission(
  text: string,
  now: number,
  submissionId = `quirky-submit-${randomUUID()}`
): MercuryStoredAdmission {
  return {
    submissionId,
    textDigest: mercuryTextDigest(text),
    admissionId: null,
    state: 'submitting',
    outcome: null,
    authorityEpoch: null,
    executionGeneration: null,
    cursor: null,
    sentOn: null,
    unconfirmed: false,
    cancelRequested: false,
    updatedAt: now
  }
}

/** One profile's session record; every write is serialized and lands atomically. */
export class MercurySessionStore {
  private state: StoreFile | null = null
  private writing: Promise<void> = Promise.resolve()

  constructor(private readonly profileRoot: string) {}

  get path(): string {
    return join(this.profileRoot, STORE_FILE)
  }

  /** Resolves once every write queued so far has landed or failed. */
  settled(): Promise<void> {
    return this.writing
  }

  async session(chatKey: string): Promise<MercuryStoredSession | null> {
    const state = await this.load()
    return state.sessions[chatKey] ?? null
  }

  async sessions(): Promise<[string, MercuryStoredSession][]> {
    return Object.entries((await this.load()).sessions)
  }

  /** The chat's record, created with a fresh create request id the first time it is asked for. A
   *  full store makes room with its oldest settled record that `release` agrees to give up. */
  async ensureSession(
    chatKey: string,
    create: { title: string; cwd: string | null },
    release: (chatKey: string) => boolean
  ): Promise<MercuryStoredSession> {
    return this.mutate((state) => {
      const existing = state.sessions[chatKey]
      if (existing) {
        return existing
      }
      dropReleasedSessions(state.sessions, release)
      if (Object.keys(state.sessions).length >= MAX_SESSIONS) {
        throw new Error('This Mercury profile already has as many sessions as Quirky tracks.')
      }
      const session: MercuryStoredSession = {
        createRequestId: `quirky-create-${randomUUID()}`,
        title: create.title,
        cwd: create.cwd,
        sessionId: null,
        cursor: null,
        admissions: [],
        prompts: []
      }
      state.sessions[chatKey] = session
      return session
    })
  }

  /** Writes the chat's whole record; the caller's in-memory copy is the authority. */
  async saveSession(chatKey: string, session: MercuryStoredSession): Promise<void> {
    const snapshot = structuredClone(session)
    trimAdmissions(snapshot)
    await this.mutate((state) => {
      if (!state.sessions[chatKey]) {
        throw new Error('Quirky has no record of this Mercury session.')
      }
      state.sessions[chatKey] = snapshot
    })
  }

  private async mutate<T>(change: (state: StoreFile) => T): Promise<T> {
    const run = this.writing.then(async () => {
      const state = await this.load()
      const draft = structuredClone(state)
      const result = change(draft)
      const parsed = storeSchema.parse(draft)
      await mkdir(this.profileRoot, { recursive: true, mode: 0o700 })
      await writeFileDurable(
        join(this.profileRoot, `.${STORE_FILE}.${randomUUID()}`),
        this.path,
        JSON.stringify(parsed),
        0o600
      )
      this.state = parsed
      return result
    })
    this.writing = run.then(
      () => {},
      () => {}
    )
    return structuredClone(await run)
  }

  private async load(): Promise<StoreFile> {
    if (this.state) {
      return this.state
    }
    let text: string
    try {
      text = await readFile(this.path, 'utf8')
    } catch (error) {
      if (isMissing(error)) {
        this.state = { version: 1, sessions: {} }
        return this.state
      }
      throw new MercurySessionStoreUnreadableError()
    }
    const parsed = storeSchema.safeParse(parseJson(text))
    if (!parsed.success) {
      throw new MercurySessionStoreUnreadableError()
    }
    this.state = parsed.data
    return this.state
  }
}

/** Admissions in the profile store at `root` that may still run or be resolved; throws when it
 *  can't be read. */
export async function countUnsettledAdmissions(root: string): Promise<number> {
  const sessions = await new MercurySessionStore(root).sessions()
  return sessions.reduce(
    (total, [, session]) => total + session.admissions.filter(isUnsettled).length,
    0
  )
}

function isUnsettled(admission: MercuryStoredAdmission): boolean {
  return admission.state !== 'terminal' && !outlivedItsOwner(admission)
}

/** A send that was never answered, whose owner is gone and left its successor nothing to resolve. */
function outlivedItsOwner(admission: MercuryStoredAdmission): boolean {
  return (
    admission.unconfirmed && admission.admissionId === null && admission.authorityEpoch !== null
  )
}

/** Whether a record still holds an admission that may run or be resolved, or an open prompt. */
export function hasUnsettledWork(session: MercuryStoredSession): boolean {
  return session.prompts.length > 0 || session.admissions.some(isUnsettled)
}

/** Frees a slot in a full store, oldest record first; never one with unsettled work. */
function dropReleasedSessions(
  sessions: StoreFile['sessions'],
  release: (chatKey: string) => boolean
): void {
  for (const [chatKey, session] of Object.entries(sessions)) {
    if (Object.keys(sessions).length < MAX_SESSIONS) {
      return
    }
    if (!hasUnsettledWork(session) && release(chatKey)) {
      delete sessions[chatKey]
    }
  }
}

export function trimAdmissions(session: MercuryStoredSession): void {
  const terminal = session.admissions.filter((admission) => admission.state === 'terminal')
  const drop = new Set(terminal.slice(0, Math.max(0, terminal.length - KEPT_TERMINAL_ADMISSIONS)))
  session.admissions = session.admissions.filter((admission) => !drop.has(admission))
  session.prompts = session.prompts.slice(-MAX_PROMPTS)
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
