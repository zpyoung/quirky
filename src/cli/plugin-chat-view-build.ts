import { lstat, mkdir, writeFile } from 'node:fs/promises'
import { dirname, join, posix, resolve } from 'node:path'
import type { BuildOptions, OutputFile, Plugin, build as bundle } from 'esbuild'
import type { PluginChatViewContribution } from '../shared/plugins/plugin-agent-manifest'
import {
  CHAT_VIEW_KIT_GLOBAL,
  CHAT_VIEW_KIT_MODULE_IDS,
  CHAT_VIEW_KIT_PACKAGE,
  CHAT_VIEW_REQUIRES_FILE,
  REACT_INTERNALS_MARKERS
} from '../shared/plugins/plugin-chat-view'

const HOST_NAMESPACE = 'quirky-chat-view-kit'
const PARTS_NAMESPACE = 'quirky-chat-view-kit-parts'
// Tree shaking drops this export unless the view uses the kit's namespace object itself.
const WHOLE_KIT = '__quirkyWholeChatViewKit'
const KIT_MODULE_FILTER = new RegExp(
  `^(?:${CHAT_VIEW_KIT_MODULE_IDS.map((id) => id.replace(/[/.]/g, '\\$&')).join('|')})$`
)
const REACT_COPY = /(?:^|\/)node_modules\/(?:react|react-dom)\//
// esbuild prints every import it leaves external in this shape, at the start of a line.
const IMPORTED =
  /^(?:import|export)\s+((?:[\w$]+\s*,\s*)?(?:\*\s+as\s+[\w$]+|\{[^}]*\}|[\w$]+))\s+from\s+"([^"]+)";/gm
const REQUIRED = /\b__require\("([^"]+)"\)/g

function reactCopyError(where: string): Error {
  return new Error(
    `The chat view bundles its own copy of React (${where}). Import only ` +
      `${CHAT_VIEW_KIT_MODULE_IDS.join(', ')}; Quirky supplies those.`
  )
}

/** The names one import clause takes from its module; `*` when it takes the whole module. */
function importedNames(clause: string): string[] {
  const braces = /\{([^}]*)\}/.exec(clause)
  const names = (braces?.[1] ?? '')
    .split(',')
    .map((name) => name.trim().split(/\s+as\s+/)[0]!)
    .filter((name) => name !== '')
  const rest = clause.replace(/\{[^}]*\}/, '')
  if (rest.includes('*')) {
    names.push('*')
  } else if (/[\w$]/.test(rest)) {
    names.push('default')
  }
  return names
}

function requiredNames(code: string): string[] {
  const kit: ReadonlySet<string> = new Set(CHAT_VIEW_KIT_MODULE_IDS)
  const found = new Set<string>()
  for (const [, clause, id] of code.matchAll(IMPORTED)) {
    if (kit.has(id!)) {
      importedNames(clause!).forEach((name) => found.add(`${id}#${name}`))
    }
  }
  for (const [, id] of code.matchAll(REQUIRED)) {
    if (kit.has(id!)) {
      found.add(`${id}#*`)
    }
  }
  return [...found].sort()
}

const leaveKitImports: Plugin = {
  name: 'quirky-chat-view-kit-imports',
  setup(build) {
    build.onResolve({ filter: KIT_MODULE_FILTER }, ({ path }) => ({ path, external: true }))
  }
}

const readKitFromGlobal: Plugin = {
  name: 'quirky-chat-view-kit-global',
  setup(build) {
    build.onResolve({ filter: KIT_MODULE_FILTER }, ({ path }) => ({
      path,
      namespace: HOST_NAMESPACE
    }))
    build.onLoad({ filter: /.*/, namespace: HOST_NAMESPACE }, ({ path }) => ({
      contents: `module.exports = globalThis.${CHAT_VIEW_KIT_GLOBAL}[${JSON.stringify(path)}]`,
      loader: 'js'
    }))
  }
}

function wholeKitError(cause?: unknown): Error {
  return new Error(
    `The chat view takes all of ${CHAT_VIEW_KIT_PACKAGE}, so Quirky can't tell which parts it ` +
      `needs. Import them by name: import { ChatHeader } from '${CHAT_VIEW_KIT_PACKAGE}'`,
    { cause }
  )
}

/**
 * The `module#name` entries for the parts a view reaches as `kit.Name`, given the ones it imports by
 * name. Throws when the view uses the kit some other way, so its parts can't be listed.
 */
