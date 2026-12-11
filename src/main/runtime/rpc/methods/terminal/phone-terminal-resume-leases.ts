import { randomUUID } from 'node:crypto'
import { RECENT_PTY_OUTPUT_LIMIT, RecentPtyOutputBuffer } from '../../../recent-pty-output-buffer'
import {
  EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE,
  scanTerminalReplyQuerySequences
} from '../../../../../shared/terminal-reply-query-scan'
import type { TerminalOutputMeta } from '../../terminal-output-frame-chunks'

const RESUME_TTL_MS = 120_000
const MAX_RETIRED_LEASES_PER_DEVICE = 8
const MAX_RETIRED_LEASES = 128
const MAX_RESUME_POINTS = 4_096

type Grid = { cols: number; rows: number }
export type PhoneTerminalBinding = { ptyId: string; processIncarnation: string; generation: number }
export type PhoneTerminalResumeRequest = { token: string; seq: number }

type ResumeSource = {
  sequence: () => number
  grid: () => Grid | null | undefined
  onOutput: (receive: (data: string, meta?: TerminalOutputMeta) => void) => () => void
  onResize: (f: () => void) => () => void
}

function sameGrid(a: Grid | null | undefined, b: Grid | null | undefined): boolean {
  return !!a && !!b && a.cols === b.cols && a.rows === b.rows
}

class PhoneTerminalPublication {
  private readonly stopOutput: () => void
  private readonly stopResize: () => void
  private grid: Grid | null | undefined
  private text = new RecentPtyOutputBuffer()
  private queryScan = EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE
  private end: number
  private length = 0
  private lastCwd: string | undefined
  private lastCwdSeq = 0
  private epoch = 0
  users = 0

  constructor(private readonly source: ResumeSource) {
    this.grid = source.grid()
    this.end = source.sequence()
    this.stopOutput = source.onOutput((data, meta) => this.record(data, meta))
    this.stopResize = source.onResize(() => {
      const currentGrid = source.grid()
      if (!sameGrid(currentGrid, this.grid)) {
        this.reset(source.sequence(), currentGrid)
      }
    })
  }

  private reset(seq: number, grid: Grid | null | undefined): void {
    this.end = seq
    this.length = 0
    this.text = new RecentPtyOutputBuffer()
    this.queryScan = EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE
    this.grid = grid
    this.epoch += 1
  }

  private record(data: string, meta?: TerminalOutputMeta): void {
    const grid = this.source.grid()
    const seq = meta?.seq
    if (
      seq === undefined ||
      !Number.isSafeInteger(seq) ||
      meta?.transformed ||
      meta?.rawLength !== data.length
    ) {
      this.reset(this.source.sequence(), grid)
      return
    }
    const start = seq - data.length
    if (start !== this.end || !sameGrid(this.grid, grid)) {
      this.reset(start, grid)
    }
    if (
      data.includes('\x07') ||
      data.includes('\x1b]') ||
      (this.queryScan.pending.endsWith('\x1b') && data.startsWith(']'))
    ) {
      // An OSC side effect (for example a clipboard update) is not a screen delta.
      this.reset(seq, grid)
      return
    }
    if (this.queryScan.pending || data.includes('\x1b')) {
      const scan = scanTerminalReplyQuerySequences(data, start, this.queryScan)
      // An old query may overlap the client's receipt boundary. Refuse resume instead of replaying it.
      if (
        scan.queries.some((query) => query.data !== '\x1b[?2031h' && query.data !== '\x1b[?2031l')
      ) {
        this.reset(seq, grid)
        return
      }
      this.queryScan = scan.state
    }
    if (meta.cwd !== undefined) {
      this.lastCwd = meta.cwd
      this.lastCwdSeq = seq
    }
    this.text.append(data)
    this.end = seq
    this.length = Math.min(RECENT_PTY_OUTPUT_LIMIT, this.length + data.length)
  }

  anchor(seq: number, grid: Grid): number | undefined {
    return this.point(seq, this.epoch) && sameGrid(grid, this.grid) ? this.epoch : undefined
  }

  point(seq: number, epoch: number): boolean {
    return epoch === this.epoch && this.covers(seq) && !this.queryScan.pending
  }

  gap(seq: number, epoch: number, grid: Grid) {
    if (
      !this.point(seq, epoch) ||
      !sameGrid(grid, this.grid) ||
      !sameGrid(grid, this.source.grid()) ||
      this.source.sequence() !== this.end
    ) {
      return null
    }
    const size = this.end - seq
    return {
      seq: this.end,
      data: size === 0 ? '' : this.text.read().slice(-size),
      ...(this.lastCwd !== undefined && this.lastCwdSeq > seq ? { cwd: this.lastCwd } : {})
    }
  }

  get oldestSeq(): number {
    return this.end - this.length
  }

