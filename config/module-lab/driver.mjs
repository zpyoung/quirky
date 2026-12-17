import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  watch
} from 'node:fs'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { buildSync, transformSync } from 'esbuild'
import { compile, digest } from './transform.mjs'

function read(file) {
  return readFileSync(file, 'utf8')
}

function patch(id, source, baseline, privateDir) {
  const { imports, code, exports } = compile(id, source)
  const publicNames = exports.filter((name) => !privateDir || name !== 'verifyLazy')
  if (
    !id.endsWith('.tsx') ||
    !code.includes('$RefreshReg$') ||
    !publicNames.length ||
    publicNames.some((name) => name !== 'default' && !/^[A-Z]/.test(name))
  ) {
    throw new Error(`Reload required: ${id}`)
  }
  if (JSON.stringify(publicNames) !== JSON.stringify(baseline.exports)) {
    throw new Error(`Changed exports: ${id}`)
  }
  const options = {
    format: 'cjs',
    target: 'es2022',
    define: { 'process.env.NODE_ENV': '"development"' }
  }
  const external = imports.filter(
    (edge) => !privateDir || !edge.spec.startsWith('./module-lab-private/')
  )
  const js = privateDir
    ? buildSync({
        ...options,
        stdin: { contents: code, resolveDir: privateDir },
        bundle: true,
        external: external.map((edge) => edge.spec),
        write: false
      }).outputFiles[0].text
    : transformSync(code, options).code
  return `globalThis.__moduleLab.install(${JSON.stringify(id)},${JSON.stringify(external)},function(module,exports,require,$RefreshReg$,$RefreshSig$){\n${js}\n${privateDir ? 'return module.exports.verifyLazy()' : ''}\n})`
}

async function deliver(directory, id, script, detach) {
  const ticket = randomBytes(16).toString('hex')
  const base = join(directory, ticket)
  const ack = `${base}.ack`
  return new Promise((resolve, reject) => {
    const listener = watch(directory, () => {
      if (!existsSync(ack)) {
        return
      }
      complete()
      const result = JSON.parse(read(ack))
      rmSync(ack)
      resolve(result)
    })
    const timer = setTimeout(() => {
      complete()
      reject(new Error(`Timed out waiting for ${id} (${ticket})`))
    }, 12000)
    function complete() {
      listener.close()
      clearTimeout(timer)
    }
    writeFileSync(`${base}.tmp`, JSON.stringify({ id, script, detach, sha256: digest(script) }), {
      mode: 0o600
    })
    renameSync(`${base}.tmp`, `${base}.ready`)
  })
}

