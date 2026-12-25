import type { SymbolKind } from '../extraction/module-facts'
import type { FlowBudget } from '../flow/flow-budget'
import type { IndexedModule, IndexedModules } from '../flow/indexed-modules'
import type { ReadSpan } from '../observation/observation-contract'
import { observedName } from '../observation/run-binding'
import type { IndexStore } from '../store/index-store'
import type { MatchBasis, Place } from './match-contract'
import type { RunEvidenceFiles } from './run-evidence-files'

const MODULE_PAGE = 1000

/** Symbols that have code of their own to run. */
const RUNS: ReadonlySet<SymbolKind> = new Set([
  'function',
  'callback',
  'class',
  'constructor',
  'method',
  'getter',
  'setter'
])

/** Where one span ran, as far as its own evidence goes. */
export type SpanPlaces = {
  basis: MatchBasis[]
  /** Every place that fits. More than one is never narrowed down by a name or a time. */
  places: Place[]
  /** Why there is none, or why the ones that were found settle nothing. */
  reason?: string
  /** Whether the run names the function itself, without a position or a map in between. */
  stated: boolean
}

const STATED: ReadonlySet<MatchBasis> = new Set(['step_manifest', 'source_symbol'])
/** Reasons that contradict a place the rest of the evidence gives, instead of adding nothing. */
const DENIES: ReadonlySet<string> = new Set(['declared_place_not_in_index', 'symbol_not_in_index'])

type Found = { basis: MatchBasis; places: Place[]; reason?: string }

export const placeKey = ({ path, symbol }: Place): string => `${path}#${symbol ?? ''}`

const unique = (places: readonly Place[]): Place[] => [
  ...new Map(places.map((one) => [placeKey(one), one])).values()
]

/** Looks for the code of spans in one index. Names are compared as digests, so none is given away. */
export class PlaceFinder {
  private filesByName: ReadonlyMap<string, string[]> | null = null
  private readonly symbolsByName = new Map<string, ReadonlyMap<string, string>>()

  constructor(
    private readonly projectKey: string,
    private readonly store: IndexStore,
    private readonly partition: number,
    private readonly modules: IndexedModules,
    private readonly files: RunEvidenceFiles,
    private readonly budget: FlowBudget
  ) {}

  async ofAll(spans: readonly ReadSpan[]): Promise<Map<string, SpanPlaces>> {
    const places = new Map<string, SpanPlaces>()
    for (const span of spans) {
      await this.budget.breathe()
      places.set(span.id, this.of(span))
    }
    return places
  }

  private of(span: ReadSpan): SpanPlaces {
    const found = this.found(span)
    // A file that wasn't read could hold another place, so what was found settles nothing.
    return this.budget.spent
      ? { basis: [], places: [], reason: 'limit_reached', stated: false }
      : found
  }

  private found(span: ReadSpan): SpanPlaces {
    const found = [this.declared(span), this.recorded(span)].flatMap((one) => one ?? [])
    const [first, second] = found
    if (!first) {
      return { basis: [], places: [], reason: 'no_source_evidence', stated: false }
    }
    const stated = found.some(({ basis, reason }) => STATED.has(basis) && reason === undefined)
    if (!second || first.places.length === 0 || second.places.length === 0) {
      const [used, other] = first.places.length > 0 || !second ? [first, second] : [second, first]
      const { basis, places } = used
      const denied = places.length > 0 && other && DENIES.has(other.reason ?? '')
      const reason = denied ? 'conflicting_evidence' : used.reason
      return {
        basis: places.length > 0 ? [basis] : [],
        places,
        stated,
        ...(reason ? { reason } : {})
      }
    }
    const keys = new Set(second.places.map(placeKey))
    const both = first.places.filter((one) => keys.has(placeKey(one)))
    const basis = [first.basis, second.basis]
    return both.length > 0
      ? { basis, places: both, stated, ...(both.length > 1 ? { reason: 'several_places' } : {}) }
      : {
          basis,
          stated,
          places: unique([...first.places, ...second.places]),
          reason: 'conflicting_evidence'
        }
  }

