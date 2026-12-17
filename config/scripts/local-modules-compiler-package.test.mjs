import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { runProcessSync } from '@quirky/process-host'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { LOCAL_MODULE_ABI } from '../../src/shared/local-modules/artifacts.ts'
import { buildCompiler, installMacCompilerBinding } from '../module-lab/package-compiler.mjs'
import { describeProcessFailure } from './process-failure-message.mjs'

const repo = resolve(import.meta.dirname, '../..')
const graph = { abi: LOCAL_MODULE_ABI, modules: {}, packages: {} }
const id = 'src/renderer/src/CompilerPackageProbe.tsx'
const input = {
  bindingId: 'compiler-package',
  epoch: 1,
  sequence: 1,
  baseRevision: 0,
  sources: {
    [id]: 'export const PackageProbe = ({count}: {count: number}) => <span className="p-7" data-build={import.meta.env.VITE_COMPILER_PACKAGE}>{count}</span>'
  }
}

const workerProbe = `
const { once } = require('node:events');
const { Worker } = require('node:worker_threads');
async function run() {
  const [, , compiler, data, source, env] = process.argv;
  const worker = new Worker(compiler, { workerData: JSON.parse(data), env: JSON.parse(env) });
  try {
    const reply = once(worker, 'message', { signal: AbortSignal.timeout(5000) });
    worker.postMessage(JSON.parse(source));
    const [result] = await reply;
    process.stdout.write(JSON.stringify(result));
  } finally {
    await worker.terminate();
  }
}
run().catch((error) => { console.error(error); process.exitCode = 1; });
`

function probe(compiler, packaged, env = {}) {
  return runProcessSync({
    program: process.env.QUIRKY_TEST_NODE_EXECUTABLE ?? process.execPath,
    args: [
      '-',
      compiler,
      JSON.stringify({ graph, packaged }),
      JSON.stringify(input),
      JSON.stringify(env)
    ],
    cwd: dirname(compiler),
    input: workerProbe,
    timeoutMs: 8_000
  })
}

function expectComponent(result) {
  expect(result.code, describeProcessFailure(result)).toBe(0)
  const reply = JSON.parse(result.stdout)
  expect(reply).toMatchObject({ ok: true })
  expect(reply.build.modules).toEqual([
    expect.objectContaining({
      id,
      exports: ['PackageProbe'],
      body: expect.stringContaining('trusted-installed-package'),
      style: expect.objectContaining({ body: expect.stringContaining('padding:') })
    })
  ])
}

let scratch
let compiler

beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'quirky-module-compiler-package-'))
  const desktop = join(scratch, 'desktop')
  mkdirSync(desktop)
  symlinkSync(join(repo, 'node_modules'), join(desktop, 'node_modules'), 'dir')
  compiler = await buildCompiler({
    outputDirectory: join(desktop, 'out', 'local-modules'),
    designCss: '@theme { --spacing: 0.25rem; }',
    env: { VITE_COMPILER_PACKAGE: 'trusted-installed-package' },
    define: {}
  })
})

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true })
})

function stagePackage(name) {
  const resources = join(scratch, name, 'Quirky.app', 'Contents', 'Resources')
  const out = join(resources, 'app.asar.unpacked', 'out')
  const entry = join(out, 'local-modules', 'compiler.cjs')
  mkdirSync(dirname(entry), { recursive: true })
  copyFileSync(compiler, entry)
  writeFileSync(join(out, 'local-modules', 'graph.json'), JSON.stringify(graph))
  writeFileSync(join(out, 'local-modules', 'styles.json'), '{}')
  mkdirSync(join(out, 'renderer'))
  for (const page of ['index', 'popout', 'space']) {
    writeFileSync(join(out, 'renderer', `local-${page}.html`), '<!doctype html>')
  }
  return { resources, entry }
}

describe('local modules compiler packaging', () => {
  it('compiles a TSX edit with its installed build environment in development', () => {
    expectComponent(probe(compiler, false, { VITE_COMPILER_PACKAGE: 'ambient-value' }))
  })

  it('rejects a missing installed addon instead of falling back to a checkout or env', () => {
    const { resources, entry } = stagePackage('missing-addon')
    symlinkSync(
      join(repo, 'node_modules'),
      join(resources, 'app.asar.unpacked', 'node_modules'),
      'dir'
    )
    const result = probe(entry, true, { NODE_PATH: join(repo, 'node_modules') })
    expect(result.code).toBe(1)
    expect(result.stderr).toContain(
      join(resources, 'local-modules-native', 'transform-react.darwin-arm64.node')
    )
  })

  it.runIf(process.platform === 'darwin' && process.arch === 'arm64')(
    'compiles using only the copied resource and bundled JavaScript, ignoring native-loader overrides',
    () => {
      const { resources, entry } = stagePackage('installed')
      installMacCompilerBinding(resources)
      expectComponent(
        probe(entry, true, {
          NAPI_RS_NATIVE_LIBRARY_PATH: join(scratch, 'missing.node'),
          NAPI_RS_FORCE_WASI: 'error'
        })
      )
    }
  )
})
