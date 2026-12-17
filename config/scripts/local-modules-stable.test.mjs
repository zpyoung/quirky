import { runInNewContext } from 'node:vm'
import ts from 'typescript-api'
import { describe, expect, it } from 'vitest'
import { createModuleRegistry } from '../module-lab/module-registry.js'
import { createStableValues } from '../module-lab/stable-runtime.js'
import { compile, factorySource, instrument } from '../module-lab/transform.mjs'

const ID = 'src/renderer/src/components/registry.ts'
const OTHER_ID = 'src/renderer/src/components/other-registry.ts'

const react = { createContext: (value) => ({ Provider: {}, value }) }

function source(tag) {
  return `
    import { createContext } from 'react'
    export const Context = createContext(null)
    export const cache = new Map()
    export const seen = new WeakSet()
    export const tag = ${JSON.stringify(tag)}
  `
}

function runtimeFor(registry, stable) {
  return Object.assign(Object.create(registry), { stable })
}

function installed(runtime, id, text) {
  const code = instrument(id, compile(id, text))
  const { outputText } = ts.transpileModule(code, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: false
    }
  })
  const exports = {}
  runInNewContext(outputText, {
    __quirkyLocalModules: runtime,
    exports,
    require: (spec) => (spec === `./${id.split('/').at(-1)}` ? exports : react)
  })
  return exports
}

function generation(runtime, id, text) {
  const factory = runInNewContext(`(${factorySource(id, compile(id, text))})`, {
    __quirkyLocalModules: runtime
  })
  const module = { exports: {} }
  factory(
    module,
    module.exports,
    () => react,
    () => {},
    () => () => {},
    () => {
      throw new Error('Unexpected lazy import')
    }
  )
  return module.exports
}

describe('stable module values', () => {
  it('creates a value once per module binding and never caches a failed creation', () => {
    const stable = createStableValues()
    let made = 0
    const first = stable('a', 'x', () => ({ n: ++made }))
    expect(stable('a', 'x', () => ({ n: ++made }))).toBe(first)
    expect(stable('a', 'y', () => ({ n: ++made }))).not.toBe(first)
    expect(stable('b', 'x', () => ({ n: ++made }))).not.toBe(first)
    expect(made).toBe(3)
    expect(() =>
      stable('a', 'broken', () => {
        throw new Error('boom')
      })
    ).toThrow('boom')
    expect(stable('a', 'broken', () => 'recovered')).toBe('recovered')
  })

  it('keeps one identity across the installed module, every generation, and a detach', () => {
    const runtime = runtimeFor(createModuleRegistry(), createStableValues())
    const base = installed(runtime, ID, source('installed'))
    const first = generation(runtime, ID, source('first'))
    const second = generation(runtime, ID, source('second'))
    expect(first.tag).toBe('first')
    expect(second.tag).toBe('second')
    for (const exports of [first, second]) {
      expect(exports.Context).toBe(base.Context)
      expect(exports.cache).toBe(base.cache)
      expect(exports.seen).toBe(base.seen)
    }
    expect(base.Context).not.toBe(base.cache)
    const reinstalled = installed(
      runtimeFor(createModuleRegistry(), runtime.stable),
      ID,
      source('installed')
    )
    expect(reinstalled.Context).toBe(base.Context)
    expect(reinstalled.cache).toBe(base.cache)
  })

  it('lets a generation create the first value when the installed module evaluates later', () => {
    const runtime = runtimeFor(createModuleRegistry(), createStableValues())
    const early = generation(runtime, ID, source('early'))
    const base = installed(runtime, ID, source('installed'))
    expect(base.cache).toBe(early.cache)
    expect(base.Context).toBe(early.Context)
  })

  it('does not share values between modules or between windows', () => {
    const runtime = runtimeFor(createModuleRegistry(), createStableValues())
    const one = generation(runtime, ID, source('one'))
    const other = generation(runtime, OTHER_ID, source('other'))
    expect(other.cache).not.toBe(one.cache)
    expect(other.Context).not.toBe(one.Context)
    const window = runtimeFor(createModuleRegistry(), createStableValues())
    expect(generation(window, ID, source('one')).cache).not.toBe(one.cache)
  })

  it('wraps only the recognized factories and leaves other constants evaluated per generation', () => {
    const compiled = compile(
      ID,
      `
      export const cache = new Map()
      export const label = 'plain'
    `
    )
    const text = factorySource(ID, compiled)
    expect(text).toMatch(/\.stable\("[^"]+", "cache",/)
    expect(text).not.toMatch(/\.stable\([^)]*"label"/)
  })
})
