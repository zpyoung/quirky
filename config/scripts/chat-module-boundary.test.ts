import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  canonicalHostModuleId,
  hostModuleExportNames,
  isChatSource,
  scanChatHostImports
} from '../build-plugins/chat-module-boundary'
import { assertNamespaceRebuildable } from '../build-plugins/chat-release-externals'

const CHAT = 'src/renderer/src/components/chat'
let root: string

async function write(relativePath: string, text: string): Promise<void> {
  const file = join(root, relativePath)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, text)
}

async function exists(file: string): Promise<boolean> {
  return stat(file).then(
    (info) => info.isFile(),
    () => false
  )
}

async function withExtension(base: string): Promise<string | null> {
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    join(base, 'index.ts'),
    join(base, 'index.tsx')
  ]) {
    if (await exists(candidate)) {
      return candidate
    }
  }
  return null
}

async function resolve(spec: string, importer: string): Promise<string | null> {
  if (spec.startsWith('@/')) {
    return withExtension(join(root, 'src/renderer/src', spec.slice(2)))
  }
  if (spec.startsWith('.')) {
    return withExtension(join(dirname(importer), spec))
  }
  return null
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'chat-module-boundary-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('isChatSource', () => {
  it('accepts files under the chat folder and rejects tests and neighbours', () => {
    expect(isChatSource(join(root, CHAT, 'ChatView.tsx'), root)).toBe(true)
    expect(isChatSource(join(root, CHAT, 'composer/composer.css'), root)).toBe(true)
    expect(isChatSource(join(root, CHAT, 'chat-turns.test.ts'), root)).toBe(false)
    expect(isChatSource(join(root, CHAT, 'a/b.spec.tsx'), root)).toBe(false)
    expect(isChatSource(join(root, 'src/renderer/src/components/chat-plugin/x.ts'), root)).toBe(
      false
    )
    expect(isChatSource(join(root, 'src/renderer/src/components/native-chat/x.ts'), root)).toBe(
      false
    )
    expect(isChatSource(join(tmpdir(), 'elsewhere', CHAT, 'x.ts'), root)).toBe(false)
  })

  it('ignores a bundler query suffix', () => {
    expect(isChatSource(join(root, CHAT, 'composer/composer.css?inline'), root)).toBe(true)
  })
})

describe('canonicalHostModuleId', () => {
  it('drops the extension and a trailing index segment', () => {
    expect(canonicalHostModuleId(join(root, 'src/renderer/src/store/index.ts'), root)).toBe(
      'src/renderer/src/store'
    )
    expect(canonicalHostModuleId(join(root, 'src/renderer/src/lib/utils.tsx'), root)).toBe(
      'src/renderer/src/lib/utils'
    )
    expect(canonicalHostModuleId(join(root, 'src/shared/agent-status-types.mts'), root)).toBe(
      'src/shared/agent-status-types'
    )
  })

  it('returns a bare package specifier as written', () => {
    expect(canonicalHostModuleId('react/jsx-runtime', root)).toBe('react/jsx-runtime')
    expect(canonicalHostModuleId('@codemirror/state', root)).toBe('@codemirror/state')
  })

  it('refuses paths a registry cannot expose', () => {
    expect(() => canonicalHostModuleId(join(root, 'src/renderer/src/data.json'), root)).toThrow(
      /data\.json/
    )
    expect(() => canonicalHostModuleId(join(tmpdir(), 'outside/file.ts'), root)).toThrow()
  })
})