async function namespaceKitParts(
  options: BuildOptions,
  build: typeof bundle,
  requires: readonly string[]
): Promise<string[]> {
  const prefix = `${CHAT_VIEW_KIT_PACKAGE}#`
  const named = requires
    .filter((entry) => entry.startsWith(prefix))
    .map((entry) => entry.slice(prefix.length))
    .filter((name) => name !== '*')
  if (named.includes('default')) {
    throw wholeKitError()
  }
  // A stand-in exporting only the named parts, so esbuild reports each other `kit.Name` it reads.
  const standIn: Plugin = {
    name: 'quirky-chat-view-kit-parts',
    setup(setup) {
      setup.onResolve({ filter: KIT_MODULE_FILTER }, ({ path }) =>
        path === CHAT_VIEW_KIT_PACKAGE
          ? { path, namespace: PARTS_NAMESPACE }
          : { path, external: true }
      )
      setup.onLoad({ filter: /.*/, namespace: PARTS_NAMESPACE }, () => ({
        contents: [WHOLE_KIT, ...named].map((name) => `export const ${name} = 1`).join('\n'),
        loader: 'js'
      }))
    }
  }
  const result = await build({
    ...options,
    plugins: [standIn],
    // Promoted so a read inside a dependency is reported too.
    logOverride: { 'import-is-undefined': 'warning' },
    logLevel: 'silent',
    logLimit: 0
  }).catch((error: unknown) => {
    throw wholeKitError(error)
  })
  if (result.outputFiles?.some((file) => file.text.includes(WHOLE_KIT))) {
    throw wholeKitError()
  }
  return result.warnings.flatMap(({ id, text }) => {
    const name = /^Import "([^"]+)"/.exec(text)?.[1]
    return id === 'import-is-undefined' && text.includes(PARTS_NAMESPACE) && name
      ? [`${prefix}${name}`]
      : []
  })
}

function checkInputs(inputs: readonly string[]): void {
  for (const input of inputs) {
    if (input.startsWith(`${HOST_NAMESPACE}:`)) {
      continue
    }
    if (REACT_COPY.test(input)) {
      throw reactCopyError(input)
    }
    if (
      (!input.startsWith('src/') &&
        !input.startsWith('node_modules/') &&
        !input.startsWith('sdk/')) ||
      /(^|\/)electron(\/|$)/.test(input)
    ) {
      throw new Error(`Unsupported plugin import ${input}`)
    }
  }
}

async function buildView(
  root: string,
  stage: string,
  view: PluginChatViewContribution,
  build: typeof bundle
): Promise<void> {
  const source = `src/chat-view/${view.id}.tsx`
  if (
    !(await lstat(join(root, 'src', 'chat-view'))).isDirectory() ||
    !(await lstat(join(root, source))).isFile()
  ) {
    throw new Error(`Expected a regular file at ${source}`)
  }
  const options = {
    absWorkingDir: resolve(root),
    entryPoints: [source],
    outfile: join(stage, view.entry),
    bundle: true,
    platform: 'browser',
    format: 'esm',
    target: 'es2022',
    jsx: 'automatic',
    jsxDev: false,
    define: { 'process.env.NODE_ENV': '"production"' },
    loader: { '.png': 'dataurl', '.svg': 'dataurl', '.woff2': 'dataurl' },
    metafile: true,
    write: false
  } satisfies BuildOptions
  const script = (files: readonly OutputFile[]): OutputFile | undefined =>
    files.find((file) => !file.path.endsWith('.css'))

  // Built twice: the first leaves the imports in place, which is where their names can be read.
  const probe = await build({ ...options, plugins: [leaveKitImports] })
  checkInputs(Object.keys(probe.metafile.inputs))
  const imported = requiredNames(script(probe.outputFiles)?.text ?? '')
  const reached = await namespaceKitParts(options, build, imported)
  const requires = [...new Set([...imported, ...reached])].sort()

  const output = await build({ ...options, plugins: [readKitFromGlobal] })
  const code = script(output.outputFiles)
  const styles = output.outputFiles.filter((file) => file.path.endsWith('.css'))
  if (!code || output.outputFiles.length !== 1 + styles.length || styles.length > 1) {
    throw new Error('A chat view must build to one ES module and at most one stylesheet')
  }
  if (REACT_INTERNALS_MARKERS.some((marker) => code.text.includes(marker))) {
    throw reactCopyError(source)
  }
  const exported = Object.values(output.metafile.outputs).flatMap((file) => file.exports)
  if (!exported.includes('ChatView') || !exported.includes('chatViewKit')) {
    throw new Error(`${source} must export chatViewKit and ChatView`)
  }
  const style = styles[0]
  if (style && !view.style) {
    throw new Error(`${source} imports CSS, but chat view "${view.id}" declares no style`)
  }
  if (!style && view.style) {
    throw new Error(`Chat view "${view.id}" declares a style, but ${source} imports no CSS`)
  }
  await mkdir(dirname(join(stage, view.entry)), { recursive: true })
  await writeFile(join(stage, view.entry), code.contents, { flag: 'wx' })
  if (style && view.style) {
    await mkdir(dirname(join(stage, view.style)), { recursive: true })
    await writeFile(join(stage, view.style), style.contents, { flag: 'wx' })
  }
  await writeFile(
    join(stage, posix.dirname(view.entry), CHAT_VIEW_REQUIRES_FILE),
    `${JSON.stringify(requires, null, 2)}\n`
  )
}

/** Builds each declared chat view into the release stage: its module, its style and the list of
 *  names it needs from Quirky. Fails when a view would carry its own copy of React. */
export async function buildPluginChatViews(input: {
  root: string
  stage: string
  views: readonly PluginChatViewContribution[]
  build: typeof bundle
}): Promise<void> {
  const { root, stage, views, build } = input
  if (new Set(views.map((view) => posix.dirname(view.entry))).size !== views.length) {
    throw new Error(
      `Each chat view needs its own folder, since each writes a ${CHAT_VIEW_REQUIRES_FILE}`
    )
  }
  for (const view of views) {
    await buildView(root, stage, view, build)
  }
}
