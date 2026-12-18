import assert from 'node:assert/strict'
import { once } from 'node:events'
import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync
} from 'node:fs'
import { createRequire, isBuiltin } from 'node:module'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { Worker } from 'node:worker_threads'
import { describeProcessFailure } from '../scripts/process-failure-message.mjs'
import { isDirectInvocation } from '../scripts/script-entry-detection.mjs'

const root = resolve(import.meta.dirname, '../..')
const require = createRequire(import.meta.url)
const compilerEntry = 'local-modules/compiler.cjs'
const graphEntry = 'local-modules/graph.json'
const oxc = 'oxc-transform-react'
const macBindingPackage = '@oxc-transform-react/binding-darwin-arm64'
const macBindingFile = 'transform-react.darwin-arm64.node'
export const MAC_COMPILER_BINDING = `local-modules-native/${macBindingFile}`
export const LOCAL_MODULE_COMPILER_FILES = [compilerEntry, graphEntry, 'local-modules/styles.json']
export const LOCAL_MODULE_RENDERER_FILES = ['index', 'popout', 'space'].map(
  (entry) => `renderer/local-${entry}.html`
)

function compilerImports() {
  const typescript = require.resolve('typescript-api')
  const namespace = 'local-module-compiler-imports'
  return {
    name: namespace,
    setup(build) {
      build.onResolve(
        { filter: /^(?:oxc-transform-react|source-map-support)$/ },
        ({ path, importer }) => {
          if (path === oxc || importer === typescript) {
            return { path, namespace }
          }
          return undefined
        }
      )
      build.onLoad({ filter: /.*/, namespace }, ({ path }) => ({
        contents:
          path === oxc
            ? `
import { join } from 'node:path';
import { workerData } from 'node:worker_threads';
if (typeof workerData?.packaged !== 'boolean') {
  throw new Error('The local modules compiler requires an explicit installed or development runtime');
}
// The upstream loader accepts environment overrides and fallback packages.
const binding = workerData.packaged
  ? require(join(__dirname, '../../..', ${JSON.stringify(MAC_COMPILER_BINDING)}))
  : require(join(__dirname, '../../node_modules', ${JSON.stringify(oxc)}));
export const { Severity, transform, transformSync } = binding;
`
            : `
// Keep TypeScript's optional debugger hook inside Node's builtins.
import { setSourceMapsSupport } from 'node:module';
export function install() { setSourceMapsSupport(true); }
`
      }))
    }
  }
}

export async function buildCompiler({
  designCss,
  env,
  define,
  outputDirectory = join(root, 'out', 'local-modules')
}) {
  const { build } = await import('esbuild')
  const postcss = createRequire(require.resolve('vite')).resolve('postcss')
  const output = resolve(outputDirectory, 'compiler.cjs')
  const { metafile, outputFiles } = await build({
    stdin: {
      contents: `import postcss from ${JSON.stringify(postcss)};
import { installStyleParser } from './styles.mjs';
import { startLocalModuleCompiler } from './compiler.mjs';
installStyleParser(postcss.parse);
startLocalModuleCompiler(${JSON.stringify({ designCss, env, define })});`,
      resolveDir: import.meta.dirname,
      sourcefile: 'local-module-compiler-entry.mjs'
    },
    absWorkingDir: root,
    outfile: output,
    bundle: true,
    format: 'cjs',
    platform: 'node',
    target: 'node24',
    minify: true,
    metafile: true,
    write: false,
    plugins: [compilerImports()]
  })
  for (const { imports } of Object.values(metafile.outputs)) {
    for (const entry of imports) {
      assert(isBuiltin(entry.path), `Unbundled local modules compiler dependency: ${entry.path}`)
    }
  }
  mkdirSync(dirname(output), { recursive: true })
  writeFileSync(output, outputFiles[0].contents)
  return output
}

function unpackedOut(resourcesDir) {
  return join(resourcesDir, 'app.asar.unpacked', 'out')
}

