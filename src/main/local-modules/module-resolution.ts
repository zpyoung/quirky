import {
  isSafeLocalModuleId,
  type LocalModuleEntry,
  type LocalModuleImport
} from '../../shared/local-modules/artifacts'

// Match the companion renderer's Vite extension precedence, without using a checkout's filesystem.
const EXTENSIONS = ['.mjs', '.js', '.mts', '.ts', '.jsx', '.tsx', '.json']
const OUTPUT_EXTENSIONS: Partial<Record<string, readonly string[]>> = {
  '.mjs': ['.mts'],
  '.cjs': ['.cts'],
  '.js': ['.ts', '.tsx'],
  '.jsx': ['.tsx']
}

export function sourceModuleId(id: string): string {
  const query = id.indexOf('?')
  return query === -1 ? id : id.slice(0, query)
}

function isPathSpecifier(spec: string): boolean {
  return (
    spec === '.' ||
    spec === '..' ||
    spec.startsWith('./') ||
    spec.startsWith('../') ||
    spec.startsWith('/') ||
    spec.startsWith('@/') ||
    spec.startsWith('@renderer/')
  )
}

export function isSourceImportKey(key: string): boolean {
  return key.startsWith('src/') || key.startsWith('resources/')
}

function isPackageSelector(key: string): boolean {
  if (key.startsWith('node:') || key.startsWith('virtual:')) {
    return isSafeLocalModuleId(key.slice(key.indexOf(':') + 1))
  }
  return !isPathSpecifier(key) && isSafeLocalModuleId(key)
}

/** Resolve a compiler-normalized stem in the merged graph, keeping loader queries part of identity. */
export function resolveImportKey(
  edge: LocalModuleImport,
  hasModule: (id: string) => boolean
): string | undefined {
  if (!isSourceImportKey(edge.key)) {
    // A package subpath is a selector in its own right, not permission to use the whole package.
    return edge.spec === edge.key && isPackageSelector(edge.key) ? edge.key : undefined
  }
  if (!isSafeLocalModuleId(edge.key)) {
    return undefined
  }
  const stem = sourceModuleId(edge.key)
  if (/(?:^|\/)(?:\.git|node_modules)(?:\/|$)/i.test(stem)) {
    return undefined
  }
  const query = edge.key.slice(stem.length)
  if (!sourceModuleId(edge.spec).endsWith('/')) {
    if (hasModule(edge.key)) {
      return edge.key
    }
    const suffix = stem.lastIndexOf('.')
    const outputExtensions = suffix === -1 ? undefined : OUTPUT_EXTENSIONS[stem.slice(suffix)]
    if (outputExtensions) {
      const withoutExtension = stem.slice(0, suffix)
      for (const extension of outputExtensions) {
        const id = withoutExtension + extension + query
        if (hasModule(id)) {
          return id
        }
      }
    }
    for (const extension of EXTENSIONS) {
      const id = stem + extension + query
      if (hasModule(id)) {
        return id
      }
    }
  }
  for (const extension of EXTENSIONS) {
    const id = `${stem}/index${extension}${query}`
    if (hasModule(id)) {
      return id
    }
  }
  return edge.key
}

export type ExportRequest = { key: string; name: string | null }
type ExportAmbiguity = { ambiguous: readonly [ExportRequest, ExportRequest] }
type ExportResult = ExportRequest | ExportAmbiguity | undefined

export type ExportRule =
  | { kind: 'local'; name: string }
  | { kind: 'forward'; request: ExportRequest }
  | { kind: 'star'; keys: readonly string[] }

type EntryExports = {
  explicit: ReadonlyMap<string, ExportRule>
  star?: ExportRule
}

const entryExports = new WeakMap<LocalModuleEntry, EntryExports>()

function readExports(entry: LocalModuleEntry): EntryExports {
  const existing = entryExports.get(entry)
  if (existing) {
    return existing
  }
  const explicit = new Map<string, ExportRule>()
  for (const name of entry.exports) {
    explicit.set(name, { kind: 'local', name })
  }
  for (const { local, exported } of entry.localBindings ?? []) {
    explicit.set(exported, { kind: 'local', name: local })
  }
  let stars: string[] | undefined
  for (const edge of entry.imports) {
    if (!edge.reexport) {
      continue
    }
    if (edge.bindings) {
      for (const { exported, imported } of edge.bindings) {
        explicit.set(exported, {
          kind: 'forward',
          request: { key: edge.key, name: imported === '*' ? null : imported }
        })
      }
    } else if (edge.names.includes('*')) {
      stars ??= []
      stars.push(edge.key)
    }
  }
  const result: EntryExports = { explicit, star: stars && { kind: 'star', keys: stars } }
  entryExports.set(entry, result)
  return result
}

export function sameExportOrigin(left: ExportRequest, right: ExportRequest): boolean {
  return left.key === right.key && left.name === right.name
}

export function* forwardExports(rule: ExportRule, name: string): Iterable<ExportRequest> {
  if (rule.kind === 'forward') {
    yield rule.request
  } else if (rule.kind === 'star') {
    for (const key of rule.keys) {
      yield { key, name }
    }
  }
}

export class ModuleExportResolver {
  private readonly results = new Map<string, Map<string, ExportResult>>()

  constructor(
    private readonly entry: (key: string) => LocalModuleEntry | undefined,
    private readonly members: (key: string) => ReadonlySet<string> | undefined
  ) {}

  rule({ key, name }: ExportRequest): ExportRule | undefined {
    if (name === null) {
      return undefined
    }
    const entry = this.entry(key)
    if (!entry) {
      return this.members(key)?.has(name) ? { kind: 'local', name } : undefined
    }
    const { explicit, star } = readExports(entry)
    return explicit.get(name) ?? (name === 'default' ? undefined : star)
  }

  find(request: ExportRequest): ExportResult {
    const { key, name } = request
    if (name === null) {
      return this.entry(key) || this.members(key) ? request : undefined
    }
    let names = this.results.get(key)
    if (!names) {
      names = new Map()
      this.results.set(key, names)
    }
    if (names.has(name)) {
      return names.get(name)
    }
    const rule = this.rule(request)
    const result =
      rule?.kind === 'local' ? { key, name: rule.name } : rule && this.follow(request, rule, name)
    names.set(name, result)
    return result
  }

  private follow(request: ExportRequest, rule: ExportRule, name: string): ExportResult {
    // Cache only whole lookups; a result reached through a cycle is specific to that lookup.
    const seen = new Map<string, Set<string | null>>([[request.key, new Set([request.name])]])
    const pending = Array.from(forwardExports(rule, name))
    let origin: ExportRequest | undefined
    for (let next = pending.pop(); next; next = pending.pop()) {
      let names = seen.get(next.key)
      if (!names) {
        names = new Set()
        seen.set(next.key, names)
      }
      if (names.has(next.name)) {
        continue
      }
      names.add(next.name)
      let candidate: ExportRequest | undefined
      if (next.name === null) {
        candidate = this.entry(next.key) || this.members(next.key) ? next : undefined
      } else {
        const nextRule = this.rule(next)
        if (nextRule?.kind === 'local') {
          candidate = { key: next.key, name: nextRule.name }
        } else if (nextRule) {
          for (const target of forwardExports(nextRule, next.name)) {
            pending.push(target)
          }
        }
      }
      if (candidate) {
        if (origin && !sameExportOrigin(origin, candidate)) {
          return { ambiguous: [origin, candidate] }
        }
        origin = candidate
      }
    }
    return origin
  }
}
