import { factoryInput, factoryLinkArguments, factorySource } from './factory.mjs'

export const MODULE_PATH = /^(?:src\/renderer\/src|src\/shared)\/.+\.[cm]?[jt]sx?$/
// Vite's ordinary URL imports; loader flags like raw and worker never collapse into these IDs.
const URL_ASSET =
  /\.(?:apng|bmp|png|jpe?g|jfif|pjpeg|pjp|gif|svg|ico|webp|avif|cur|jxl|mp4|webm|ogg|mp3|wav|flac|aac|opus|mov|m4a|vtt|woff2?|eot|ttf|otf|webmanifest|pdf|txt)$/i
export const RUNTIME = 'globalThis.__quirkyLocalModules'

/** Import specifier of the module that registers package providers for a guarded boot. */
export const BOOT_PROVIDERS_SPECIFIER = 'virtual:quirky-boot-providers'
/** Companion asset that registers every boot factory when a guarded boot loads it. */
export const BOOT_FACTORIES_FILE = 'local-assets/quirky-boot-factories.js'
const SINGLETON_PACKAGES = new Set([
  'react',
  'react-dom',
  'react-dom/client',
  'react/jsx-runtime',
  'react/jsx-dev-runtime',
  'react/compiler-runtime'
])

/** Source prepended to a desktop entry so the installed capability bridge starts with it. */
export function rendererEntryPreamble(id) {
  if (!/^src\/renderer\/src\/(?:main|popout|space)\.tsx$/.test(id)) {
    return ''
  }
  const index = id === 'src/renderer/src/main.tsx'
  const chat = index
    ? `import {installLocalChatGate as __quirkyInstallChatGate} from './components/chat-plugin/ChatReleaseControllerBridge';\n`
    : ''
  return `import {installLocalModuleCapabilities as __quirkyInstallCapabilities} from './lib/local-modules-capabilities';
import * as __quirkyCompilerRuntime from 'react/compiler-runtime';
${chat}globalThis.__quirkyLocalModules.provide('react/compiler-runtime', () => __quirkyCompilerRuntime);
window.addEventListener('pagehide', __quirkyInstallCapabilities(globalThis.__quirkyLocalModules${index ? ', __quirkyInstallChatGate' : ''}), { once: true });
`
}

export function isUrlAsset(path) {
  return URL_ASSET.test(path)
}

export function fullPackageProvider(key) {
  return SINGLETON_PACKAGES.has(key)
}

export function isRendererModule(id) {
  const [path, query] = id.split('?')
  return (
    MODULE_PATH.test(path) &&
    (!query || !/(?:^|&)(?:raw|url|worker|sharedworker|inline)(?:&|$)/.test(query))
  )
}

export function firstParty(key) {
  return key.startsWith('src/') || key.startsWith('resources/')
}

export function plainStyle(spec) {
  return (
    /\.(?:css|scss|sass|less|styl|stylus|pcss|sss)$/.test(spec) && !/\.module\.[^.]+$/.test(spec)
  )
}

/**
 * The registration that lets a guarded boot evaluate this module through the registry, whether or
 * not the installed build keeps it native. `imports` are the edges after build resolution.
 */
export function bootRegistration(id, compiled, imports) {
  const linked = { ...compiled, imports }
  return `${RUNTIME}.bootFactory(${JSON.stringify(id)},${JSON.stringify(compiled.kind)},()=>[${JSON.stringify(imports)},${factorySource(id, compiled, { boot: true })}${factoryLinkArguments(linked)}]);`
}

/**
 * The edges of a module a guarded boot cannot evaluate, so the boot can tell that something it
 * must evaluate would import it and refuse instead of keeping the installed copy.
 */
export function bootNativeRegistration(id, imports) {
  // Instrumented lazy imports re-enter the registry; only static edges bind native dependencies.
  const keys = [...new Set(imports.filter(({ lazy }) => !lazy).map(({ key }) => key))]
  return `${RUNTIME}.bootNative(${JSON.stringify(id)},${JSON.stringify(keys)});`
}

