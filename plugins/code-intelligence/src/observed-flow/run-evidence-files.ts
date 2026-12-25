import { SourceMap } from 'node:module'
import { z } from 'zod'
import { sha256 } from '../content-digest'
import { OBSERVATION_LIMITS, type RunFile } from '../observation/observation-contract'
import { identifier, observedName } from '../observation/run-binding'
import { RunFileUnreadable, runFileText } from '../observation/run-file'
import type { RunSpans } from '../observation/span-records'
import type { IndexContext } from '../refresh/index-context'
import { relativePath } from '../refresh/index-view'
import { RefreshCancelled, RefreshStopped } from '../refresh/workspace-source'
import type { MatchAnswer, Place } from './match-contract'

const MAX_SOURCES = 20_000

type RecordedNames = Pick<RunSpans, 'manifests' | 'maps'>

/** What an instrumented program says its step names stand for. */
const stepManifest = z.strictObject({
  version: z.literal(1),
  steps: z
    .array(z.strictObject({ id: identifier, path: relativePath, symbol: z.string().max(1024) }))
    .max(2000)
})

/** Not strict, because build tools add fields of their own. A map of maps isn't read. */
const sourceMap = z.object({
  version: z.literal(3),
  sources: z.array(z.string().nullable()).max(MAX_SOURCES),
  sourcesContent: z.array(z.string().nullable()).max(MAX_SOURCES).optional(),
  mappings: z.string().regex(/^[A-Za-z0-9+/,;]*$/),
  sections: z.undefined().optional()
})

type OriginalPosition = { contentDigest: string; line: number; column: number }

/** One source map, asked for the source behind a position in what was built. */
class PinnedSourceMap {
  private readonly map: SourceMap
  private readonly digests = new Map<number, string>()
  private readonly contents: readonly (string | null)[]

  constructor({ sources, sourcesContent = [], mappings }: z.output<typeof sourceMap>) {
    this.contents = sourcesContent
    // Numbered, since a map may name two sources alike.
    this.map = new SourceMap({
      file: '',
      version: 3,
      sources: sources.map((_, at) => String(at)),
      sourcesContent: [],
      names: [],
      mappings,
      sourceRoot: ''
    })
  }

  /** The reason when the map has nothing there, or doesn't say which text it was made from. */
  original(line: number, column: number): OriginalPosition | 'not_mapped' | 'map_without_source' {
    const found = this.map.findEntry(line - 1, column)
    // The search goes back to earlier lines, which other code comes from.
    if (!('originalSource' in found) || found.generatedLine !== line - 1) {
      return 'not_mapped'
    }
    const { originalSource, originalLine, originalColumn } = found
    const source = Number(originalSource)
    // Generated code can have a mapping that names no source, and a broken map can count below zero.
    if (!Number.isInteger(source) || originalLine < 0 || originalColumn < 0) {
      return 'not_mapped'
    }
    const content = this.contents[source]
    if (typeof content !== 'string') {
      return 'map_without_source'
    }
    const contentDigest = this.digests.get(source) ?? sha256(content)
    this.digests.set(source, contentDigest)
    return { contentDigest, line: originalLine + 1, column: originalColumn }
  }
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/** Step manifests and source maps the run vouches for, by the digest it recorded of each. */
export class RunEvidenceFiles {
  readonly manifests = new Map<string, ReadonlyMap<string, Place[]>>()
  readonly maps = new Map<string, PinnedSourceMap>()
  /** What became of each file, in the order they were given. */
  readonly used: MatchAnswer['files'] = []

  constructor(private readonly projectKey: string) {}

  /** A file nobody recorded says nothing about the run, whoever passes it. */
  add(text: string, { manifests, maps }: RecordedNames): void {
    const digest = sha256(text)
    const manifest = observedName(this.projectKey, 'step_manifest', digest)
    const map = observedName(this.projectKey, 'source_map', digest)
    if (manifests.has(manifest)) {
      const { data } = stepManifest.safeParse(parsed(text))
      if (data) {
        this.manifests.set(manifest, this.placesByStep(data))
      }
      this.used.push({ use: 'step_manifest', ...(data ? {} : { reason: 'malformed' }) })
    } else if (maps.has(map)) {
      const { data } = sourceMap.safeParse(parsed(text))
      if (data) {
        this.maps.set(map, new PinnedSourceMap(data))
      }
      this.used.push({ use: 'source_map', ...(data ? {} : { reason: 'malformed' }) })
    } else {
      this.used.push({ use: null, reason: 'not_recorded_by_run' })
    }
  }

  private placesByStep({ steps }: z.output<typeof stepManifest>): Map<string, Place[]> {
    const places = new Map<string, Place[]>()
    for (const { id, path, symbol } of steps) {
      const step = observedName(this.projectKey, 'step', id)
      const known = places.get(step) ?? []
      if (!known.some((one) => one.path === path && one.symbol === symbol)) {
        places.set(step, [...known, { path, symbol }])
      }
    }
    return places
  }
}

/** Reads the files a question names. One that can't be read leaves a reason and no evidence. */
export async function readEvidenceFiles(
  context: IndexContext,
  projectKey: string,
  workspaceId: string,
  chosen: readonly RunFile[],
  recorded: RecordedNames
): Promise<RunEvidenceFiles> {
  const files = new RunEvidenceFiles(projectKey)
  const { exportBytes } = OBSERVATION_LIMITS
  for (const one of chosen) {
    try {
      const text = await runFileText(context, projectKey, workspaceId, one, exportBytes)
      if (Buffer.byteLength(text) > exportBytes) {
        files.used.push({ use: null, reason: 'oversized' })
      } else {
        files.add(text, recorded)
      }
    } catch (error) {
      const known =
        error instanceof RunFileUnreadable ||
        error instanceof RefreshStopped ||
        error instanceof RefreshCancelled
      if (!known) {
        throw error
      }
      files.used.push({ use: null, reason: 'unreadable' })
    }
  }
  return files
}
