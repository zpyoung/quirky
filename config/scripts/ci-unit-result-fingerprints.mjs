import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runProcessSync } from '@quirky/process-host'
import { collectUnitDependencyGraph } from './ci-unit-dependency-graph.mjs'
import { discoverUnitFiles, UNIT_SETUP_FILES } from './ci-unit-files.mjs'
import { integrationGroup, writeAssignment } from './ci-shard-assignment.mjs'

export const FINGERPRINT_VERSION = 1

// Every suite runs with these, whatever it imports.
const GLOBAL_INPUTS = [
  'config/vitest.config.ts',
  'config/scripts/run-vitest.mjs',
  ...UNIT_SETUP_FILES
]
const GLOBAL_FILES =
  /^(?:package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|\.npmrc|config\/pnpmfile\.cjs|config\/\.bun-version|config\/patches\/.*|(?:config\/)?tsconfig[^/]*\.json|\.github\/workflows\/unit-tests\.yml|\.github\/actions\/(?:install-node-dependencies|prepare-native-runtime|restore-pnpm-verification)\/.*)$/
const SOURCE_FILE = /^(?:src|config|tests|mobile|plugins)\/.*\.(?:[cm]?[jt]s|[jt]sx|json)$/
const ASSET_ROOT = /^(?:src|config|tests|mobile|plugins|resources|skills|skill-guides)\//
// Suites whose verdict can depend on the clock, scheduling, chance or a real host.
const UNSTABLE_NAME =
  /(?:integration|live|e2e|electron|docker|node-pty|stress|soak|perf|benchmark|latency|timing|deadline|race|flak)/i
const UNSTABLE_SOURCE =
  /\b(?:Math\.random|randomUUID|randomBytes|performance\.now|hrtime|useRealTimers|setTimeout|setInterval|setImmediate|process\.(?:env|platform|arch|version|versions|cwd|pid)|fetch|WebSocket|localhost|127\.0\.0\.1)\b/

/** The first index in sorted `values` that is not before `target`. */
function lowerBound(values, target) {
  let low = 0
  let high = values.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (values[middle] < target) {
      low = middle + 1
    } else {
      high = middle
    }
  }
  return low
}

const digest = (parts) => createHash('sha256').update(parts.join('\n')).digest('hex')

/** Tracked files and their Git blob IDs, so content is compared without reading it again. */
export function trackedBlobs(root = process.cwd(), revision = 'HEAD') {
  const result = runProcessSync({
    program: 'git',
    args: ['ls-tree', '-r', '-z', revision],
    cwd: root,
    maxOutputBytes: 64 * 1024 * 1024
  })
  if (result.code !== 0 || result.outputTruncated) {
    throw new Error('Could not list tracked files')
  }
  return new Map(
    result.stdout
      .split('\0')
      .filter(Boolean)
      .map((line) => {
        const [header, file] = line.split('\t')
        return [file, header]
      })
  )
}

/** Forward edges: what each source imports, plus the files and directories it names by path. */
function inputsBySource({ reverse, pathReaders }) {
  const inputs = new Map()
  const add = (consumer, input) => {
    const known = inputs.get(consumer)
    if (known) {
      known.push(input)
    } else {
      inputs.set(consumer, [input])
    }
  }
  for (const edges of [reverse, pathReaders]) {
    for (const [input, consumers] of edges) {
      for (const consumer of consumers) {
        add(consumer, input)
      }
    }
  }
  return inputs
}

/**
 * Strongly connected components, dependencies first, so a component's digest can include the
 * finished digests of everything it reaches.
 */
function componentsDependenciesFirst(roots, inputsOf) {
  const order = new Map()
  const low = new Map()
  const componentOf = new Map()
  const components = []
  const stack = []
  for (const root of roots) {
    if (order.has(root)) {
      continue
    }
    const work = [{ node: root, next: 0 }]
    while (work.length > 0) {
      const frame = work.at(-1)
      const { node } = frame
      if (frame.next === 0) {
        order.set(node, order.size)
        low.set(node, order.get(node))
        stack.push(node)
      }
      const input = inputsOf(node)[frame.next++]
      if (input !== undefined) {
        if (!order.has(input)) {
          work.push({ node: input, next: 0 })
        } else if (!componentOf.has(input)) {
          low.set(node, Math.min(low.get(node), order.get(input)))
        }
        continue
      }
      work.pop()
      const parent = work.at(-1)
      if (parent) {
        low.set(parent.node, Math.min(low.get(parent.node), low.get(node)))
      }
      if (low.get(node) === order.get(node)) {
        const members = stack.splice(stack.lastIndexOf(node))
        for (const member of members) {
          componentOf.set(member, components.length)
        }
        components.push(members)
      }
    }
  }
  return { components, componentOf }
}

