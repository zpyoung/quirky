// Looks at a file whenever the system says it changed, to notice a program that writes to it while
// Pi's own edit runs. Pi overwrites such a save, so nothing is left of it afterwards.

import { watch, type FSWatcher } from 'node:fs'
import { dirname, relative } from 'node:path'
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
  private readonly watcher: FSWatcher | null
  private hasNews = false
  private looking: Promise<void> | null = null
  private bytes = 0
  private isOver = false

  constructor(
    path: string,
    private readonly read: () => Promise<ContainedSourceRead>
  ) {
    this.watcher = this.start(path)
    this.hasGaps = this.watcher === null
  }

  /** Stops, once whatever changed so far was looked at. */
  async end(): Promise<void> {
    this.watcher?.close()
    await this.looking
    this.isOver = true
  }

  /** Watches the file, or the nearest folder that is there when it isn't. */
  private start(path: string): FSWatcher | null {
    for (let at = path; ; at = dirname(at)) {
      const next = relative(at, path).split('/')[0]
      try {
        const watcher = watch(at, { persistent: false }, (_event, name) => {
          if (at === path || name === null || name === next) {
            this.look()
          }
        })
        watcher.on('error', () => {
          this.hasGaps = true
        })
        return watcher
      } catch {
        if (at === dirname(at)) {
          return null
        }
      }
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
