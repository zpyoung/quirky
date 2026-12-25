import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createContext, runInContext } from 'node:vm'
import { gzipSync } from 'node:zlib'
import { runProcessSync } from '@quirky/process-host'
import { build } from 'esbuild'

const ROOT = import.meta.dirname
const CHORD_PACKAGES = [
  '@earendil-works/chord',
  '@earendil-works/pi-schema',
  '@earendil-works/pi-telemetry'
]

const ARM_ENTRIES = {
  'cursor-reads': './src/arms/cursor-reads.ts',
  'native-subscription': './src/arms/native-subscription.ts',
  'chord-watch': './src/arms/chord-watch.ts',
  'chord-delta': './src/arms/chord-delta.ts',
  'output-native': './src/output/native-output-tail.ts',
  'output-chord': './src/output/chord-output-tail.ts'
}

/** The files a decision would add or drop. Everything else is shared by both sides. */
const MECHANISM_FILES = {
  'native-subscription': {
    reference: ['src/arms/cursor-reads.ts', 'src/arms/run-list-pages.ts'],
    candidate: [
      'src/arms/run-subscriptions.ts',
      'src/arms/run-projection.ts',
      'src/arms/frame-codec.ts',
      'src/arms/frame-delivery.ts',
      'src/arms/changed-record-frames.ts',
      'src/arms/latest-frame-delivery.ts'
    ]
  },
  watch: {
    reference: ['src/arms/latest-frame-delivery.ts'],
    candidate: ['src/arms/chord-watch-delivery.ts']
  },
  delta: {
    reference: ['src/arms/changed-record-frames.ts'],
    candidate: ['src/arms/chord-delta-frames.ts']
  },
  output: {
    reference: ['src/output/native-output-tail.ts'],
    candidate: ['src/output/chord-output-tail.ts']
  }
}

const MODULE_PROBES = {
  watch: `
    import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
    import { Watch } from '@earendil-works/chord/watch'
    export function run() {
      const watch = new Watch(1, () => {}, () => {})
      watch.start(async () => {})
      watch.advance({ kind: 'value', value: 2, ops: [['r', 2]], retired: false }, BACKGROUND_CONTEXT)
      return watch.value === 1
    }`,
  delta: `
    import { PendingOps, applyImmutable, decoder, diffRevisions, encoder } from '@earendil-works/chord/delta'
    export function run() {
      const before = { runs: { a: { revision: 1 } } }
      const after = { runs: { a: { revision: 2 } } }
      const pending = new PendingOps()
      pending.push(diffRevisions(before, after))
      const wire = JSON.parse(JSON.stringify(encoder().encode(pending.take().ops)))
      return applyImmutable(before, decoder().decode(wire)).runs.a.revision === 2
    }`,
  output: `
    import { OutputBuffer } from '@earendil-works/chord/output'
    export function run() {
      const output = new OutputBuffer({ maxBytes: 8, maxLines: 1, retain: 'tail' })
      output.push('first\\nlast\\n')
      return output.snapshot().text === 'last\\n'
    }`
}

async function bundle(contents, options) {
  const result = await build({
    stdin: { contents, resolveDir: ROOT, loader: 'ts' },
    absWorkingDir: ROOT,
    bundle: true,
    write: false,
    metafile: true,
    platform: 'browser',
    external: ['node:*'],
    outfile: 'bundle.js',
    logLevel: 'silent',
    ...options
  })
  const [output] = Object.values(result.metafile.outputs)
  return {
    code: result.outputFiles[0].text,
    nodeImports: output.imports.filter((entry) => entry.external).map((entry) => entry.path)
  }
}

async function measureBundle(contents) {
  const { code, nodeImports } = await bundle(contents, { format: 'esm', minify: true })
  return { minifiedBytes: Buffer.byteLength(code), gzipBytes: gzipSync(code).length, nodeImports }
}

function compileWithHermes(name, code) {
  const platform = process.platform === 'darwin' ? 'osx-bin' : 'linux64-bin'
  const directory = join(ROOT, 'dist', 'hermes')
  mkdirSync(directory, { recursive: true })
  const source = join(directory, `${name}.js`)
  writeFileSync(source, code)
  const result = runProcessSync({
    program: join(ROOT, 'node_modules/hermes-compiler/hermesc', platform, 'hermesc'),
    args: ['-emit-binary', '-out', join(directory, `${name}.hbc`), source]
  })
  return {
    compiled: result.code === 0,
    firstError: result.stderr.split('\n').find((line) => line.includes('error:')) ?? null
  }
}

const HOST_CAPABILITIES = { queueMicrotask, TextEncoder, TextDecoder }

/** Runs a probe in a fresh realm with no Buffer or process, and with one capability missing. */
function runProbe(code, missing) {
  const globals = Object.fromEntries(
    Object.entries(HOST_CAPABILITIES).filter(([name]) => name !== missing)
  )
  const context = createContext(globals)
  if (missing === 'Promise.withResolvers') {
    runInContext('delete Promise.withResolvers', context)
  }
  try {
    return runInContext(`${code}\nProbe.run()`, context) === true ? null : 'wrong result'
  } catch (error) {
    return String(error)
  }
}

async function probeModule([name, contents]) {
  const shipped = await bundle(contents, { format: 'iife', globalName: 'Probe' })
  const lowered = await bundle(contents, {
    format: 'iife',
    globalName: 'Probe',
    target: 'es2020'
  })
  const capabilities = [...Object.keys(HOST_CAPABILITIES), 'Promise.withResolvers']
  return [
    name,
    {
      ...(await measureBundle(contents)),
      failureWithoutNode: runProbe(shipped.code, null),
      requires: capabilities.filter((capability) => runProbe(shipped.code, capability) !== null),
      hermesAsShipped: compileWithHermes(`${name}-shipped`, shipped.code),
      hermesLowered: compileWithHermes(`${name}-lowered`, lowered.code)
    }
  ]
}

function countSourceLines(files) {
  const lines = files.flatMap((file) => readFileSync(join(ROOT, file), 'utf8').split('\n'))
  return lines.filter((line) => line.trim() !== '' && !/^(\/\/|\/\*|\*)/.test(line.trim())).length
}

function installedBytes(directory) {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .reduce((total, entry) => total + statSync(join(entry.parentPath, entry.name)).size, 0)
}

function describePackage(name) {
  const directory = join(ROOT, 'node_modules', name)
  const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'))
  return {
    name,
    version: manifest.version,
    license: manifest.license,
    shipsLicenseText: readdirSync(directory).some((entry) => /^licen[cs]e/i.test(entry)),
    installedBytes: installedBytes(directory)
  }
}

async function mapEntries(entries, transform) {
  return Object.fromEntries(await Promise.all(Object.entries(entries).map(transform)))
}

export async function measureFootprint() {
  return {
    arms: await mapEntries(ARM_ENTRIES, async ([arm, entry]) => [
      arm,
      await measureBundle(`export * from '${entry}'`)
    ]),
    modules: await mapEntries(MODULE_PROBES, probeModule),
    sourceLines: await mapEntries(MECHANISM_FILES, async ([decision, files]) => [
      decision,
      {
        reference: countSourceLines(files.reference),
        candidate: countSourceLines(files.candidate)
      }
    ]),
    packages: CHORD_PACKAGES.map(describePackage)
  }
}
