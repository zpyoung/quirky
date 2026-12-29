import { assessCompatBoundaryImports } from './check-compat-boundary-imports.mjs'
import { collectModuleSpecifiers } from './static-module-specifiers.mjs'
import { isTestOnlySourcePath } from './test-only-source-path.mjs'

/** The file each plugin keeps its own records in, under `plugin-data/quirky.<name>/`. */
export const PLUGIN_STORES = {
  'code-intelligence': 'code-intelligence.db',
  evaluations: 'evaluations.db',
  issues: 'records.db',
  ownership: 'ownership.db',
  pipelines: 'pipelines.db',
  'project-resources': 'project-resources.db',
  workstreams: 'workstreams.db'
}

/**
 * Accesses that cannot use a provider contract yet, as `{ file, plugin, reason, until }`, where the
 * plugin is `host` for an import of the host's source. An entry that no longer matches anything fails
 * the check, so it goes when its access goes.
 */
export const PLUGIN_ACCESS_EXCEPTIONS = []

const PLUGIN_FILE = /^plugins\/([^/]+)\//
const AUTHOR_FILE = /^(?:plugins|examples)\//
const isStorybookPreview = (file) => file.startsWith('config/storybook/')

function ownerOf(file) {
  return PLUGIN_FILE.exec(file)?.[1] ?? null
}

function storePattern(plugin, store) {
  const name = store.replaceAll('.', String.raw`\.`)
  const folder = String.raw`(?:plugin-data|\.\.)['"\x60]?\s*[,/]\s*['"\x60]?quirky\.${plugin}\b`
  return new RegExp(String.raw`['"\x60/]${name}(?!\w)|${folder}`)
}

function storeListProblems(sources, manifests, stores) {
  const problems = []
  for (const [plugin, manifest] of manifests) {
    const stored = Object.hasOwn(stores, plugin)
    if (!stored && manifest.capabilities?.some(({ kind }) => kind === 'profile:own')) {
      problems.push(`plugins/${plugin}: name its private store in PLUGIN_STORES`)
    }
    const named = [...sources].some(
      ([file, text]) =>
        ownerOf(file) === plugin &&
        !isTestOnlySourcePath(file) &&
        text.includes(`'${stores[plugin]}'`)
    )
    if (stored && !named) {
      problems.push(
        `plugins/${plugin}: PLUGIN_STORES names ${stores[plugin]}, which it never opens`
      )
    }
  }
  return problems
}

/**
 * Finds code that reaches into a plugin instead of asking it: an import of its source from anywhere
 * else, or a read of its private store. Integration tests outside `plugins/` and benchmarks in
 * `config/experiments` or the pi-durable prototype may do both. Storybook previews may import
 * plugin modules but still cannot read private stores. Also finds plugins and examples that
 * import the host's source instead of the SDK.
 */
export function assessPluginPrivateAccess(
  sources,
  manifests,
  { stores = PLUGIN_STORES, exceptions = PLUGIN_ACCESS_EXCEPTIONS } = {}
) {
  const checked = new Map()
  const pluginImporters = new Map()
  for (const [file, contents] of sources) {
    if (isStorybookPreview(file)) {
      checked.set(file, contents)
    } else if (ownerOf(file) !== null || !isTestOnlySourcePath(file)) {
      checked.set(file, contents)
      pluginImporters.set(file, contents)
    }
  }
  const parsed = new Map()
  const specifiersFor = (file, contents) => {
    if (!parsed.has(file)) {
      parsed.set(file, collectModuleSpecifiers(file, contents))
    }
    return parsed.get(file)
  }
  const found = []
  const addImports = (files, folder, plugin) => {
    for (const message of assessCompatBoundaryImports(
      files,
      [{ folder, entries: [], importers: [] }],
      specifiersFor
    )) {
      found.push({ file: message.slice(0, message.indexOf(': ')), plugin, message })
    }
  }
  addImports(new Map([...sources].filter(([file]) => AUTHOR_FILE.test(file))), 'src', 'host')
  for (const plugin of new Set([...manifests.keys(), ...Object.keys(stores)])) {
    addImports(pluginImporters, `plugins/${plugin}`, plugin)
    if (!Object.hasOwn(stores, plugin)) {
      continue
    }
    const pattern = storePattern(plugin, stores[plugin])
    for (const [file, text] of checked) {
      if (ownerOf(file) !== plugin && pattern.test(text)) {
        const message = `${file}: the ${plugin} store is private; use its versioned requests`
        found.push({ file, plugin, message })
      }
    }
  }
  const excuses = (exception) => (access) =>
    access.file === exception.file && access.plugin === exception.plugin
  return [
    ...storeListProblems(sources, manifests, stores),
    ...exceptions
      .filter((exception) => !exception.reason || !exception.until)
      .map(({ file, plugin }) => `${file}: the ${plugin} exception needs a reason and an end`),
    ...exceptions
      .filter((exception) => !found.some(excuses(exception)))
      .map(({ file, plugin }) => `${file}: remove the unused ${plugin} exception`),
    ...found
      .filter((access) => !exceptions.some((exception) => excuses(exception)(access)))
      .map(({ message }) => message)
  ].sort()
}

const CODE = ['ts', 'tsx', 'mts', 'cts', 'js', 'mjs', 'cjs']
const codeUnder = (directories) =>
  directories.flatMap((directory) => CODE.map((extension) => `${directory}/*.${extension}`))
const storeNames = Object.values(PLUGIN_STORES).join('|').replaceAll('.', '[.]')

/** `git grep` searches that list every file the assessment has to read. */
export const PLUGIN_ACCESS_SEARCHES = [
  [
    `plugins/|plugin-data|${storeNames}`,
    ...codeUnder(['src', 'mobile', 'config']),
    ':(exclude)config/scripts/plugin-private-access.mjs',
    ':(exclude)config/experiments/*',
    ':(exclude)config/scripts/pi-durable-prototype/*'
  ],
  [`[.][.]|plugin-data|${storeNames}`, ...codeUnder(['plugins', 'examples'])]
]
