import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { LanguageOverlay } from '../../shared/plugins/language-navigation'
import type {
  LanguageAnswer,
  LanguageQuestion,
  LanguageServerQuestion,
  LanguageServerReply
} from './language-question'

/** Past this a server is stuck, not slow; its waiting questions fail and the next one starts afresh. */
const STUCK_MS = 2 * 60_000
const MAX_WAITING = 32

export type LanguageServerChannel = {
  send: (question: LanguageServerQuestion) => void
  onReply: (listener: (reply: LanguageServerReply) => void) => void
  exited: Promise<void>
  kill: () => void
}

/** The readable files of the workspace. `digest` tells two listings apart without comparing them. */
export type SourceListing = { paths: string[]; digest: string }

type Job = {
  id: number
  listing: SourceListing
  overlays: LanguageOverlay[]
  question: LanguageQuestion
  settle: (answer: LanguageAnswer) => void
}

const FAILED = { status: 'unavailable', reason: 'server_failed' } as const

/** One running server. It answers one question at a time, so the rest wait here and can be dropped. */
export class LanguageServerProcess {
  private readonly waiting: Job[] = []
  private readonly directory = mkdtempSync(join(tmpdir(), 'quirky-language-'))
  private running: Job | null = null
  private stuckTimer: NodeJS.Timeout | undefined
  private sentListing = ''
  private nextId = 0
  alive = true

  constructor(
    private readonly channel: LanguageServerChannel,
    private readonly onStopped: (failed: boolean) => void
  ) {
    channel.onReply((reply) => this.receive(reply))
    void channel.exited.then(() => this.end(true))
  }

  get idle(): boolean {
    return this.running === null && this.waiting.length === 0
  }

  /** Resolves once answered or abandoned. An abandoned question's late answer is dropped. */
  ask(
    listing: SourceListing,
    overlays: LanguageOverlay[],
    question: LanguageQuestion,
    signal: AbortSignal
  ): Promise<LanguageAnswer> {
    if (!this.alive) {
      return Promise.resolve(FAILED)
    }
    if (signal.aborted) {
      return Promise.resolve({ status: 'cancelled' })
    }
    if (this.waiting.length >= MAX_WAITING) {
      return Promise.resolve({ status: 'unavailable', reason: 'busy' })
    }
    const { promise, resolve } = Promise.withResolvers<LanguageAnswer>()
    const abandon = () => {
      const index = this.waiting.indexOf(job)
      if (index === -1) {
        this.interrupt(job)
      } else {
        this.waiting.splice(index, 1)
      }
      job.settle({ status: 'cancelled' })
    }
    const job: Job = {
      id: ++this.nextId,
      listing,
      overlays,
      question,
      settle: (answer) => {
        signal.removeEventListener('abort', abandon)
        resolve(answer)
      }
    }
    signal.addEventListener('abort', abandon, { once: true })
    this.waiting.push(job)
    this.advance()
    return promise
  }

  stop(): void {
    this.end(false)
  }

  private cancelPath({ id }: Job): string {
    return join(this.directory, String(id))
  }

  private interrupt(job: Job): void {
    if (this.alive && this.running === job) {
      try {
        writeFileSync(this.cancelPath(job), '')
      } catch {
        // The answer is dropped either way; the server only finishes work nobody needs.
      }
    }
  }

  private advance(): void {
    if (this.running || !this.alive) {
      return
    }
    const job = this.waiting.shift()
    if (!job) {
      return
    }
    this.running = job
    const { id, listing, overlays, question } = job
    const relisted = listing.digest !== this.sentListing
    this.sentListing = listing.digest
    this.stuckTimer = setTimeout(() => this.end(true), STUCK_MS)
    this.stuckTimer.unref()
    this.channel.send({
      type: 'question',
      id,
      ...(relisted ? { sources: listing.paths } : {}),
      overlays,
      question,
      cancelPath: this.cancelPath(job)
    })
  }

  private receive({ id, answer }: LanguageServerReply): void {
    const job = this.running
    if (job?.id !== id) {
      return
    }
    clearTimeout(this.stuckTimer)
    this.running = null
    rmSync(this.cancelPath(job), { force: true })
    job.settle(answer)
    if (answer.status === 'unavailable' && answer.reason === 'server_failed') {
      // Whatever broke may have left its programs half built.
      this.end(true)
      return
    }
    this.advance()
  }

  private end(failed: boolean): void {
    if (!this.alive) {
      return
    }
    this.alive = false
    clearTimeout(this.stuckTimer)
    this.channel.kill()
    rmSync(this.directory, { recursive: true, force: true })
    for (const job of [this.running, ...this.waiting.splice(0)]) {
      job?.settle(FAILED)
    }
    this.running = null
    this.onStopped(failed)
  }
}
