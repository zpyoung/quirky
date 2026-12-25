import type { FlowBudget } from '../flow/flow-budget'
import { isTestPath } from '../flow/consumer-surface'
import type { IndexedModule, IndexedModules } from '../flow/indexed-modules'
import type { PinnedIndex } from '../flow/pinned-index'
import { linkKey } from '../resolution/link-keys'
import type { IndexStore, StoredModule } from '../store/index-store'
import type { BehaviorResult, Gap, SideName } from './behavior-contract'
import type { ModulePair } from './function-matching'

const PAGE = 500

export type ComparedSide = { index: PinnedIndex; modules: IndexedModules }
export type ComparedSides = Record<SideName, ComparedSide>

export type ComparedFiles = {
  pairs: ModulePair[]
  gaps: Gap[]
  counts: Pick<BehaviorResult['compared'], 'changedFiles' | 'sameCode' | 'testFiles'>
}

async function filesOf(
  store: IndexStore,
  { partition }: PinnedIndex,
  budget: FlowBudget
): Promise<Map<string, StoredModule>> {
  const files = new Map<string, StoredModule>()
  for (let after = ''; ;) {
    const page = store.modules(partition, after, PAGE)
    page.forEach((one) => files.set(one.path, one))
    await budget.breathe()
    if (page.length < PAGE) {
      return files
    }
    after = page.at(-1)!.path
  }
}

/** Constants of one file that hold another number than before. */
function changedConstants({ before, after }: ModulePair): string[] {
  const numbers = (module: IndexedModule | null) =>
    new Map((module?.facts.symbols ?? []).map((one) => [one.name, JSON.stringify(one.numbers)]))
  const old = numbers(before)
  return [...numbers(after)].flatMap(([name, held]) =>
    old.has(name) && old.get(name) !== held ? [name] : []
  )
}

/** Files that only changed their path. Two with the same code could each be the one that moved. */
function movedFiles(removed: readonly IndexedModule[], added: readonly IndexedModule[]) {
  const byCode = (list: readonly IndexedModule[]) =>
    Map.groupBy(
      list.filter(({ facts }) => facts.code !== null && facts.symbols.length > 0),
      ({ facts }) => facts.code
    )
  const later = byCode(added)
  return new Map(
    [...byCode(removed)].flatMap(([code, olds]) => {
      const news = later.get(code) ?? []
      return olds.length === 1 && news.length === 1 ? [[olds[0]!, news[0]!] as const] : []
    })
  )
}

/** Decides which files take part, and says which ones can't. */
export class FileComparison {
  private readonly gaps: Gap[] = []
  private readonly changed: ModulePair[] = []
  private readonly removed: IndexedModule[] = []
  private readonly added: IndexedModule[] = []
  private sameCode = 0
  private testFiles = 0
  private skipped = 0

  constructor(
    private readonly store: IndexStore,
    private readonly sides: ComparedSides,
    private readonly budget: FlowBudget
  ) {}

  async files(): Promise<ComparedFiles> {
    const { sides, budget, store } = this
    const before = await filesOf(store, sides.before.index, budget)
    const after = await filesOf(store, sides.after.index, budget)
    const paths = [...new Set([...before.keys(), ...after.keys()])].sort()
    const differing = paths.filter(
      (path) => before.get(path)?.contentDigest !== after.get(path)?.contentDigest
    )
    for (const path of differing) {
      await budget.breathe()
      this.add(path, before.has(path), after.has(path))
    }
    const moved = movedFiles(this.removed, this.added)
    const arrived = new Set(moved.values())
    const pairs = [
      ...this.changed,
      ...[...moved].map(([old, now]) => ({ before: old, after: now })),
      ...this.removed.flatMap((one) => (moved.has(one) ? [] : [{ before: one, after: null }])),
      ...this.added.flatMap((one) => (arrived.has(one) ? [] : [{ before: null, after: one }]))
    ]
    const affected = await this.affected(pairs, before, after)
    if (this.skipped > 0) {
      this.gaps.push({ reason: 'files_not_compared', count: this.skipped })
    }
    return {
      pairs: [...pairs, ...affected],
      gaps: this.gaps,
      counts: {
        changedFiles: differing.length,
        sameCode: this.sameCode + moved.size,
        testFiles: this.testFiles
      }
    }
  }

  private add(path: string, inBefore: boolean, inAfter: boolean): void {
    if (isTestPath(path)) {
      this.testFiles += 1
      return
    }
    const { before: earlier, after: later } = this.sides
    if (!inBefore || !inAfter) {
      const side = inBefore ? 'after' : 'before'
      // A file that wasn't captured looks like one that isn't there.
      if (this.sides[side].index.record.coverage.source.state === 'incomplete') {
        this.gaps.push({ side, reason: 'file_not_captured', path })
        return
      }
    }
    const before = inBefore ? earlier.modules.at(path) : null
    const after = inAfter ? later.modules.at(path) : null
    if ((inBefore && !before) || (inAfter && !after)) {
      this.skipped += 1
      return
    }
    if (before?.facts.plugin || after?.facts.plugin) {
      this.gaps.push({ reason: 'manifest_not_compared', path })
      return
    }
    if (!this.readable('before', before) || !this.readable('after', after)) {
      return
    }
    if (before && after) {
      this.sameCode += before.facts.code === after.facts.code ? 1 : 0
      this.changed.push({ before, after })
    } else if (before) {
      this.removed.push(before)
    } else if (after) {
      this.added.push(after)
    }
  }

  private readable(side: SideName, module: IndexedModule | null): boolean {
    if (module?.facts.state === 'partial') {
      this.gaps.push({ side, reason: 'syntax_errors', path: module.path })
    }
    if (module && module.facts.code === null) {
      this.gaps.push({ side, reason: 'not_parsed', path: module.path })
      return false
    }
    return true
  }

  /** Files that say the same and mean something else, since what they import changed. */
  private async affected(
    pairs: readonly ModulePair[],
    before: ReadonlyMap<string, StoredModule>,
    after: ReadonlyMap<string, StoredModule>
  ): Promise<ModulePair[]> {
    const { budget, sides } = this
    const taken = new Set(pairs.map((pair) => pair.after?.path))
    const users = pairs.flatMap((pair) =>
      changedConstants(pair).flatMap((name) =>
        sides.after.modules.with(linkKey.uses(pair.after!.path, name)).map(({ path }) => path)
      )
    )
    const relinked = [...after.values()].flatMap(({ path, contentDigest, links }) => {
      const old = before.get(path)
      return old?.contentDigest === contentDigest && old.links !== links ? [path] : []
    })
    const found: ModulePair[] = []
    for (const path of new Set([...users, ...relinked])) {
      if (taken.has(path) || !before.has(path) || isTestPath(path)) {
        continue
      }
      await budget.breathe()
      const old = sides.before.modules.at(path)
      const now = sides.after.modules.at(path)
      if (old && now) {
        found.push({ before: old, after: now })
      } else {
        this.skipped += 1
      }
    }
    return found.filter(({ before: old, after: now }) => old?.facts.code != null && now !== null)
  }
}