describe('scanChatHostImports', () => {
  it('records named, default, namespace and re-export imports against canonical ids', async () => {
    await write('src/renderer/src/store/index.ts', 'export const useAppStore = 1')
    await write('src/renderer/src/lib/utils.ts', 'export const cn = 1')
    await write('src/renderer/src/lib/tools.ts', 'export default 1')
    await write('src/renderer/src/lib/everything.ts', 'export const a = 1')
    await write('src/renderer/src/lib/reexported.ts', 'export const b = 1')
    await write(
      `${CHAT}/ChatView.tsx`,
      [
        "import { useAppStore } from '@/store'",
        "import { cn } from '@/lib/utils'",
        "import tools from '@/lib/tools'",
        "import * as everything from '@/lib/everything'",
        "import { useState, useMemo } from 'react'",
        "import { shallow } from 'zustand/react/shallow'"
      ].join('\n')
    )
    await write(`${CHAT}/cards/reexport.ts`, "export * from '../../../lib/reexported'")

    const imports = await scanChatHostImports(root, resolve)

    expect(imports.static.get('src/renderer/src/store')).toEqual(new Set(['useAppStore']))
    expect(imports.static.get('src/renderer/src/lib/utils')).toEqual(new Set(['cn']))
    expect(imports.static.get('src/renderer/src/lib/tools')).toEqual(new Set(['default']))
    expect(imports.static.get('src/renderer/src/lib/everything')).toBe('*')
    expect(imports.static.get('src/renderer/src/lib/reexported')).toBe('*')
    expect(imports.static.get('react')).toEqual(new Set(['useState', 'useMemo']))
    expect(imports.static.get('zustand/react/shallow')).toEqual(new Set(['shallow']))
    expect(imports.dynamic.size).toBe(0)
  })

  it('merges alias and relative imports of one module and lets a namespace win', async () => {
    await write('src/renderer/src/lib/utils.ts', 'export const cn = 1; export const other = 2')
    await write(`${CHAT}/a.ts`, "import { cn } from '@/lib/utils'")
    await write(`${CHAT}/b/b.ts`, "import { other } from '../../../lib/utils'")
    await write('src/renderer/src/lib/wide.ts', 'export const w = 1')
    await write(`${CHAT}/c.ts`, "import { w } from '@/lib/wide'")
    await write(`${CHAT}/d.ts`, "import * as wide from '@/lib/wide'")

    const imports = await scanChatHostImports(root, resolve)

    expect(imports.static.get('src/renderer/src/lib/utils')).toEqual(new Set(['cn', 'other']))
    expect(imports.static.get('src/renderer/src/lib/wide')).toBe('*')
  })

  it('skips type-only imports, chat-internal imports, stylesheets and tests', async () => {
    await write('src/renderer/src/lib/types.ts', 'export type T = 1')
    await write('src/renderer/src/lib/mixed.ts', 'export const v = 1')
    await write('src/renderer/src/lib/only-in-tests.ts', 'export const t = 1')
    await write(`${CHAT}/inner.ts`, 'export const inner = 1')
    await write(`${CHAT}/chat-view.css`, '.a {}')
    await write(
      `${CHAT}/ChatView.tsx`,
      [
        "import type { T } from '@/lib/types'",
        "import { type T as U, v } from '@/lib/mixed'",
        "import { type Only } from '@/lib/types'",
        "export type { T } from '@/lib/types'",
        "import { inner } from './inner'",
        "import './chat-view.css'",
        "import 'katex/dist/katex.min.css'"
      ].join('\n')
    )
    await write(`${CHAT}/ChatView.test.tsx`, "import { t } from '@/lib/only-in-tests'")

    const imports = await scanChatHostImports(root, resolve)

    expect([...imports.static.keys()]).toEqual(['src/renderer/src/lib/mixed'])
    expect(imports.static.get('src/renderer/src/lib/mixed')).toEqual(new Set(['v']))
  })

  it('records the names a re-export forwards by their source name', async () => {
    await write('src/renderer/src/lib/env.ts', 'export const a = 1; export const b = 2')
    await write(`${CHAT}/turn/env.ts`, "export { a as renamed, type B } from '../../../lib/env'")

    const imports = await scanChatHostImports(root, resolve)

    expect(imports.static.get('src/renderer/src/lib/env')).toEqual(new Set(['a']))
  })

  it('collects dynamic import targets outside the chat folder', async () => {
    await write('src/renderer/src/components/editor/PdfViewer.tsx', 'export default 1')
    await write(`${CHAT}/lazy.ts`, 'export const lazy = 1')
    await write(
      `${CHAT}/ChatMediaGallery.tsx`,
      [
        "const pdf = () => import('@/components/editor/PdfViewer')",
        "const mermaid = async () => (await import('mermaid')).default",
        "const sibling = () => import('./lazy')",
        'const computed = (name: string) => import(name)'
      ].join('\n')
    )

    const imports = await scanChatHostImports(root, resolve)

    expect(imports.dynamic).toEqual(
      new Set(['src/renderer/src/components/editor/PdfViewer', 'mermaid'])
    )
    expect(imports.static.size).toBe(0)
  })

  it('fails loudly when a relative or aliased import cannot be resolved', async () => {
    await write(`${CHAT}/ChatView.tsx`, "import { gone } from '@/lib/missing'")

    await expect(scanChatHostImports(root, resolve)).rejects.toThrow(/@\/lib\/missing/)
  })
})

describe('hostModuleExportNames', () => {
  it('lists value exports, follows export-star and ignores types', async () => {
    await write(
      'src/renderer/src/lib/base.ts',
      ['export const fromBase = 1', 'export type BaseType = 1'].join('\n')
    )
    await write(
      'src/renderer/src/lib/surface.ts',
      [
        "export * from './base'",
        'export const answer = 42',
        'export function run() {}',
        'export class Thing {}',
        'export enum Mode { A }',
        'export const { destructured, nested: [item] } = source',
        'export interface Shape {}',
        'export type Alias = 1',
        'const local = 1',
        "export { local as exposed, type Gone } from './base'",
        'export default function main() {}'
      ].join('\n')
    )

    const names = await hostModuleExportNames(
      join(root, 'src/renderer/src/lib/surface.ts'),
      resolve
    )

    expect([...names].sort()).toEqual(
      [
        'Mode',
        'Thing',
        'answer',
        'default',
        'destructured',
        'exposed',
        'fromBase',
        'item',
        'run'
      ].sort()
    )
  })
})

describe('assertNamespaceRebuildable', () => {
  it('rejects a whole-namespace read of a package and names it', () => {
    expect(() => assertNamespaceRebuildable('zod')).toThrow(/package "zod".*named bindings/)
    expect(() => assertNamespaceRebuildable('@scope/pkg/sub')).toThrow(/package "@scope\/pkg\/sub"/)
  })

  it('allows a local host module', () => {
    expect(() => assertNamespaceRebuildable('src/renderer/src/lib/everything')).not.toThrow()
  })
})
