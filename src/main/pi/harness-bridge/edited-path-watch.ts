// Looks at a file whenever the system says it changed, to notice a program that writes to it while
// Pi's own edit runs. Pi overwrites such a save, so nothing is left of it afterwards.

import { watch, type FSWatcher } from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/definitive-filesystem-absence'
import type { ContainedSourceRead } from '../../plugins/contained-source-file'
import { REVERT_MAX_FILE_BYTES } from '../../native-chat/turn-review/revert/turn-tree-version'
import { sameContents, type FileContents } from './edit-explanation'

const MOST_BYTES_SEEN = 4 * REVERT_MAX_FILE_BYTES
const MOST_SEEN = 16

export class EditedPathWatch {
  /** Every different contents it met. */
  readonly seen: FileContents[] = []
  /** Whether a change may have gone unseen. */
  hasGaps = false
  private watcher: FSWatcher | null = null
  private hasNews = false
  private looking: Promise<void> | null = null
  private bytes = 0
  private isOver = false

  constructor(
    private readonly path: string,
    private readonly read: () => Promise<ContainedSourceRead>
  ) {
    this.follow()
  }

  /** Stops, once whatever changed so far was looked at. */
  async end(): Promise<void> {
    this.watcher?.close()
    await this.looking
    this.isOver = true
  }

  /** Moves to the file, or to the deepest folder on the way that is there. */
  private follow(): void {
    const earlier = this.watcher
    let at = this.path
    let watcher = this.open(at)
    while (!watcher && at !== dirname(at)) {
      at = dirname(at)
      watcher = this.open(at)
    }
    // What was missing a moment ago can have appeared before its folder was watched.
    while (watcher && at !== this.path) {
      const deeper = this.open(this.below(at))
      if (!deeper) {
        break
      }
      watcher.close()
      watcher = deeper
      at = this.below(at)
    }
    this.watcher = watcher
    this.hasGaps ||= watcher === null
    // Closed last, so nothing falls between the two.
    earlier?.close()
  }

  private below(folder: string): string {
    return join(folder, relative(folder, this.path).split('/')[0] ?? '')
  }

  private open(at: string): FSWatcher | null {
    const names = at === this.path ? null : [basename(this.below(at)), basename(at)]
    try {
      const watcher = watch(at, { persistent: false }, (_event, name) => {
        if (names === null || name === null || names.includes(name)) {
          this.follow()
          this.look()
        }
      })
      watcher.on('error', () => {
        this.hasGaps = true
      })
      return watcher
    } catch (error) {
      this.hasGaps ||= !isDefinitiveAbsence(error)
      return null
    }
  }

  private look(): void {
    this.hasNews = true
    this.looking ??= this.lookAgain().finally(() => {
      this.looking = null
    })
  }

  private async lookAgain(): Promise<void> {
    while (this.hasNews && !this.isOver) {
      this.hasNews = false
      const read = await this.read().catch(() => null)
      if (read?.kind === 'file' || read?.kind === 'absent') {
        this.note(read.kind === 'file' ? read.bytes : null)
      } else if (read?.kind !== 'changed') {
        this.hasGaps = true
      }
    }
  }

  private note(contents: FileContents): void {
    if (this.seen.some((known) => sameContents(known, contents))) {
      return
    }
    this.bytes += contents?.length ?? 0
    if (this.seen.length >= MOST_SEEN || this.bytes > MOST_BYTES_SEEN) {
      this.hasGaps = true
      return
    }
    this.seen.push(contents)
  }
}