/**
 * Gives each unit test file a fingerprint of every input that can change its result, or the reason
 * no fingerprint can be trusted. Two equal fingerprints mean the same test code, the same reachable
 * sources resolved the same way, and the same configuration, dependencies and assets.
 */
export function fingerprintUnitResults({ files, graph, blobs, readSource, runtime }) {
  if (files.some((file) => !graph.files.has(file) || !blobs.has(file))) {
    throw new Error('A discovered test is missing from the dependency graph or from Git')
  }
  const inputs = inputsBySource(graph)
  const directories = new Map()
  const sortedBlobs = [...blobs.keys()].sort()
  const directoryDigest = (directory) => {
    if (!directories.has(directory)) {
      const entries = []
      for (
        let index = lowerBound(sortedBlobs, directory);
        sortedBlobs[index]?.startsWith(directory);
        index += 1
      ) {
        entries.push(`${sortedBlobs[index]} ${blobs.get(sortedBlobs[index])}`)
      }
      directories.set(directory, digest(entries))
    }
    return directories.get(directory)
  }
  const contentOf = (node) =>
    node.endsWith('/') ? directoryDigest(node) : (blobs.get(node) ?? null)
  const inputsOf = (node) => inputs.get(node) ?? []
  const { components, componentOf } = componentsDependenciesFirst(
    [...files, ...GLOBAL_INPUTS],
    inputsOf
  )

  const reachable = []
  components.forEach((members, index) => {
    const reached = new Set()
    let reason = null
    for (const member of members) {
      if (contentOf(member) === null) {
        reason ??= `untracked input ${member}`
      } else if (graph.opaque.has(member)) {
        reason ??= 'opaque dependency'
      } else if (graph.unresolved.has(member)) {
        reason ??= 'unresolved dependency'
      } else if (graph.ambientReaders.has(member)) {
        reason ??= 'filesystem, process or native access'
      }
      for (const input of inputsOf(member)) {
        const component = componentOf.get(input)
        if (component !== index) {
          reached.add(component)
        }
      }
    }
    for (const component of reached) {
      reason ??= reachable[component].reason
    }
    reachable.push({
      reason,
      digest: digest([
        ...members.map((member) => `${member} ${contentOf(member)}`).sort(),
        ...[...reached].map((component) => reachable[component].digest).sort()
      ])
    })
  })

  const globalDigest = digest([
    `v${FINGERPRINT_VERSION}`,
    JSON.stringify(runtime),
    // the setup files may use ambient access; every suite shares it, and their content is hashed here
    ...GLOBAL_INPUTS.map((file) => reachable[componentOf.get(file)].digest),
    ...sortedBlobs
      .filter(
        (file) => GLOBAL_FILES.test(file) || (ASSET_ROOT.test(file) && !SOURCE_FILE.test(file))
      )
      .map((file) => `${file} ${blobs.get(file)}`)
  ])
  const integration = new Set(integrationGroup(files, 2))
  return Object.fromEntries(
    files.map((file) => {
      const { digest: inputsDigest, reason } = reachable[componentOf.get(file)]
      const unstable =
        integration.has(file) || UNSTABLE_NAME.test(posix.basename(file))
          ? 'integration or timing suite'
          : UNSTABLE_SOURCE.test(readSource(file))
            ? 'clock, chance or host access in the test'
            : null
      return [
        file,
        {
          fingerprint: digest([globalDigest, file, inputsDigest]),
          ...((reason ?? unstable) && { ineligible: reason ?? unstable })
        }
      ]
    })
  )
}

async function main(output, env = process.env) {
  const started = performance.now()
  const { readFileSync } = await import('node:fs')
  const graph = collectUnitDependencyGraph()
  const graphMs = Math.round(performance.now() - started)
  const files = discoverUnitFiles()
  const runtime = {
    image: `${env.ImageOS ?? 'unknown'}-${env.ImageVersion ?? 'unknown'}`,
    platform: process.platform,
    arch: process.arch,
    node: process.versions.node
  }
  const fingerprints = fingerprintUnitResults({
    files,
    graph,
    blobs: trackedBlobs(),
    readSource: (file) => readFileSync(file, 'utf8'),
    runtime
  })
  writeAssignment(output, { version: FINGERPRINT_VERSION, runtime, files: fingerprints })
  const eligible = Object.values(fingerprints).filter((entry) => !entry.ineligible).length
  console.log(
    `Fingerprinted ${eligible} of ${files.length} unit files in ${Math.round(performance.now() - started)} ms (dependency graph ${graphMs} ms)`
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv[2] ?? 'ci-shards/unit-fingerprints.json')
}
