import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { posix } from 'node:path'

const ROUTING =
  /^(?:\.github\/workflows\/pr\.yml$|config\/scripts\/pr-(?:code-change-scope|package-test-paths|runtime-comparison|check-plan|merge-diff|platform-scope|tool-scope|mac-release-scope|distribution-scope|visual-scope)[.-])/
const INSTALL =
  /^(?:\.github\/actions\/(?:install-node-dependencies|restore-pnpm-verification|prepare-native-runtime)\/|\.npmrc$|config\/pnpmfile\.cjs$)/
const PATCH = /^config\/patches\//
const ROOT = /^(?:package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml)$/
const PACKAGE_MANIFEST = /\/package\.json$/
const LOCAL = /^(?:mobile\/|(?:examples\/)?plugins\/[^/]+\/|src\/packages\/[^/]+\/)/
const LOCAL_RESOLVER = /(?:^|\/)(?:pnpm-workspace\.yaml|pnpm-lock\.yaml|\.npmrc|pnpmfile\.cjs)$/
const STORYBOOK = 'config/storybook/vitest.config.ts'
const ROOT_CONFIG = 'config/vitest.config.ts'
const DISCOVERY = 'config/scripts/ci-unit-files.mjs'
const ENGINE = /^config\/scripts\/(?:ci-unit-|vitest-|run-vitest(?:[.-]|$))/
const TEST_FILE = /\.(?:test|node-test|spec)\.[cm]?[jt]sx?$/
const SAFE = /^[\w@.+/-]+$/
const DEPENDENCIES = ['dependencies', 'optionalDependencies']
const DEPENDENCY_FIELDS = [...DEPENDENCIES, 'devDependencies']
const WORKSPACE_POLICIES = new Set([
  'minimumReleaseAge',
  'minimumReleaseAgeExclude',
  'patchedDependencies'
])
const ONLY_METADATA = new Set([
  'version',
  'description',
  'author',
  'homepage',
  'keywords',
  'license',
  'repository',
  'bugs',
  'contributors',
  'funding',
  'lint-staged',
  'reactDoctor'
])
const NATIVE =
  /(?:^|[/-])(?:electron(?:-builder|-vite|-updater)?|node-gyp|prebuild(?:-install)?|node-pty|cpu-features|koffi|transcribe-cpp|watcher|ripgrep|better-sqlite3|napi|native)(?:$|[@/-])/i

// Production code is bundled from devDependencies too. Only explicitly non-shipping roots
// may be omitted; their transitive packages still count if any shipped root reaches them.
const DEV_ONLY =
  /^(?:@types\/[^/]+|@storybook\/[^/]+|storybook|@testing-library\/[^/]+|@vitest\/[^/]+|vitest|happy-dom|msw|playwright(?:-core)?|husky|lint-staged|i18next-cli|oxfmt|oxlint(?:-plugin-[\w-]+)?)$/
const TEST_ENGINE =
  /^(?:@testing-library\/[^/]+|@vitest\/[^/]+|vitest|vite|happy-dom|msw|bun|yaml|tsx)$/

const keys = (object) => Object.keys(object ?? {})
const entries = (object) => Object.entries(object ?? {})
const changedKeys = (a, b) =>
  [...new Set([...keys(a), ...keys(b)])].filter((key) => !isDeepStrictEqual(a?.[key], b?.[key]))
const omit = (object, omitted) =>
  Object.fromEntries(entries(object).filter(([key]) => !omitted.has(key)))
const assert = (condition) => {
  if (!condition) {
    throw new Error('Incomplete runtime comparison evidence')
  }
}
const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

