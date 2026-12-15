import { resolve } from 'node:path'
import type { Plugin } from 'vite'
import {
  classifyChatImport,
  hostModuleExportNames,
  isChatSource,
  readImportRefs,
  recordHostImports,
  scanChatHostImports,
  type ChatHostImports,
  type ChatImportResolver
} from './chat-module-boundary'

export type ChatReleaseExternalsOptions = {
  repoRoot?: string
  /** The one stylesheet the release keeps; every other chat stylesheet import becomes empty. */
  stylesheet?: string
}

export type ChatReleaseExternalsApi = {
  /** Host module id to the sorted names the release reads, or `['*']` for the namespace. */
  requires(): Record<string, string[]>
}

type ResolveContext = {
  resolve(
    source: string,
    importer?: string,
    options?: { skipSelf?: boolean; custom?: Record<string, unknown> }
  ): Promise<{ id: string } | null>
}

const PLUGIN_NAME = 'quirky-chat-release-externals'
const HOST_MODULE_PREFIX = '\0quirky-chat-host:'
const EMPTY_STYLE_ID = '\0quirky-chat-empty-style'
const SCRIPT_FILE = /\.(?:tsx?|mts|jsx?|mjs)$/
const IDENTIFIER_NAME = /^[A-Za-z_$][\w$]*$/

// transforms add these imports after the scan, so no chat source names them
const INJECTED_HOST_NAMES: Readonly<Record<string, readonly string[]>> = {
  'react/jsx-runtime': ['Fragment', 'jsx', 'jsxs'],
  'react/compiler-runtime': ['c']
}

