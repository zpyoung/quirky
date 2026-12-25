import { setImmediate as nextTurn } from 'node:timers/promises'
import type { SourceManifestEntry } from '@quirky/plugin-sdk'
import { digestOf } from '../content-digest'
import { extractModule } from '../extraction/extract-module'
import { EXTRACTOR_VERSION } from '../extraction/module-facts'
import { sourceLanguage, type SourceLanguage } from '../extraction/source-language'
import { ModuleResolver } from '../resolution/module-resolver'
import { INDEX_SCHEMA_VERSION } from '../store/index-db'
import type { CallCounts, GenerationRecord } from '../store/index-generation'
import type { Build, IndexStore, StoredModule } from '../store/index-store'
import { factsKey, factsOutline, factsShard } from '../store/module-shards'
import type { IndexContext } from './index-context'
import { partitionKey, type IndexRequest } from './index-request'
import { ModuleLinking, type CapturedModule } from './module-linking'
import { readProjectConfiguration, type ProjectConfiguration } from './project-configuration'
import { READS_AT_ONCE, RefreshCancelled, WorkspaceSource } from './workspace-source'

export type RefreshProgress = {
  phase: 'capture' | 'read' | 'link'
  done: number
  total: number
}

export type RefreshStats = {
  filesParsed: number
  filesReused: number
  modulesLinked: number
  linksReused: number
}

export type RefreshOutcome =
  | { status: 'ready'; generation: GenerationRecord; unchanged: boolean; stats: RefreshStats }
  | { status: 'superseded' }

const TURN_MS = 50

export function generationId(
  { opened }: WorkspaceSource,
  { within }: IndexRequest,
  { outside, outsideUnread }: ProjectConfiguration
): string {
  const { source, coverage } = opened
  return digestOf([
    INDEX_SCHEMA_VERSION,
    EXTRACTOR_VERSION,
    'syntax',
    source,
    coverage,
    within ?? null,
    outside,
    outsideUnread
  ])
}

/**
 * Builds one generation in small steps, so a refresh can stop between them and go on in a later
 * command. Nothing is visible to readers until `publish` swaps it in.
 */
export class IndexRefresh {
  private readonly build: Build
  private readonly stats: RefreshStats = {
    filesParsed: 0,
    filesReused: 0,
    modulesLinked: 0,
    linksReused: 0
  }
  private cancelled = false
  private source: WorkspaceSource | null = null

  constructor(
    private readonly store: IndexStore,
    private readonly request: IndexRequest,
    readonly operationId: string,
    /** The access of the command that is driving the refresh right now. */
    public context: IndexContext
  ) {
    this.build = store.begin(partitionKey(request))
  }

  /** Takes effect at the next step. Closing the snapshot also ends reads that are under way. */
  async cancel(context: IndexContext): Promise<void> {
    this.cancelled = true
    const { projectKey } = this.request
    await context.sourceSnapshots
      .close({ projectKey, operationId: this.operationId })
      .catch(() => null)
  }

  async *run(): AsyncGenerator<RefreshProgress, RefreshOutcome> {
    try {
      return yield* this.steps()
    } catch (error) {
      // A cancelled snapshot fails its reads, which is not what went wrong.
      throw this.cancelled ? new RefreshCancelled() : error
    } finally {
      this.store.end(this.build)
      await this.source?.close(this.context)
    }
  }

  private async *steps(): AsyncGenerator<RefreshProgress, RefreshOutcome> {
    const context = () => this.context
    const { request, store, stats } = this
    const source = await WorkspaceSource.open(this.context, request, this.operationId)
    this.source = source
    this.checkCancelled()
    yield { phase: 'capture', done: 0, total: 1 }
    const entries = await source.entries(this.context)
    const configuration = await readProjectConfiguration(
      context,
      source,
      entries,
      request,
      this.operationId
    )
    this.checkCancelled()
    const id = generationId(source, request, configuration)
    const current = store.published(this.build.key)
    if (current?.record.id === id) {
      return { status: 'ready', generation: current.record, unchanged: true, stats }
    }
    const modules = yield* this.readModules(source, entries)
    const resolver = new ModuleResolver(
      new Set(entries.map(({ relativePath }) => relativePath)),
      configuration.files,
      request.within ?? null
    )
    const { stored, digests, calls } = yield* this.linkModules(modules, resolver)
    // A grant can end while the last modules are linked, long after the last read.
    await source.confirmAccess(this.context)
    this.checkCancelled()
    const generation: GenerationRecord = {
      id,
      contentDigest: digestOf(digests),
      source: source.opened.source,
      within: request.within ?? null,
      ...(request.pin ? { pin: request.pin } : {}),
      semantics: 'syntax',
      extractorVersion: EXTRACTOR_VERSION,
      schemaVersion: INDEX_SCHEMA_VERSION,
      publishedAt: Date.now(),
      coverage: this.coverage(source, entries, modules, configuration, calls)
    }
    return store.publish(this.build, stored, generation) === 'superseded'
      ? { status: 'superseded' }
      : { status: 'ready', generation, unchanged: false, stats }
  }