function gitTree(ref, cwd) {
  const git = (args, input) =>
    execFileSync('git', args, { cwd, input, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
  assert(/^[a-f\d]{40,64}$/.test(ref))
  assert(git(['cat-file', '-t', ref]).trim() === 'commit')
  const cache = new Map()
  return {
    list: () => git(['ls-tree', '-rz', '--name-only', ref]).split('\0').filter(Boolean),
    read(path) {
      assert(SAFE.test(path) && !path.split('/').includes('..'))
      if (!cache.has(path)) {
        const content = git(['cat-file', '--batch'], `${ref}:${path}\n`)
        const headerEnd = content.indexOf('\n')
        const header = content.slice(0, headerEnd)
        assert(header.endsWith(' missing') || /^[a-f\d]+ blob \d+$/.test(header))
        cache.set(path, header.endsWith(' missing') ? undefined : content.slice(headerEnd + 1, -1))
      }
      return cache.get(path)
    }
  }
}

function parseYaml(text) {
  assert(typeof text === 'string')
  return globalThis.Bun.YAML.parse(text)
}

function lockfile(tree) {
  const text = tree.read('pnpm-lock.yaml')
  assert(typeof text === 'string')
  // pnpm 12 prefixes its project lock with the pinned package-manager lock document.
  const documents = text
    .split(/^---[ \t]*(?:\r?\n|$)/m)
    .filter((document) => document.trim())
    .map(parseYaml)
  assert(documents.length === 1 || documents.length === 2)
  const lock = documents.at(-1)
  assert(
    String(lock?.lockfileVersion) === '9.0' && record(lock.importers) && record(lock.importers['.'])
  )
  assert(record(lock.packages ?? {}) && record(lock.snapshots ?? {}))
  return { lock, manager: documents.length === 2 ? documents[0] : undefined }
}

function json(tree, path) {
  const text = tree.read(path)
  if (text === undefined) {
    return undefined
  }
  const value = JSON.parse(text)
  assert(record(value))
  return value
}

function graph({ lock, tree, patches }, roots) {
  const packages = new Map()
  const edges = new Map()
  const visited = new Set()
  function resolve(name, reference, importer, optional) {
    const version = typeof reference === 'string' ? reference : reference?.version
    assert(typeof version === 'string' && version.length > 0)
    if (version.startsWith('link:')) {
      const path = posix.normalize(posix.join(importer, version.slice(5)))
      assert(lock.importers[path])
      walkImporter(path, DEPENDENCIES, () => true)
      return
    }
    // npm aliases are stored as fully qualified name@version keys, unlike ordinary edges.
    const snapshot = Object.hasOwn(lock.snapshots ?? {}, version) ? version : `${name}@${version}`
    const identity = snapshot.split('(', 1)[0]
    const metadata = lock.packages?.[identity]
    const node = lock.snapshots?.[snapshot]
    assert(record(metadata) && record(node))
    const packageName = identity.slice(0, identity.indexOf('@', 1))
    assert(packageName && !version.startsWith('file:'))
    const patchPath = patches[identity] ?? patches[packageName]
    const patch = patchPath === undefined ? undefined : tree.read(patchPath)
    assert(patchPath === undefined || patch !== undefined)
    const native = Boolean(
      optional ||
      NATIVE.test(packageName) ||
      metadata.os ||
      metadata.cpu ||
      metadata.libc ||
      metadata.requiresBuild
    )
    const seen = packages.get(snapshot)
    if (seen) {
      seen.native ||= native
      return
    }
    packages.set(snapshot, {
      metadata,
      node,
      patch,
      patchHash: lock.patchedDependencies?.[identity] ?? lock.patchedDependencies?.[packageName],
      native
    })
    for (const field of DEPENDENCIES) {
      for (const [child, target] of entries(node[field])) {
        resolve(child, target, importer, field === 'optionalDependencies')
      }
    }
  }
  function walkImporter(path, fields, include) {
    const visit = `${path}:${fields.length}`
    if (visited.has(visit)) {
      return
    }
    visited.add(visit)
    for (const field of fields) {
      for (const [name, target] of entries(lock.importers[path][field])) {
        if (include(field, name)) {
          edges.set(`${path}:${field}:${name}`, target)
          resolve(name, target, path, field === 'optionalDependencies')
        }
      }
    }
  }
  for (const path of keys(lock.importers)) {
    if (roots === 'shipped') {
      walkImporter(
        path,
        DEPENDENCY_FIELDS,
        (field, name) => field !== 'devDependencies' || !DEV_ONLY.test(name)
      )
    } else if (path === '.') {
      walkImporter(path, DEPENDENCY_FIELDS, (_field, name) => TEST_ENGINE.test(name))
    }
  }
  return { packages, edges }
}

function resolution(files, before, after, result) {
  const snapshot = (tree) => {
    const { lock, manager } = lockfile(tree)
    const workspace = parseYaml(tree.read('pnpm-workspace.yaml'))
    const manifest = json(tree, 'package.json')
    assert(record(workspace) && record(manifest) && record(workspace.patchedDependencies ?? {}))
    return {
      tree,
      lock,
      manager,
      workspace,
      manifest,
      patches: workspace.patchedDependencies ?? {}
    }
  }
  const a = snapshot(before)
  const b = snapshot(after)
  const resolverChange =
    files.some((file) => INSTALL.test(file) && before.read(file) !== after.read(file)) ||
    !isDeepStrictEqual(a.manager, b.manager) ||
    !isDeepStrictEqual(
      omit(a.workspace, WORKSPACE_POLICIES),
      omit(b.workspace, WORKSPACE_POLICIES)
    ) ||
    !isDeepStrictEqual(
      omit(a.lock, new Set(['importers', 'packages', 'snapshots', 'patchedDependencies'])),
      omit(b.lock, new Set(['importers', 'packages', 'snapshots', 'patchedDependencies']))
    ) ||
    !isDeepStrictEqual(keys(a.lock.importers).sort(), keys(b.lock.importers).sort()) ||
    keys(a.lock.importers).some(
      (path) =>
        !isDeepStrictEqual(
          omit(a.lock.importers[path], new Set(DEPENDENCY_FIELDS)),
          omit(b.lock.importers[path], new Set(DEPENDENCY_FIELDS))
        )
    )
  if (resolverChange) {
    result.runtime = result.native = result.tooling = true
    return
  }
  if (
    files.some(
      (file) =>
        PATCH.test(file) &&
        ![...Object.values(a.patches), ...Object.values(b.patches)].includes(file)
    )
  ) {
    result.runtime = result.native = result.tooling = true
    return
  }
  const sharedInputs = [
    ...new Set([
      ...keys(a.lock.importers).map((path) =>
        path === '.' ? 'package.json' : `${path}/package.json`
      ),
      ...keys(b.lock.importers).map((path) =>
        path === '.' ? 'package.json' : `${path}/package.json`
      )
    ])
  ].filter((path) => files.includes(path))
  let e2eLauncherChanged = false
  for (const path of sharedInputs) {
    const prev = json(before, path)
    const next = json(after, path)
    assert(prev && next)
    for (const field of changedKeys(prev, next)) {
      if (ONLY_METADATA.has(field)) {
        continue
      }
      if (field === 'devDependencies') {
        for (const name of changedKeys(prev.devDependencies, next.devDependencies)) {
          result.runtime ||= !DEV_ONLY.test(name)
          result.native ||= NATIVE.test(name)
          result.tooling ||= TEST_ENGINE.test(name)
        }
      } else if (field === 'scripts') {
        for (const script of changedKeys(prev.scripts, next.scripts)) {
          if (/^(?:test:storybook|storybook)(?::|$)/.test(script)) {
            continue
          }
          if (/^test:e2e(?::|$)/.test(script)) {
            e2eLauncherChanged = true
            continue
          }
          if (/^(?:test|prepare|preinstall|install|postinstall)(?::|$)/.test(script)) {
            result.tooling = true
          } else if (/^(?:check|lint|format|typecheck)(?::|$)/.test(script)) {
            continue
          }
          if (!/^test(?::|$)/.test(script)) {
            result.runtime = true
            result.native ||= /(?:install|native|electron|rebuild)/i.test(script)
          }
        }
      } else {
        result.runtime = true
        if (field === 'exports' || field === 'imports' || field === 'name' || field === 'type') {
          result.tooling = true
        }
        if (field !== 'version' && field !== 'dependencies') {
          result.native = true
        }
      }
    }
  }
  const shippedA = graph(a, 'shipped')
  const shippedB = graph(b, 'shipped')
  if (!isDeepStrictEqual(shippedA, shippedB)) {
    result.runtime = true
    for (const [key, node] of shippedA.packages) {
      const other = shippedB.packages.get(key)
      result.native ||= Boolean((node.native || other?.native) && !isDeepStrictEqual(node, other))
    }
    for (const [key, node] of shippedB.packages) {
      result.native ||= node.native && !shippedA.packages.has(key)
    }
  }
  result.tooling ||= !isDeepStrictEqual(graph(a, 'engine'), graph(b, 'engine'))
  if (!result.runtime && !result.tooling && !result.native) {
    result.isolated.push(
      ...files.filter(
        (file) =>
          (file !== 'package.json' || !e2eLauncherChanged) &&
          (ROOT.test(file) || PATCH.test(file) || sharedInputs.includes(file))
      )
    )
  }
}

function isLocalManifest(file, before, after, result) {
  const prev = json(before, file)
  const next = json(after, file)
  const fields = changedKeys(prev, next)
  const mobile = file.startsWith('mobile/')
  const localPath = mobile || /^(?:examples\/)?plugins\/[^/]+\//.test(file)
  const dependencyNames = DEPENDENCY_FIELDS.flatMap((field) =>
    changedKeys(prev?.[field], next?.[field])
  )
  const workspaceLink = dependencyNames.some((name) =>
    [prev, next].some((manifest) =>
      DEPENDENCY_FIELDS.some((field) => {
        const value = manifest?.[field]?.[name] ?? ''
        return (
          value.startsWith('workspace:') ||
          (/^(?:link|file):/.test(value) && (!mobile || /(?:^|[:/])src\/packages\//.test(value)))
        )
      })
    )
  )
  if (mobile && !workspaceLink) {
    return true
  }
  const local =
    localPath &&
    !workspaceLink &&
    !fields.some((field) =>
      /^(?:optionalDependencies|peerDependencies|peerDependenciesMeta|pnpm|packageManager|overrides|resolutions)$/.test(
        field
      )
    ) &&
    !dependencyNames.some((name) => NATIVE.test(name)) &&
    !changedKeys(prev?.scripts, next?.scripts).some((script) =>
      /^(?:prepare|preinstall|install|postinstall)$/.test(script)
    ) &&
    !fields.some(
      (field) => /^(?:exports|imports|main|module|type|bin|name)$/.test(field) && prev && next
    )
  if (local) {
    return true
  }
  result.compare = result.runtime = true
  result.native ||=
    dependencyNames.some((name) => NATIVE.test(name)) ||
    fields.includes('optionalDependencies') ||
    fields.includes('scripts')
  result.tooling ||= fields.some((field) =>
    /^(?:exports|imports|name|type|peerDependencies|peerDependenciesMeta)$/.test(field)
  )
  return false
}

// Read only declarative lists from both revisions; do not execute code from a PR in the router.
// Other changes to discovery, or a format we do not understand, are not provably equivalent.
function discover(tree) {
  const text = tree.read(DISCOVERY)
  assert(text)
  const matchList = (name) => {
    const pattern = new RegExp(`^export const ${name} = \\[([\\s\\S]*?)^\\]`, 'm')
    const match = text.match(pattern)
    assert(match)
    return { pattern, body: match[1].replace(/^\s*\/\/.*$/gm, '') }
  }
  const include = matchList('UNIT_INCLUDE')
  const exclude = matchList('UNIT_EXCLUDE')
  const setup = matchList('UNIT_SETUP_FILES')
  const wirePath = text.match(/^export const CROSS_VERSION_WIRE_DIR = '([^']+)'$/m)?.[1]
  const literal = (body) =>
    body
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => {
        const plain = entry.match(/^'([^']+)'$/)?.[1]
        assert(plain)
        return plain
      })
  const compile = (pattern) => {
    assert(/^[\w@.*?/-]+$/.test(pattern))
    return new globalThis.Bun.Glob(pattern)
  }
  const includes = literal(include.body).map(compile)
  assert(/^\s*\.\.\.defaultExclude,/.test(exclude.body))
  const sharedExcludes = exclude.body.replace(/^\s*\.\.\.defaultExclude,/, '')
  if (sharedExcludes.includes('`${CROSS_VERSION_WIRE_DIR}**`')) {
    assert(wirePath)
  }
  const excludes = literal(
    sharedExcludes.replace('`${CROSS_VERSION_WIRE_DIR}**`', `'${wirePath}**'`)
  ).map(compile)
  // Vite's default excludes are tied to the separately compared test-engine graph.
  const tracked = new Set(tree.list())
  const inventory = new Set(
    [...tracked].filter(
      (path) =>
        !/(?:^|\/)(?:node_modules|\.git)(?:\/|$)/.test(path) &&
        includes.some((glob) => glob.match(path)) &&
        !excludes.some((glob) => glob.match(path))
    )
  )
  return {
    inventory,
    tracked,
    setup: literal(setup.body),
    implementation: text.replace(include.pattern, '').replace(exclude.pattern, '')
  }
}

function discoveryChange(files, before, after) {
  const a = discover(before)
  const b = discover(after)
  const dropped = []
  const changed = new Set(files)
  for (const path of a.inventory) {
    if (!b.inventory.has(path) && b.tracked.has(path)) {
      dropped.push(path)
    }
  }
  const tooling =
    dropped.length > 0 ||
    a.implementation !== b.implementation ||
    !isDeepStrictEqual(a.setup, b.setup) ||
    [...b.inventory].some(
      (path) => !a.inventory.has(path) && (!changed.has(path) || a.tracked.has(path))
    )
  return { tooling, dropped }
}

function setupInputs(imports) {
  const text = readFileSync(new URL('./ci-unit-files.mjs', import.meta.url), 'utf8')
  const setup = text.match(/^export const UNIT_SETUP_FILES = \[([\s\S]*?)^\]/m)?.[1]
  const inputs = new Set([
    ROOT_CONFIG,
    DISCOVERY,
    ...[...(setup ?? '').matchAll(/'(config\/scripts\/[\w./-]+)'/g)].map((match) => match[1])
  ])
  let pending = [...inputs]
  while (pending.length) {
    const found = imports(pending)
    pending = [...found].filter((file) => !inputs.has(file))
    for (const file of pending) {
      inputs.add(file)
    }
  }
  return inputs
}

export function runtimeComparison({ files, base, source, cwd, imports }) {
  const result = { runtime: false, native: false, tooling: false, compare: false, isolated: [] }
  if (!files.length) {
    return result
  }
  const hasResolution = files.some(
    (file) =>
      ROOT.test(file) ||
      INSTALL.test(file) ||
      PATCH.test(file) ||
      /^src\/packages\/[^/]+\/package\.json$/.test(file)
  )
  const hasLocal = files.some(
    (file) => LOCAL.test(file) && (PACKAGE_MANIFEST.test(file) || LOCAL_RESOLVER.test(file))
  )
  let setup
  try {
    setup = setupInputs(imports)
  } catch {
    setup = new Set()
    result.compare = result.tooling = true
  }
  const ordinaryInputs = files.filter(
    (file) =>
      file !== DISCOVERY &&
      file !== STORYBOOK &&
      (setup.has(file) || (ENGINE.test(file) && !TEST_FILE.test(file)))
  )
  const discoveryChanged = files.includes(DISCOVERY)
  const storybookChanged = files.includes(STORYBOOK)
  const routing = files.filter((file) => ROUTING.test(file))
  result.compare ||=
    hasResolution ||
    ordinaryInputs.length > 0 ||
    discoveryChanged ||
    storybookChanged ||
    routing.length > 0
  result.tooling ||= ordinaryInputs.length > 0 || (storybookChanged && setup.has(STORYBOOK))
  result.isolated.push(...routing)
  if (storybookChanged && !result.tooling) {
    result.isolated.push(STORYBOOK)
  }
  let dropped = []
  if (hasResolution || hasLocal || discoveryChanged) {
    try {
      const before = gitTree(base, cwd)
      const after = gitTree(source, cwd)
      if (discoveryChanged) {
        const discovery = discoveryChange(files, before, after)
        dropped = discovery.dropped
        result.tooling ||= discovery.tooling
        if (!result.tooling) {
          result.isolated.push(DISCOVERY)
        }
      }
      if (hasResolution) {
        resolution(files, before, after, result)
      }
      for (const file of files) {
        if (!LOCAL.test(file)) {
          continue
        }
        if (PACKAGE_MANIFEST.test(file)) {
          if (
            !/^src\/packages\/[^/]+\/package\.json$/.test(file) &&
            isLocalManifest(file, before, after, result)
          ) {
            result.isolated.push(file)
          }
        } else if (LOCAL_RESOLVER.test(file)) {
          // Mobile owns a separate install; plugin/package-local resolver hooks are not
          // automatically proven isolated from the root workspace or its packed consumers.
          if (file.startsWith('mobile/')) {
            result.isolated.push(file)
          } else {
            result.compare = result.runtime = result.native = true
          }
        }
      }
    } catch {
      result.compare = result.tooling = true
      if (hasResolution || hasLocal) {
        result.runtime = result.native = true
      }
    }
  }
  // A full run uses the merge inventory and therefore cannot cover a still-tracked
  // test dropped from that inventory. Reject the plan rather than routing it full.
  if (dropped.length) {
    throw new Error(
      `Ordinary unit discovery dropped still-tracked tests: ${dropped.map((path) => JSON.stringify(path)).join(', ')}`
    )
  }
  result.isolated = [...new Set(result.isolated)]
    .filter((file) => SAFE.test(file) && !file.startsWith('/') && !file.split('/').includes('..'))
    .sort()
  return result
}
