import { useEffect, type ComponentProps } from 'react'
import { disposeClosedEditorModels } from '@/components/editor/closed-editor-tab-disposal'
import { toEditorModelUri } from '@/components/editor/editor-model-uri'
import { editorModelRegistry } from '@/lib/editor-model-registry'
import {
  diffViewStateCache,
  editorSelectionCache,
  editorViewStateCache,
  scrollTopCache
} from '@/lib/scroll-cache'
import { useAppStore } from '@/store'
import type { EditorContent } from '@/components/editor/EditorContent'
import type { FileContent } from '@/components/editor/editor-panel-content-types'
import type { OpenFile } from '@/store/slices/editor'
import type { StoryEnvironment } from '../environment'

type EditorProps = ComponentProps<typeof EditorContent>

export function storyFile(relativePath: string, language: string): OpenFile {
  const filePath = `/storybook/editor/${relativePath}`
  return {
    id: filePath,
    filePath,
    relativePath,
    language,
    worktreeId: '',
    isDirty: false,
    mode: 'edit'
  }
}

export function storyEditorProps(file: OpenFile, content?: FileContent): EditorProps {
  return {
    activeFile: file,
    viewStateScopeId: file.id,
    fileContents: content ? { [file.id]: content } : {},
    diffContents: {},
    editBuffers: {},
    openFiles: [file],
    worktreeEntries: [],
    resolvedLanguage: file.language,
    isMarkdown: file.language === 'markdown',
    isMermaid: false,
    isCsv: false,
    isNotebook: false,
    mdViewMode: 'source',
    inlineMarkdownRenderState: null,
    isChangesMode: false,
    sideBySide: true,
    markdownAnnotationsEnabled: false,
    pendingEditorReveal: null,
    handleContentChange: () => {},
    handleContentChangeForFile: () => {},
    handleDirtyStateHint: () => {},
    handleSave: async () => true,
    handleSaveForFile: async () => true,
    reloadContent: () => {}
  }
}

export function useEditorStoryCleanup({ id, filePath }: OpenFile): void {
  useEffect(
    () => () => {
      queueMicrotask(() => {
        // Monaco deliberately keeps models when view modes switch. A story exit closes its file.
        const registry = editorModelRegistry.get()
        const modelOwnerKey = JSON.stringify([null, `unresolved:${id}`])
        const modelUri = toEditorModelUri(filePath, modelOwnerKey)
        if (registry) {
          disposeClosedEditorModels(registry, [{ id, filePath, mode: 'edit', modelOwnerKey }])
        }
        diffViewStateCache.delete(id)
        editorSelectionCache.delete(id)
        editorViewStateCache.delete(JSON.stringify([id, modelUri]))
        for (const key of [id, `${id}:rich`, `${id}:preview`]) {
          scrollTopCache.delete(key)
        }
        useAppStore.setState((state) => {
          if (!(id in state.editorCursorLine)) {
            return state
          }
          const editorCursorLine = { ...state.editorCursorLine }
          delete editorCursorLine[id]
          return { editorCursorLine }
        })
      })
    },
    [filePath, id]
  )
}

export function localText(content: string): FileContent {
  return { content, isBinary: false }
}

export function storyPath(name: string, environment: StoryEnvironment): string {
  switch (environment.content) {
    case 'longPaths':
      return `packages/documentation/handbook/engineering/releases/december/fixtures/${name}`
    case 'longNames':
      return `cross-platform-release-readiness-and-workspace-setup-${name}`
    case 'unicode':
      return `équipe/リリース/${name}`
    default:
      return name
  }
}

export const markdownDocument = [
  '# Release handbook',
  '',
  'The deployment checklist is shared by the release team.',
  '',
  '## Prepare the release',
  '',
  '- [x] Confirm the release branch',
  '- [ ] Approve the preview build',
  '',
  '## Verify the rollout',
  '',
  'Read the deployment checklist after the staging build finishes.',
  '',
  '| Target | Status |',
  '| --- | --- |',
  '| Staging | Ready |',
  '| Production | Scheduled |',
  '',
  '> Keep the previous build available until smoke checks pass.'
].join('\n')

// Use the renderer's own bundled viewers with bytes that never leave the browser.
export const imageBytes = btoa(
  '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180">' +
    '<rect width="320" height="180" fill="#102b35"/><circle cx="246" cy="49" r="25" fill="#fde68a"/>' +
    '<path d="M0 170 101 49 165 121 216 83 320 168V180H0Z" fill="#38b3aa"/>' +
    '<path d="M0 177 75 122 147 160 240 127 320 167V180H0Z" fill="#176c73"/></svg>'
)