export async function startLab(directory) {
  const graph = JSON.parse(read(join(process.env.QUIRKY_LAB_REPORT_DIR, 'graph.json')))
  const bindings = new Map()
  let serial = Promise.resolve()
  const stale = { status: 'stale' }
  const failure = (error) => ({ status: 'error', detail: String(error) })
  async function update(
    binding,
    source,
    { delay, write = false, detach = false, privateDir } = {}
  ) {
    const { root, id } = binding
    const sequence = ++binding.sequence
    const current = () => bindings.get(id) === binding && sequence === binding.sequence
    if (write) {
      writeFileSync(join(directory, root, id), source)
    }
    const writeAt = performance.now()
    const input = write ? read(join(directory, root, id)) : source
    if (delay) {
      await (typeof delay === 'number' ? sleep(delay) : delay)
    }
    let script
    try {
      script = patch(id, input, graph[id], privateDir)
    } catch (error) {
      return current() ? failure(`${id}: ${error}`) : stale
    }
    const compileEndAt = performance.now()
    const job = serial.then(async () => {
      if (!current()) {
        return stale
      }
      const submittedAt = performance.now()
      const result = await deliver(directory, id, script, detach)
      const ackedAt = performance.now()
      if (result.status === 'ok') {
        binding.previous = binding.live
        binding.live = input
        if (detach) {
          bindings.delete(id)
        }
      }
      return { ...result, timing: { writeAt, compileEndAt, submittedAt, ackedAt } }
    })
    serial = job.then(() => undefined)
    return job
  }
  async function attach(root, id) {
    if (bindings.has(id)) {
      return failure(`Already attached: ${id}`)
    }
    if (!graph[id] || !/^src\/renderer\/src\/[\w./-]+\.tsx$/.test(id) || id.includes('..')) {
      return failure(`Reload required: ${id}`)
    }
    const stock = read(id)
    assert.equal(digest(stock), graph[id].digest, `Installed source mismatch: ${id}`)
    const binding = { id, root, stock, live: stock, sequence: 0 }
    bindings.set(id, binding)
    const result = await update(binding, read(join(directory, root, id)))
    if (result.status === 'error') {
      bindings.delete(id)
    }
    return result
  }
  async function save(root, id, text, delay) {
    const binding = bindings.get(id)
    if (binding?.root !== root) {
      return failure(`Not attached: ${id}`)
    }
    return update(binding, text, { write: true, delay })
  }
  async function rollback(id) {
    const binding = bindings.get(id)
    return binding?.previous
      ? update(binding, binding.previous)
      : failure(`No previous revision: ${id}`)
  }
  async function detach(id) {
    const binding = bindings.get(id)
    return binding
      ? update(binding, binding.stock, { detach: true })
      : failure(`Not attached: ${id}`)
  }
  async function probe(root, parentId, otherRoot, childId) {
    const binding = bindings.get(childId)
    const { live, previous } = binding
    const parent = bindings.get(parentId)
    assert.equal((await attach(otherRoot, parentId)).status, 'error')
    assert.equal(
      (await attach(root, 'src/renderer/src/store/slices/terminal-quick-command-hosts.ts')).status,
      'error'
    )
    const missing = await update(
      binding,
      `import {notInThisHost} from 'react';\n${live}\nnotInThisHost()`
    )
    assert.equal(missing.status, 'error')
    assert.match(missing.detail, /notInThisHost/)
    const hookEdit = parent.live.replace(
      'const [open, setOpen]',
      'useState(0); const [open, setOpen]'
    )
    assert.notEqual(hookEdit, parent.live)
    const incompatible = await update(parent, hookEdit)
    assert.equal(incompatible.status, 'error')
    assert.match(incompatible.detail, /Hook signature changed/)
    const path = dirname(join(directory, otherRoot, childId))
    const folder = join(path, 'module-lab-private')
    mkdirSync(folder)
    try {
      writeFileSync(join(folder, 'index.ts'), `export {value,increment} from './counter'`)
      writeFileSync(
        join(folder, 'counter.ts'),
        `import {read} from './reader'; export let value=0; export function increment(){value++;return read()}`
      )
      writeFileSync(
        join(folder, 'reader.ts'),
        `import {value} from './counter'; export function read(){return value}`
      )
      const modified = live.replace('  return (', `  'use memo'\n  return (`)
      const annotated = compile(childId, modified)
      assert.ok(
        annotated.code.includes('react/compiler-runtime'),
        'compiler annotation did not run'
      )
      writeFileSync(
        join(folder, 'lazy.ts'),
        `import {increment} from './counter'; export const first=increment()`
      )
      const code = `import {value,increment} from './module-lab-private/index'\n${modified}
        export async function verifyLazy(){
          if (value!==0 || increment()!==1 || value!==1) throw Error('cycle or barrel lost live binding')
          const load=()=>import('./module-lab-private/lazy')
          const lazy=await load()
          if(lazy.first!==2 || (await load())!==lazy || value!==2) throw Error('lazy evaluation or namespace identity changed')
        }`
      const result = await update(binding, code, { privateDir: path })
      assert.equal(result.status, 'ok', result.detail)
      const restore = await update(binding, live)
      assert.equal(restore.status, 'ok', restore.detail)
      binding.previous = previous
      writeFileSync(join(process.env.QUIRKY_LAB_REPORT_DIR, 'compiler-proof.js'), annotated.code)
    } finally {
      rmSync(folder, { recursive: true })
    }
  }
  return {
    attach,
    save,
    rollback,
    detach,
    probe,
    async close() {
      bindings.clear()
      await serial
    }
  }
}
