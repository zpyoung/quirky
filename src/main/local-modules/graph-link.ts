import type { LocalModuleEntry } from '../../shared/local-modules/artifacts'
import {
  forwardExports,
  ModuleExportResolver,
  sameExportOrigin,
  type ExportRequest,
  type ExportRule
} from './module-resolution'

type EntryLookup = (id: string) => LocalModuleEntry | undefined
type ExportGraph = {
  entry: EntryLookup
  installed: {
    entry: EntryLookup
    members: (key: string) => ReadonlySet<string> | undefined
  }
  overlays: ReadonlyMap<string, { bindingId: string }>
}

type ExportPath = { request: ExportRequest; importer?: ExportPath }
type ExportChange = { path: ExportPath; bindingId: string }

function equalRules(left: ExportRule | undefined, right: ExportRule | undefined): boolean {
  if (!left || !right) {
    return left === right
  }
  if (left.kind === 'local' && right.kind === 'local') {
    return left.name === right.name
  }
  if (left.kind === 'forward' && right.kind === 'forward') {
    return sameExportOrigin(left.request, right.request)
  }
  return (
    left.kind === 'star' &&
    right.kind === 'star' &&
    left.keys.every((key) => right.keys.includes(key)) &&
    right.keys.every((key) => left.keys.includes(key))
  )
}

export class GraphExportResolver {
  readonly live: ModuleExportResolver
  private readonly baseline: ModuleExportResolver

  constructor(private readonly graph: ExportGraph) {
    this.live = new ModuleExportResolver(graph.entry, graph.installed.members)
    this.baseline = new ModuleExportResolver(graph.installed.entry, graph.installed.members)
  }

  traceExportChange(
    request: ExportRequest,
    ambiguous: boolean,
    chain: string[]
  ): string | undefined {
    const queue: ExportPath[] = [{ request }]
    const seen = new Map<string, Set<string>>()
    const considered = new Set<string>()
    let cause: ExportChange | undefined
    for (const path of queue) {
      const { key, name } = path.request
      if (name === null) {
        continue
      }
      let names = seen.get(key)
      if (!names) {
        names = new Set()
        seen.set(key, names)
      }
      if (names.has(name)) {
        continue
      }
      names.add(name)
      const activeRule = this.live.rule(path.request)
      const installedRule = this.baseline.rule(path.request)
      const rulesChanged = !equalRules(activeRule, installedRule)
      const bindingId = this.graph.overlays.get(key)?.bindingId
      if (bindingId !== undefined && rulesChanged && !considered.has(bindingId)) {
        considered.add(bindingId)
        cause = { path, bindingId }
        // Do not cascade an edited barrel when a different binding actually removed the name.
        const restored = new ModuleExportResolver(
          (id) =>
            this.graph.overlays.get(id)?.bindingId === bindingId
              ? this.graph.installed.entry(id)
              : this.graph.entry(id),
          this.graph.installed.members
        ).find(request)
        if (restored && !('ambiguous' in restored)) {
          break
        }
      }
      const follow = (rule: ExportRule): void => {
        for (const next of forwardExports(rule, name)) {
          const installed = this.baseline.find(next)
          const live = this.live.find(next)
          const relevant = ambiguous
            ? live &&
              ('ambiguous' in live ||
                !installed ||
                'ambiguous' in installed ||
                !sameExportOrigin(live, installed))
            : installed && !live
          if (relevant) {
            queue.push({ request: next, importer: path })
          }
        }
      }
      if (activeRule && (ambiguous || rulesChanged)) {
        follow(activeRule)
      }
      if (!ambiguous && installedRule) {
        follow(installedRule)
      }
    }
    if (!cause) {
      return undefined
    }
    const steps: string[] = []
    for (let next: ExportPath | undefined = cause.path; next?.importer; next = next.importer) {
      steps.push(next.request.key)
    }
    for (let step = steps.pop(); step !== undefined; step = steps.pop()) {
      chain.push(step)
    }
    return cause.bindingId
  }
}