  private covers(seq: number): boolean {
    return Number.isSafeInteger(seq) && seq >= this.oldestSeq && seq <= this.end
  }

  dispose(): void {
    this.stopOutput()
    this.stopResize()
  }
}

class ResumeLease {
  readonly points = new Set<number>()
  expires: ReturnType<typeof setTimeout> | undefined
  expiresAt: number | undefined
  constructor(
    readonly device: string,
    readonly binding: PhoneTerminalBinding,
    readonly publication: PhoneTerminalPublication,
    readonly grid: Grid,
    readonly epoch: number
  ) {}
}

export class PhoneTerminalResumeLeases {
  private readonly publications = new Map<string, PhoneTerminalPublication>()
  private readonly leases = new Map<string, ResumeLease>()
  private readonly retired = new Map<string, ResumeLease>()

  acquire(binding: PhoneTerminalBinding, source: ResumeSource) {
    const key = JSON.stringify([binding.ptyId, binding.generation, binding.processIncarnation])
    let publication = this.publications.get(key)
    if (!publication) {
      publication = new PhoneTerminalPublication(source)
      this.publications.set(key, publication)
    }
    publication.users += 1
    const held = publication
    let live: string | undefined
    const release = (): void => {
      if (--held.users === 0) {
        held.dispose()
        this.publications.delete(key)
      }
    }
    return {
      anchor: (device: string, anchor: number, grid: Grid): string | undefined => {
        const epoch = held.anchor(anchor, grid)
        if (epoch === undefined) {
          return undefined
        }
        const lease = new ResumeLease(device, binding, held, grid, epoch)
        lease.points.add(anchor)
        live = randomUUID()
        this.leases.set(live, lease)
        held.users += 1
        return live
      },
      point: (seq: number): void => {
        const lease = live === undefined ? undefined : this.leases.get(live)
        if (!lease || !held.point(seq, lease.epoch)) {
          return
        }
        for (const point of lease.points) {
          if (point >= held.oldestSeq && lease.points.size < MAX_RESUME_POINTS) {
            break
          }
          lease.points.delete(point)
        }
        lease.points.add(seq)
      },
      close: (): void => {
        release()
        if (live === undefined) {
          return
        }
        const token = live
        live = undefined
        const lease = this.leases.get(token)
        if (!lease) {
          return
        }
        this.retired.set(token, lease)
        lease.expiresAt = performance.now() + RESUME_TTL_MS
        lease.expires = setTimeout(() => this.remove(token, lease), RESUME_TTL_MS)
        lease.expires.unref?.()
        let deviceCount = 0
        for (const [otherToken, other] of this.retired) {
          if (other.device === lease.device && ++deviceCount > MAX_RETIRED_LEASES_PER_DEVICE) {
            for (const [oldToken, old] of this.retired) {
              if (old.device === lease.device) {
                this.remove(oldToken, old)
                break
              }
            }
            break
          }
          if (this.retired.size > MAX_RETIRED_LEASES) {
            this.remove(otherToken, other)
          }
        }
      },
      invalidate: (): void => {
        const lease = live === undefined ? undefined : this.leases.get(live)
        if (live !== undefined && lease) {
          this.remove(live, lease)
        }
        live = undefined
      }
    }
  }

  /** An old live subscription cannot authorize a resume after a same-slot replacement. */
  spend(device: string, request: PhoneTerminalResumeRequest) {
    const lease = this.leases.get(request.token)
    if (!lease || lease.device !== device) {
      return undefined
    }
    const retired = lease.expiresAt !== undefined && performance.now() < lease.expiresAt
    this.remove(request.token, lease, false)
    let holding = true
    const release = () => {
      if (holding) {
        holding = false
        this.releaseLease(lease)
      }
    }
    if (!retired || !lease.points.has(request.seq)) {
      release()
      return undefined
    }
    return {
      replay: (binding: PhoneTerminalBinding, grid: Grid) => {
        if (
          !holding ||
          binding.ptyId !== lease.binding.ptyId ||
          binding.generation !== lease.binding.generation ||
          binding.processIncarnation !== lease.binding.processIncarnation ||
          !sameGrid(grid, lease.grid)
        ) {
          return null
        }
        return lease.publication.gap(request.seq, lease.epoch, grid)
      },
      release
    }
  }

  private remove(token: string, lease: ResumeLease, release = true): void {
    this.retired.delete(token)
    this.leases.delete(token)
    clearTimeout(lease.expires)
    if (release) {
      this.releaseLease(lease)
    }
  }

  private releaseLease(lease: ResumeLease): void {
    const publication = lease.publication
    if (--publication.users === 0) {
      publication.dispose()
      const { ptyId, generation, processIncarnation } = lease.binding
      this.publications.delete(JSON.stringify([ptyId, generation, processIncarnation]))
    }
  }
}