  /** The place of a step name, once the manifest that defines it is there. */
  private declared({ step, manifest }: ReadSpan): Found | null {
    if (step === null) {
      return null
    }
    const basis = 'step_manifest'
    const steps = manifest === null ? undefined : this.files.manifests.get(manifest)
    if (!steps) {
      const reason = manifest === null ? 'no_step_manifest' : 'step_manifest_not_given'
      return { basis, places: [], reason }
    }
    const named = steps.get(step)
    if (!named) {
      return { basis, places: [], reason: 'step_not_declared' }
    }
    const places = named.filter(
      ({ path, symbol }) => symbol !== null && this.modules.at(path)?.symbol(symbol) != null
    )
    // That the index lacks one of several places doesn't make the other the right one.
    return named.length > 1 && places.length === 1
      ? { basis, places, reason: 'several_places' }
      : this.described(basis, places, 'declared_place_not_in_index')
  }

  private recorded({ source }: ReadSpan): Found | null {
    if (!source) {
      return null
    }
    const { file, symbol, position, map } = source
    if (map !== null && position) {
      const read = this.files.maps.get(map)
      if (!read) {
        return { basis: 'source_map', places: [], reason: 'source_map_not_given' }
      }
      const original = read.original(position.line, position.column)
      if (typeof original === 'string') {
        return { basis: 'source_map', places: [], reason: original }
      }
      const name = observedName(this.projectKey, 'file', original.contentDigest)
      return this.around('source_map', name, original)
    }
    if (symbol !== null) {
      const modules = this.modulesNamed(file)
      const places = modules.flatMap((module) => {
        const name = this.symbolsOf(module).get(symbol)
        return name === undefined ? [] : [{ path: module.path, symbol: name }]
      })
      const missing = modules.length === 0 ? 'file_not_in_index' : 'symbol_not_in_index'
      return this.described('source_symbol', places, missing)
    }
    return position
      ? this.around('source_position', file, position)
      : { basis: 'source_position', places: [], reason: 'no_position_in_file' }
  }

  private described(basis: MatchBasis, places: Place[], missing: string): Found {
    const reason = places.length === 0 ? missing : places.length > 1 ? 'several_places' : undefined
    return { basis, places, ...(reason ? { reason } : {}) }
  }

  /** The innermost function around a position, in every file with this content. */
  private around(
    basis: 'source_map' | 'source_position',
    file: string,
    { line, column }: { line: number; column: number }
  ): Found {
    const places = this.modulesNamed(file).map((module): Place => {
      const around = module.facts.symbols
        .filter(({ kind, range: [from, fromColumn, to, toColumn] }) => {
          const starts = from < line || (from === line && fromColumn <= column)
          const ends = to > line || (to === line && toColumn > column)
          return RUNS.has(kind) && starts && ends
        })
        // What starts last among those around a position lies inside the others.
        .sort((a, b) => b.range[0] - a.range[0] || b.range[1] - a.range[1])
      return { path: module.path, symbol: around[0]?.name ?? null }
    })
    return this.described(basis, places, 'file_not_in_index')
  }

  private modulesNamed(file: string): IndexedModule[] {
    this.filesByName ??= this.readFiles()
    return (this.filesByName.get(file) ?? []).flatMap((path) => this.modules.at(path) ?? [])
  }

  private readFiles(): Map<string, string[]> {
    const files = new Map<string, string[]>()
    let after = ''
    for (;;) {
      const page = this.store.modules(this.partition, after, MODULE_PAGE)
      for (const { path, contentDigest } of page) {
        const name = observedName(this.projectKey, 'file', contentDigest)
        files.set(name, [...(files.get(name) ?? []), path])
      }
      if (page.length < MODULE_PAGE) {
        return files
      }
      after = page.at(-1)!.path
    }
  }

  private symbolsOf(module: IndexedModule): ReadonlyMap<string, string> {
    const known = this.symbolsByName.get(module.path)
    if (known) {
      return known
    }
    const names = new Map(
      module.facts.symbols.map(({ name }) => [observedName(this.projectKey, 'symbol', name), name])
    )
    this.symbolsByName.set(module.path, names)
    return names
  }
}
