import { join } from 'node:path'
import type { Plugin } from 'vite'
import { scanChatHostImports, type ChatHostImports } from './chat-module-boundary'

const CHAT_HOST_MODULES_ID = 'virtual:quirky-chat-host-modules'
const RESOLVED_CHAT_HOST_MODULES_ID = `\0${CHAT_HOST_MODULES_ID}`

// compiler-runtime is injected by the React compiler, so no chat source names it
const FULL_NAMESPACE_PACKAGES: readonly string[] = [
  'react',
  'react/jsx-runtime',
  'react/compiler-runtime',
  'react-dom'
]

const IDENTIFIER_NAME = /^[A-Za-z_$][\w$]*$/

function exportedName(name: string): string {
  return IDENTIFIER_NAME.test(name) ? name : JSON.stringify(name)
}

function isLocalModuleId(id: string): boolean {
  return id.startsWith('src/')
}

function importSpecifier(id: string, repoRoot: string): string {
  return JSON.stringify(isLocalModuleId(id) ? join(repoRoot, id) : id)
}

/** The source of `virtual:quirky-chat-host-modules` for the host modules a scan found. */
export function renderChatHostModulesSource(imports: ChatHostImports, repoRoot: string): string {
  const statements: string[] = []
  const entries: string[] = []
  const ids = [...new Set([...imports.static.keys(), ...FULL_NAMESPACE_PACKAGES])].sort()
  ids.forEach((id, index) => {
    const names = imports.static.get(id)
    const specifier = importSpecifier(id, repoRoot)
    if (isLocalModuleId(id) || FULL_NAMESPACE_PACKAGES.includes(id) || names === '*') {
      statements.push(`import * as m${index} from ${specifier}`)
      entries.push(`${JSON.stringify(id)}: m${index}`)
      return
    }
    const sorted = [...(names ?? [])].sort()
    const bindings = sorted.map(
      (name, position) => `${exportedName(name)} as m${index}_${position}`
    )
    if (bindings.length > 0) {
      statements.push(`import { ${bindings.join(', ')} } from ${specifier}`)
    }
    const members = sorted.map((name, position) => `${JSON.stringify(name)}: m${index}_${position}`)
    entries.push(`${JSON.stringify(id)}: { ${members.join(', ')} }`)
  })
  const lazyEntries = [...imports.dynamic]
    .sort()
    .map((id) => `${JSON.stringify(id)}: () => import(${importSpecifier(id, repoRoot)})`)
  return [
    ...statements,
    `export const chatHostModules = { ${entries.join(', ')} }`,
    `export const chatHostLazyModules = { ${lazyEntries.join(', ')} }`
  ].join('\n')
}

/**
 * Provides `virtual:quirky-chat-host-modules`, the registry of host modules an installed Chat
 * release reads. The set comes from scanning the chat sources, so it cannot drift from the
 * imports the bundled chat makes.
 */
export function chatHostModulesPlugin(repoRoot: string = process.cwd()): Plugin {
  return {
    name: 'quirky-chat-host-modules',
    resolveId(source) {
      return source === CHAT_HOST_MODULES_ID ? RESOLVED_CHAT_HOST_MODULES_ID : null
    },
    async load(id) {
      if (id !== RESOLVED_CHAT_HOST_MODULES_ID) {
        return null
      }
      const imports = await scanChatHostImports(
        repoRoot,
        async (spec, importer) => (await this.resolve(spec, importer))?.id ?? null
      )
      return renderChatHostModulesSource(imports, repoRoot)
    }
  }
}