export function installMacCompilerBinding(resourcesDir) {
  const out = unpackedOut(resourcesDir)
  for (const file of [...LOCAL_MODULE_COMPILER_FILES, ...LOCAL_MODULE_RENDERER_FILES]) {
    const path = join(out, file)
    assert(
      lstatSync(path, { throwIfNoEntry: false })?.isFile(),
      `Missing packaged local modules file: ${path}`
    )
  }
  const compilerDirectory = join(out, 'local-modules')
  assert.equal(
    readdirSync(compilerDirectory).length,
    LOCAL_MODULE_COMPILER_FILES.length,
    `Unexpected files in packaged compiler output: ${compilerDirectory}`
  )

  const nodeModules = realpathSync(join(root, 'node_modules'))
  const oxcManifest = realpathSync(join(nodeModules, oxc, 'package.json'))
  const oxcRequire = createRequire(oxcManifest)
  const bindingManifest = oxcRequire.resolve(`${macBindingPackage}/package.json`)
  const installed = relative(nodeModules, bindingManifest)
  assert(
    !installed.startsWith('..') && !isAbsolute(installed),
    'OXC binding is outside installed dependencies'
  )
  const manifest = JSON.parse(readFileSync(oxcManifest, 'utf8'))
  const binding = JSON.parse(readFileSync(bindingManifest, 'utf8'))
  assert.equal(binding.name, macBindingPackage, 'Incorrect OXC native compiler package')
  assert.equal(
    binding.version,
    manifest.optionalDependencies[macBindingPackage],
    'OXC native compiler version does not match its installed dependency pin'
  )
  const source = realpathSync(join(dirname(bindingManifest), macBindingFile))
  assert.equal(
    dirname(source),
    dirname(bindingManifest),
    'OXC binding escapes its installed package'
  )

  const destination = join(resourcesDir, MAC_COMPILER_BINDING)
  mkdirSync(dirname(destination), { recursive: true })
  copyFileSync(source, destination)
  return destination
}

const COMPILER_PROOF = '[local-modules] Packaged compiler worker compiled TSX'

export async function verifySignedCompiler(executable, resourcesDir) {
  const { runProcessSync } = await import('@quirky/process-host')
  const result = runProcessSync({
    program: executable,
    args: [import.meta.filename, 'verify-installed', resourcesDir],
    cwd: resourcesDir,
    env: { ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '', NODE_PATH: '' },
    timeoutMs: 20_000
  })
  assert.equal(result.code, 0, describeProcessFailure(result))
  assert(
    result.stdout.includes(COMPILER_PROOF),
    'Signed Electron did not verify the packaged compiler worker'
  )
  process.stdout.write(result.stdout)
}

async function probeInstalledCompiler(resourcesDir) {
  const out = unpackedOut(resourcesDir)
  const graph = JSON.parse(readFileSync(join(out, graphEntry), 'utf8'))
  const worker = new Worker(join(out, compilerEntry), {
    workerData: { graph, packaged: true },
    env: {}
  })
  try {
    const id = 'src/renderer/src/LocalModuleQualification.tsx'
    const reply = once(worker, 'message', { signal: AbortSignal.timeout(10_000) })
    worker.postMessage({
      bindingId: 'qualification',
      epoch: 1,
      sequence: 1,
      baseRevision: 0,
      sources: {
        [id]: 'export const Qualification = ({text}: {text: string}) => <strong>{text}signed-compiler-probe</strong>'
      }
    })
    const [result] = await reply
    assert(result.ok, result.error)
    const module = result.build.modules.find((entry) => entry.id === id)
    assert(
      module?.exports.includes('Qualification') && module.body.includes('signed-compiler-probe'),
      'Installed compiler did not emit the qualification component'
    )
    console.log(COMPILER_PROOF)
  } finally {
    await worker.terminate()
  }
}

if (isDirectInvocation(import.meta.url, process.argv[1])) {
  const [, , action, resourcesDir] = process.argv
  assert(
    action === 'verify-installed' && resourcesDir,
    'Usage: package-compiler.mjs verify-installed <resources>'
  )
  await probeInstalledCompiler(resolve(resourcesDir))
}