  private async *readModules(
    source: WorkspaceSource,
    entries: readonly SourceManifestEntry[]
  ): AsyncGenerator<RefreshProgress, Map<string, CapturedModule>> {
    const wanted = entries.flatMap((entry) => {
      const language = sourceLanguage(entry.relativePath)
      return language ? [{ entry, language, key: factsKey(language, entry.contentDigest) }] : []
    })
    const modules = new Map<string, CapturedModule>()
    const pending: typeof wanted = []
    const add = (one: (typeof wanted)[number]): boolean => {
      const found = this.store.claim(this.build, 'facts', one.key)
      if (found) {
        const { relativePath: path, contentDigest } = one.entry
        const outline = factsOutline.parse(found.outline)
        modules.set(path, { path, contentDigest, factsKey: one.key, facts: found.id, outline })
      }
      return found !== null
    }
    for (const one of wanted) {
      if (add(one)) {
        this.stats.filesReused += 1
      } else {
        pending.push(one)
      }
    }
    for (let at = 0; at < pending.length; at += READS_AT_ONCE) {
      const batch = pending.slice(at, at + READS_AT_ONCE)
      const texts = await Promise.all(batch.map(({ entry }) => source.text(this.context, entry)))
      for (const [index, one] of batch.entries()) {
        // Two files with the same text need one parse.
        if (!add(one)) {
          this.parse(one.key, one.language, texts[index]!)
          add(one)
        }
        await nextTurn()
        this.checkCancelled()
      }
      yield { phase: 'read', done: modules.size, total: wanted.length }
    }
    // In the order of the manifest, not in the order the files happened to be read.
    return new Map(
      wanted.map(({ entry }) => [entry.relativePath, modules.get(entry.relativePath)!])
    )
  }

  private parse(key: string, language: SourceLanguage, text: string): void {
    this.stats.filesParsed += 1
    this.store.save(this.build, 'facts', factsShard(key, extractModule(text, language)))
  }

  private async *linkModules(
    modules: ReadonlyMap<string, CapturedModule>,
    resolver: ModuleResolver
  ): AsyncGenerator<
    RefreshProgress,
    { stored: StoredModule[]; digests: string[][]; calls: CallCounts }
  > {
    const linking = new ModuleLinking(this.store, this.build, modules, resolver)
    const stored: StoredModule[] = []
    const digests: string[][] = []
    const calls: CallCounts = { resolved: 0, outside: 0, ambiguous: 0, dynamic: 0, unresolved: 0 }
    let turn = performance.now()
    for (const module of modules.values()) {
      const { path, contentDigest, facts } = module
      const { links, outline, reused } = linking.link(module)
      this.stats[reused ? 'linksReused' : 'modulesLinked'] += 1
      stored.push({ path, contentDigest, facts, links })
      digests.push([path, contentDigest, module.outline.digest, outline.digest])
      calls.resolved += outline.calls.resolved
      calls.outside += outline.calls.outside
      calls.ambiguous += outline.calls.ambiguous
      calls.dynamic += outline.calls.dynamic
      calls.unresolved += outline.calls.unresolved
      if (performance.now() - turn > TURN_MS) {
        await nextTurn()
        this.checkCancelled()
        yield { phase: 'link', done: stored.length, total: modules.size }
        turn = performance.now()
      }
    }
    return { stored, digests, calls }
  }

  private coverage(
    { opened }: WorkspaceSource,
    entries: readonly SourceManifestEntry[],
    modules: ReadonlyMap<string, CapturedModule>,
    { files, outsideUnread }: ProjectConfiguration,
    calls: CallCounts
  ): GenerationRecord['coverage'] {
    const counts = { indexed: 0, partial: 0, failed: 0 }
    for (const { outline } of modules.values()) {
      counts[outline.state] += 1
    }
    const unreadable =
      outsideUnread + [...files.values()].filter(({ kind }) => kind === 'unreadable').length
    return {
      complete:
        opened.coverage.state === 'complete' && counts.partial + counts.failed + unreadable === 0,
      source: opened.coverage,
      modules: counts,
      unsupportedFiles: entries.length - modules.size,
      configuration: { files: files.size, unreadable },
      calls
    }
  }

  private checkCancelled(): void {
    if (this.cancelled) {
      throw new RefreshCancelled()
    }
  }
}