/**
 * The package and data modules a boot factory reads through registry providers, keyed like the
 * providers `instrument` registers. Assets come from the loader script and styles are skipped.
 */
export function bootProviderRequests(compiled, imports) {
  const { attributes } = compiled[factoryInput]
  const requests = new Map()
  for (const { spec, key, names, lazy } of imports) {
    if (lazy || attributes || isRendererModule(key) || isUrlAsset(key) || plainStyle(spec)) {
      continue
    }
    let request = requests.get(key)
    if (!request) {
      request = { spec, names: new Set() }
      requests.set(key, request)
    }
    for (const name of names) {
      request.names.add(name)
    }
  }
  return requests
}

/**
 * ES module source that imports each requested module once and registers it as a provider, with
 * the same member selection the installed modules use so tree shaking keeps its result.
 * `providers` maps a registry key to `{ specifier, names }`.
 */
function bootProviderSource(providers, loaders) {
  // marks the module as loaded, and keeps it from being an empty chunk when nothing needs a provider
  const lines = [`${RUNTIME}.provide(${JSON.stringify(BOOT_PROVIDERS_SPECIFIER)});`]
  let serial = 0
  for (const [key, { specifier, names }] of [...providers].sort(([a], [b]) => a.localeCompare(b))) {
    const literal = JSON.stringify(key)
    const from = JSON.stringify(specifier)
    if (!names.size) {
      lines.push(`import ${from};`, `${RUNTIME}.provide(${literal});`)
      continue
    }
    const ns = `__quirky_boot_namespace_${serial++}`
    lines.push(`import * as ${ns} from ${from};`)
    if (firstParty(key) || fullPackageProvider(key) || names.has('*')) {
      lines.push(`${RUNTIME}.provide(${literal},()=>${ns});`)
      continue
    }
    const members = [...names].sort()
    const getters = members
      .map((name) => `get [${JSON.stringify(name)}](){return ${ns}[${JSON.stringify(name)}]}`)
      .join(',')
    lines.push(
      `{let members;${RUNTIME}.provide(${literal},()=>members??=({${getters}}),${JSON.stringify(members)});}`
    )
  }
  for (const [key, specifier] of loaders) {
    lines.push(
      `${RUNTIME}.provideLazy(${JSON.stringify(key)},()=>import(${JSON.stringify(specifier)}));`
    )
  }
  return lines.join('\n')
}

/**
 * Walks the renderer graph from the entry modules and decides which modules a guarded boot can
 * evaluate through the registry. A module is bootable unless it needs native evaluation, and a
 * module a native one imports can never change at a boot because that importer would keep the
 * installed copy.
 */
export function analyzeBoot(modules) {
  const poisoned = new Set()
  const pending = []
  for (const [id, record] of modules) {
    if (!record.bootable) {
      poisoned.add(id)
      pending.push(id)
    }
  }
  for (const id of pending) {
    for (const target of modules.get(id)?.staticTargets ?? []) {
      if (modules.has(target) && !poisoned.has(target)) {
        poisoned.add(target)
        pending.push(target)
      }
    }
  }
  const providers = new Map()
  const loaders = new Map()
  const registrations = []
  const bootFactories = new Set()
  for (const id of [...modules.keys()].sort()) {
    const record = modules.get(id)
    if (record.registration) {
      registrations.push(record.registration)
    }
    if (!record.bootable) {
      // Give Vite a separate entry so a native leaf never pulls in the installed app around it.
      if (record.file) {
        loaders.set(id, record.file)
      }
      continue
    }
    for (const [key, specifier] of record.lazy) {
      loaders.set(key, specifier)
    }
    if (!poisoned.has(id)) {
      bootFactories.add(id)
    }
    for (const [key, { specifier, names }] of record.requests) {
      let provider = providers.get(key)
      if (!provider) {
        provider = { specifier, names: new Set() }
        providers.set(key, provider)
      }
      for (const name of names) {
        provider.names.add(name)
      }
    }
  }
  return {
    bootFactories,
    providers: bootProviderSource(providers, loaders),
    factories: registrations.join('\n')
  }
}
