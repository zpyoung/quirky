// What the files of one chat's workspace say about its project's knowledge now. Another worktree of
// the project answers for itself, so a branch can't put an entry in doubt anywhere else.

import { createHash } from 'node:crypto'
import type {
  KnowledgeCondition,
  KnowledgeHold,
  KnowledgeScope
} from '../../../shared/project-knowledge/project-knowledge'
import { KNOWLEDGE_LIMITS } from '../../../shared/project-knowledge/project-knowledge'
import {
  readContainedSource,
  sourceDirectoryCheck,
  type ContainedSourceRead
} from '../../plugins/contained-source-file'
import type { StoredCondition } from './knowledge-records'

const INSTRUCTION_FILE = /(?:^|\/)(?:AGENTS|CLAUDE)(?:\.local)?\.md$/
const isGlob = (path: string): boolean => /[*?[{]/.test(path)
const collapsed = (text: string): string => text.replace(/\s+/g, ' ').trim()

function holdsSymbol(content: string, symbol: string): boolean {
  let at = content.indexOf(symbol)
  while (at !== -1) {
    const around = `${content[at - 1] ?? ' '}${content[at + symbol.length] ?? ' '}`
    if (!/[\p{L}\p{N}_$]/u.test(around)) {
      return true
    }
    at = content.indexOf(symbol, at + 1)
  }
  return false
}

/** One look at the workspace: each file is read at most once, never through a link, and never from
 *  outside it. */
export class KnowledgeWorkspaceFiles {
  private readonly reads = new Map<string, Promise<ContainedSourceRead>>()
  private readonly checkDirectory

  constructor(
    private readonly root: string,
    private readonly signal: AbortSignal
  ) {
    this.checkDirectory = sourceDirectoryCheck(root)
  }

  private file(path: string): Promise<ContainedSourceRead> {
    const known = this.reads.get(path)
    if (known) {
      return known
    }
    const read = readContainedSource(this.root, path, this.checkDirectory, this.signal)
    this.reads.set(path, read)
    return read
  }

  private async digest(path: string): Promise<string | null> {
    const read = await this.file(path)
    return read.kind === 'file' ? createHash('sha256').update(read.bytes).digest('hex') : null
  }

  /** The conditions as they are kept, with each file as it is now. A symbol the entry is about is
   *  watched in every file it names that holds it. */
  async watch(
    conditions: readonly KnowledgeCondition[],
    scope: KnowledgeScope
  ): Promise<StoredCondition[]> {
    const asked: KnowledgeCondition[] = [...conditions]
    for (const path of scope.paths.filter((each) => !isGlob(each))) {
      const read = await this.file(path)
      const content = read.kind === 'file' ? read.bytes.toString('utf8') : ''
      for (const symbol of scope.symbols) {
        const watched = asked.some(
          (each) => each.kind === 'symbol-gone' && each.path === path && each.symbol === symbol
        )
        if (!watched && holdsSymbol(content, symbol)) {
          asked.push({ kind: 'symbol-gone', path, symbol })
        }
      }
    }
    return Promise.all(
      asked
        .slice(0, KNOWLEDGE_LIMITS.conditions)
        .map(async (condition) =>
          condition.kind === 'symbol-gone'
            ? condition
            : { ...condition, digest: await this.digest(condition.path) }
        )
    )
  }

  /** The conditions that no longer hold here. */
  async broken(conditions: readonly StoredCondition[]): Promise<KnowledgeHold[]> {
    const holds = await Promise.all(
      conditions.map(async (condition): Promise<KnowledgeHold | null> => {
        const { kind, path } = condition
        const read = await this.file(path)
        if (read.kind === 'absent') {
          return kind === 'file-changed' && condition.digest === null
            ? null
            : { reason: 'file-gone', path }
        }
        if (read.kind !== 'file') {
          return { reason: 'file-unreadable', path }
        }
        if (kind === 'symbol-gone') {
          return holdsSymbol(read.bytes.toString('utf8'), condition.symbol)
            ? null
            : { reason: 'symbol-gone', path, symbol: condition.symbol }
        }
        return (await this.digest(path)) === condition.digest
          ? null
          : { reason: 'file-changed', path }
      })
    )
    return holds.filter((hold) => hold !== null)
  }

  /** Whether `path` is one of the project's instruction files and says `quote`. */
  async instructs(path: string, quote: string): Promise<boolean> {
    if (!INSTRUCTION_FILE.test(path)) {
      return false
    }
    const read = await this.file(path)
    return read.kind === 'file' && collapsed(read.bytes.toString('utf8')).includes(collapsed(quote))
  }
}