export function silentAudioUrl(): string {
  const byteCount = 16_000
  const bytes = new Uint8Array(44 + byteCount)
  const header = new DataView(bytes.buffer)
  bytes.set(new TextEncoder().encode('RIFF'), 0)
  bytes.set(new TextEncoder().encode('WAVEfmt '), 8)
  bytes.set(new TextEncoder().encode('data'), 36)
  header.setUint32(4, bytes.length - 8, true)
  header.setUint32(16, 16, true)
  header.setUint16(20, 1, true)
  header.setUint16(22, 1, true)
  header.setUint32(24, 8_000, true)
  header.setUint32(28, 8_000, true)
  header.setUint16(32, 1, true)
  header.setUint16(34, 8, true)
  header.setUint32(40, byteCount, true)
  bytes.fill(128, 44)
  return `data:audio/wav;base64,${btoa(String.fromCharCode(...bytes))}`
}

export function samplePdf(): string {
  // A vector-only report avoids PDF.js requests for standard fonts.
  const stream = `0.06 0.17 0.21 rg 35 238 350 28 re f
0.09 0.42 0.45 rg 35 170 225 34 re f 35 115 285 34 re f 35 60 322 34 re f
0.84 0.92 0.92 RG 1.5 w 35 48 m 385 48 l S
`
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 420 300] /Resources << >> /Contents 4 0 R >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}endstream`
  ]
  let pdf = '%PDF-1.4\n'
  const offsets = objects.map((object, index) => {
    const offset = pdf.length
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`
    return `${String(offset).padStart(10, '0')} 00000 n \n`
  })
  const xref = pdf.length
  const size = objects.length + 1
  pdf += `xref\n0 ${size}\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return btoa(pdf)
}

// Two frames of a silent color card, encoded as VP8/WebM.
export const videoUrl = `data:video/webm;base64,${[
  'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwH/////////EU2bdKtNu4tT',
  'q4QVSalmU6yBoU27i1OrhBZUrmtTrIG7TbuMU6uEElTDZ1OsggEI7AEAAAAAAABoAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmlSrXsYMPQkBNgIRMYXZm',
  'V0GETGF2ZhZUrmvIrgEAAAAAAAA/14EBc8WIAAAAAAAAAAGcgQAitZyDdW5kiIEAhoVWX1ZQOIOB',
  'ASPjg4QdzWUA4JCwgaC6gWCagQJVsIRVuYEBElTDZ6xzc6ljwItjxYgAAAAAAAAAAWfImEWjh0VO',
  'Q09ERVJEh4tMYXZjIGxpYnZweB9DtnVBLOeBAKNBDIEAAIDwDQCdASqgAGAAAEcIhYWIhYSIAgID',
  'MGUL+A/gDzh0VeA/gD+Ge6gYgL8B/AH1AfwB6QH8AdT/6P/0Tf5LvCP8B6gHV5IwBR1jrHVi+ySn',
  'zNizojdroqw/WxDxIM4WNLUQS5tlwA78Hrvg3ZV0Y1bUcuMnuXnDI2gA/vyNS4ArA8Hvc2ObRzbF',
  'c///+ZcIkWVfJIC3pknSb+lDMcTfIl77hjqHMTau9wSJQzPj7vue5x1s9FXr5tZqA61L6yrZn7FH',
  'kcMU/5+5Mk0cJguKXOVYOiIUitToXqvhXSBn7yMaTIWh3YzGlZq98i1xNVzFAYAgEwGITFGxR41z',
  'ELfkk7fmkaohVVjknsCjmIEB9AARAgAFEKwAGAAYWC/0AAiAgQAAAA=='
].join('')}`

type StoryApiRestore = {
  previous: PropertyDescriptor | undefined
  parent: StoryApiRestore | undefined
  released: boolean
}
const storyApis = new WeakMap<object, StoryApiRestore>()

export function installEditorStoryApi(overrides: {
  ui?: Partial<Window['api']['ui']>
  runtime?: Partial<Window['api']['runtime']>
}): () => void {
  const previous = Object.getOwnPropertyDescriptor(window, 'api')
  const api = window.api
  const fixture = {
    ...api,
    ...(overrides.ui && { ui: { ...api?.ui, ...overrides.ui } }),
    ...(overrides.runtime && { runtime: { ...api?.runtime, ...overrides.runtime } })
  }
  const restore = { previous, parent: api && storyApis.get(api), released: false }
  storyApis.set(fixture, restore)
  Object.defineProperty(window, 'api', { configurable: true, value: fixture })
  return () => {
    restore.released = true
    // Child cleanup can still detach editor DOM or abort a fixture RPC during unmount.
    queueMicrotask(() => {
      if (window.api !== fixture) {
        return
      }
      let original: StoryApiRestore = restore
      while (original.parent?.released) {
        original = original.parent
      }
      if (original.previous) {
        Object.defineProperty(window, 'api', original.previous)
      } else {
        Reflect.deleteProperty(window, 'api')
      }
    })
  }
}