function stripQuery(id: string): string {
  return id.replace(/[?#].*$/, '')
}

/**
 * A local host module's namespace is rebuilt from its source exports. A package's cannot be: its
 * entry is built output, so parsing it would give an empty or incomplete shim.
 */
export function assertNamespaceRebuildable(hostId: string): void {
  if (!hostId.startsWith('src/')) {
    throw new Error(
      `Chat release reads the whole namespace of package "${hostId}" (import * as or export *); import the named bindings it uses instead`
    )
  }
}

function exportAlias(name: string): string {
  return IDENTIFIER_NAME.test(name) ? name : JSON.stringify(name)
}

/**
 * Makes every host import of a chat source external to the release: a static import reads
 * explicit bindings off `globalThis.__quirkyChatHost.require(id)`, a dynamic one calls
 * `.load(id)`, and chat stylesheet imports become empty because `chat.css` carries them.
 */
export function chatReleaseExternalsPlugin(
  options: ChatReleaseExternalsOptions = {}
): Plugin & { api: ChatReleaseExternalsApi } {
  const repoRoot = options.repoRoot ?? process.cwd()
  const stylesheet = options.stylesheet
  const hostPaths = new Map<string, string | null>()
  const injectedNames = new Map<string, readonly string[]>()
  let scan: ChatHostImports | null = null
  let entryFile: string | null = null

  // an entry outside the chat folder, such as a test fixture, is held to the same boundary
  const inBoundary = (file: string) => isChatSource(file, repoRoot) || file === entryFile

  // The marker keeps our own lookups from re-entering this plugin through an alias plugin; the
  // hostPaths mapping covers an alias that drops it, so callers always get a real path back.
  function resolverFor(context: ResolveContext): ChatImportResolver {
    return async (spec, importer) => {
      const resolved = await context.resolve(spec, importer, {
        skipSelf: true,
        custom: { [PLUGIN_NAME]: true }
      })
      if (resolved?.id.startsWith(HOST_MODULE_PREFIX)) {
        return hostPaths.get(resolved.id.slice(HOST_MODULE_PREFIX.length)) ?? null
      }
      return resolved?.id ?? null
    }
  }

  async function hostModuleSource(hostId: string, context: ResolveContext): Promise<string> {
    let names: Set<string> | '*' | readonly string[] | undefined = scan?.static.get(hostId)
    if (names === undefined) {
      names = INJECTED_HOST_NAMES[hostId]
      if (names === undefined) {
        throw new Error(`Chat release imports host module "${hostId}", which the scan did not find`)
      }
      injectedNames.set(hostId, names)
    }
    if (names === '*') {
      assertNamespaceRebuildable(hostId)
      const resolved = hostPaths.get(hostId)
      if (!resolved) {
        throw new Error(`Chat release cannot locate the source of host module "${hostId}"`)
      }
      names = await hostModuleExportNames(resolved, resolverFor(context))
    }
    const sorted = [...names].sort()
    const bindings = sorted.flatMap((name, index) => [
      `const v${index} = host[${JSON.stringify(name)}]`,
      `export { v${index} as ${exportAlias(name)} }`
    ])
    return [
      `const host = globalThis.__quirkyChatHost.require(${JSON.stringify(hostId)})`,
      ...bindings
    ].join('\n')
  }

  return {
    name: PLUGIN_NAME,
    enforce: 'pre',
    api: {
      requires() {
        const requires: Record<string, string[]> = {}
        for (const [id, names] of scan?.static ?? []) {
          if (names === '*') {
            requires[id] = ['*']
          } else if (names.size > 0) {
            requires[id] = [...names].sort()
          }
        }
        for (const id of scan?.dynamic ?? []) {
          requires[id] ??= ['*']
        }
        for (const [id, names] of injectedNames) {
          requires[id] = [...new Set([...(requires[id] ?? []), ...names])].sort()
        }
        return requires
      }
    },
    configResolved(config) {
      const libEntry = config.build.lib ? config.build.lib.entry : null
      entryFile = typeof libEntry === 'string' ? resolve(config.root, libEntry) : null
    },
    async buildStart() {
      const resolver = resolverFor(this)
      const imports = await scanChatHostImports(repoRoot, resolver)
      if (entryFile && !isChatSource(entryFile, repoRoot)) {
        await recordHostImports(imports, entryFile, repoRoot, resolver)
      }
      scan = imports
    },
    async resolveId(source, importer, resolveOptions) {
      if (
        !importer ||
        source.startsWith('\0') ||
        resolveOptions.custom?.[PLUGIN_NAME] ||
        !inBoundary(importer)
      ) {
        return null
      }
      const target = await classifyChatImport(source, importer, repoRoot, resolverFor(this))
      if (target.kind === 'style') {
        const resolved = stylesheet ? await resolverFor(this)(source, importer) : null
        return resolved && stripQuery(resolved) === stylesheet ? resolved : EMPTY_STYLE_ID
      }
      if (target.kind === 'chat') {
        return null
      }
      hostPaths.set(target.id, target.resolved)
      return `${HOST_MODULE_PREFIX}${target.id}`
    },
    async load(id) {
      // a package id can end in anything, so the module type is not left to the extension
      if (id === EMPTY_STYLE_ID) {
        return { code: 'export {}', moduleType: 'js' }
      }
      if (!id.startsWith(HOST_MODULE_PREFIX)) {
        return null
      }
      const code = await hostModuleSource(id.slice(HOST_MODULE_PREFIX.length), this)
      return { code, moduleType: 'js' }
    },
    async transform(code, id) {
      const file = stripQuery(id)
      if (!inBoundary(file) || !SCRIPT_FILE.test(file) || !code.includes('import(')) {
        return null
      }
      const refs = (await readImportRefs(file, code)).flatMap((ref) =>
        ref.kind === 'dynamic' ? [ref] : []
      )
      // rewriting from the end keeps earlier spans valid
      refs.sort((a, b) => b.start - a.start)
      let rewritten = code
      for (const ref of refs) {
        const target = await classifyChatImport(ref.spec, file, repoRoot, resolverFor(this))
        if (target.kind === 'host') {
          const load = `globalThis.__quirkyChatHost.load(${JSON.stringify(target.id)})`
          rewritten = rewritten.slice(0, ref.start) + load + rewritten.slice(ref.end)
        }
      }
      return rewritten === code ? null : { code: rewritten, map: null }
    }
  }
}
