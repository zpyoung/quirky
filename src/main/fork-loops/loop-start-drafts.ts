import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { z } from 'zod'
import type { LoopCreateInput, LoopSnapshot } from '../../shared/fork-loops/loop-types'
import type { LoopDraftWindowTarget } from '../../shared/plugins/loop-draft-window-target'
import type {
  SessionDraftLoopResult,
  SessionLoopStartResult
} from '../../shared/plugins/session-operations'
import { operationFile, operationKey } from '../plugins/plugin-operation-file'
import type { LoopDraft } from '../plugins/plugin-reviewed-starts'
import type { PluginOperation } from '../plugins/plugin-sessions'
import { LoopStoreError } from './loop-database'

const DRAFT_LIFETIME_MS = 30 * 60_000

const startRow = z.strictObject({
  pluginKey: z.string(),
  projectKey: z.string(),
  workspaceId: z.string(),
  loopId: z.string(),
  name: z.string(),
  /** Set once the loop was created, which a loop row alone doesn't prove. */
  created: z.literal(true).optional()
})

type OpenDraft = LoopDraft & { id: string; expiresAt: number }

/** Ties a new loop to the draft it came from. */
export type LoopCreateStart = {
  loopId: string
  /** Runs once every check passed, right before the agent starts. A throw starts nothing. */
  beforeLaunch(): Promise<void>
}

export type LoopStartDraftDeps = {
  profileDirectory(): string
  create(input: LoopCreateInput, start: LoopCreateStart): Promise<LoopSnapshot>
  /** The loop as this host keeps it, or null when it has none. */
  findLoop(loopId: string): { name: string; hasIterated: boolean } | null
  /** Whether the plugin may still start work in this workspace. */
  isAllowed(draft: LoopDraft): Promise<boolean>
  /** Whether the plugin says that what the person reviewed still stands. */
  isUnchanged(draft: LoopDraft): Promise<boolean>
  now?(): number
  newId?(): string
}

function refuse(message: string): never {
  throw new LoopStoreError('loop_changed', message)
}

const keyOf = ({ pluginKey, projectKey, operationId }: PluginOperation) =>
  operationKey(pluginKey, projectKey, operationId)

/**
 * Loops that a plugin filled in and a person starts. A draft lives in memory until Start loop, then
 * a row on disk remembers it for good, so one draft never starts two agents.
 */
export class LoopStartDrafts {
  private readonly drafts = new Map<string, OpenDraft>()
  private readonly starting = new Map<string, Promise<LoopSnapshot>>()
  private rows: ReturnType<typeof operationFile<z.infer<typeof startRow>>> | null = null

  constructor(private readonly deps: LoopStartDraftDeps) {}

  /** Sends the draft to New loop. A start that was pressed once is looked up, never offered again. */
  async open(
    draft: LoopDraft,
    show: (target: LoopDraftWindowTarget) => boolean
  ): Promise<SessionDraftLoopResult['result']> {
    const key = keyOf(draft)
    if ((await this.started().get(key)) || this.starting.has(key)) {
      return 'unavailable'
    }
    const now = this.now()
    for (const [other, { expiresAt }] of this.drafts) {
      if (expiresAt <= now) {
        this.drafts.delete(other)
      }
    }
    const { worktreeId, name, prompt } = draft
    // The dialog may still be open with this draft, so opening it again must not end it.
    const id = this.drafts.get(key)?.id ?? this.newId()
    if (!show({ operationId: id, worktreeId, name, prompt })) {
      return 'unavailable'
    }
    this.drafts.set(key, { ...draft, id, expiresAt: now + DRAFT_LIFETIME_MS })
    return 'opened'
  }

  /** What became of a draft. Withdrawing one that is starting is too late, so it answers that. */
  async read(operation: PluginOperation, withdraw: boolean): Promise<SessionLoopStartResult> {
    const key = keyOf(operation)
    const row = await this.started().get(key)
    if (this.starting.has(key)) {
      return { state: 'pending' }
    }
    if (row) {
      const loop = this.deps.findLoop(row.loopId)
      return row.created || loop?.hasIterated
        ? { state: 'started', loopId: row.loopId, name: loop?.name ?? row.name }
        : { state: 'unknown' }
    }
    if (withdraw) {
      this.drafts.delete(key)
    }
    const draft = this.drafts.get(key)
    return { state: draft && this.isLive(draft) ? 'draft' : 'missing' }
  }

  /** Starts the loop of one draft. Another press while it starts gets the same loop. */
  async create(input: LoopCreateInput, draftId: string, isPaired: boolean): Promise<LoopSnapshot> {
    if (isPaired) {
      refuse('Start this loop from New loop on the computer that opened it.')
    }
    const draft = [...this.drafts.values()].find(({ id }) => id === draftId)
    if (!draft || !this.isLive(draft)) {
      refuse('This loop was already started, canceled or left too long. Check where it came from.')
    }
    const key = keyOf(draft)
    const active = this.starting.get(key)
    if (active) {
      return active
    }
    const start = this.start(key, draft, input).finally(() => this.starting.delete(key))
    this.starting.set(key, start)
    return start
  }

  private async start(
    key: string,
    draft: OpenDraft,
    input: LoopCreateInput
  ): Promise<LoopSnapshot> {
    const { pluginKey, projectKey, worktreeId: workspaceId } = draft
    const loopId = this.newId()
    const row = { pluginKey, projectKey, workspaceId, loopId, name: input.name }
    const loop = await this.deps.create(input, {
      loopId,
      beforeLaunch: async () => {
        await this.admit(key, draft, input)
        await this.consume(key, row)
      }
    })
    await this.started()
      .set(key, { ...row, created: true })
      .catch((error: unknown) => {
        console.warn('[fork-loops] could not record that a drafted loop was created', error)
      })
    return loop
  }

  private async admit(key: string, draft: OpenDraft, input: LoopCreateInput): Promise<void> {
    if (!this.isLive(draft)) {
      refuse('This loop was left open too long. Start it again from where it came from.')
    }
    if (input.worktreeId !== draft.worktreeId) {
      refuse('This loop was prepared for another workspace.')
    }
    if (!(await this.deps.isAllowed(draft))) {
      // Allowing the project again later isn't consent to what was reviewed before.
      this.drafts.delete(key)
      refuse('The plugin that prepared this loop can no longer use this project.')
    }
    if (!(await this.deps.isUnchanged(draft))) {
      this.drafts.delete(key)
      refuse('Something changed after you reviewed this loop. Preview it again.')
    }
  }

  /** From here on the draft may have started an agent, whatever happens next. */
  private async consume(key: string, row: z.infer<typeof startRow>): Promise<void> {
    try {
      await this.started().set(key, row)
    } catch (error) {
      // Nothing launched, so the draft stays usable.
      await this.started()
        .delete(key)
        .catch(() => undefined)
      console.warn('[fork-loops] could not save that a drafted loop starts', error)
      throw new LoopStoreError(
        'loop_store_read_only',
        "Quirky couldn't save this start, so nothing was started. Try again."
      )
    }
    this.drafts.delete(key)
  }

  private isLive({ expiresAt }: OpenDraft): boolean {
    return expiresAt > this.now()
  }

  private started() {
    this.rows ??= operationFile(
      join(this.deps.profileDirectory(), 'fork-loops', 'start-drafts.json'),
      startRow
    )
    return this.rows
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  private newId(): string {
    return this.deps.newId?.() ?? randomUUID()
  }
}
