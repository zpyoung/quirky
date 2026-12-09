import { loader } from '@monaco-editor/react'
import { editorModelRegistry } from './editor-model-registry'
import * as monaco from 'monaco-editor'
import { typescript as monacoTS } from 'monaco-editor'
import 'monaco-editor/min/vs/editor/editor.main.css'
import editorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker'
import jsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker'
import cssWorker from 'monaco-editor/esm/vs/language/css/css.worker?worker'
import htmlWorker from 'monaco-editor/esm/vs/language/html/html.worker?worker'
import tsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker'
import { registerAstroLanguage } from './monaco-languages/register-astro'
import { registerCMakeLanguage } from './monaco-languages/register-cmake'
import { registerCudaLanguage } from './monaco-languages/register-cuda'
import { registerDotenvLanguage } from './monaco-languages/register-dotenv'
import { registerGlimmerLanguages } from './monaco-languages/register-glimmer'
import { registerGroovyLanguage } from './monaco-languages/register-groovy'
import { registerJsonlLanguage } from './monaco-languages/register-jsonl'
import { registerLeanLanguage } from './monaco-languages/register-lean'
import { registerMarkdownLanguage } from './monaco-languages/register-markdown'
import { registerNimLanguage } from './monaco-languages/register-nim'
import { registerQuartoLanguage } from './monaco-languages/register-quarto'
import { registerShellMarkdownAliases } from './monaco-languages/register-shell-markdown-aliases'
import { registerSvelteLanguage } from './monaco-languages/register-svelte'
import { registerSwiftLanguage } from './monaco-languages/register-swift'
import { registerTypstLanguage } from './monaco-languages/register-typst'
import { registerVueLanguage } from './monaco-languages/register-vue'
import { registerZigLanguage } from './monaco-languages/register-zig'
import { installMonacoDelayerCancellationGuard } from './monaco-delayer-cancellation-guard'
import { installMonacoDiffEditorDisposalGuard } from './monaco-diff-editor-disposal'
import { installMonacoDiffViewportTokenization } from './monaco-diff-viewport-tokenization'
import { installMonacoPeekReferencesPreviewOptions } from './monaco-peek-preview-options'
import { installMonacoContextMenuPaste } from '@/components/editor/install-monaco-context-menu-paste'
import { runMonacoSetupSteps } from './monaco-setup-steps'
import { defineGraphiteMonacoThemes } from './monaco-graphite-theme'

globalThis.MonacoEnvironment = {
  getWorker(_workerId, label) {
    switch (label) {
      case 'json':
        return new jsonWorker()
      case 'css':
      case 'scss':
      case 'less':
        return new cssWorker()
      case 'html':
      case 'handlebars':
      case 'razor':
        return new htmlWorker()
      case 'typescript':
      case 'javascript':
        return new tsWorker()
      default:
        return new editorWorker()
    }
  }
}

// Why: Monaco here is a viewer/diff surface, not a type checker — users edit
// real code in their own IDE. The sandboxed TS worker cannot resolve imports
// to project files, so semantic validation produces a long tail of false
// positives (unresolved modules 2307/2792, unused-import fades 6133/6138/
// 6192/6196/6198/6205, missing names 2304/2305, bogus type mismatches 2322/
// 2339/2345/2571/2724, implicit-any 7006/7016/7026/7031/7053/18046/18048).
// Syntax validation is also noisy in the diff viewer: with `renderSideBySide`
// off (or during partial hunks), Monaco feeds the worker concatenated
// original+modified text that isn't a valid TS program, producing fake
// parse errors like "',' expected (1005)". Disable all three categories —
// we keep tokenization (colorization) which is what actually gives useful
// reading affordance here.
const diagnosticsOptions = {
  noSemanticValidation: true,
  noSuggestionDiagnostics: true,
  noSyntaxValidation: true
}
monacoTS.typescriptDefaults.setDiagnosticsOptions(diagnosticsOptions)
monacoTS.javascriptDefaults.setDiagnosticsOptions(diagnosticsOptions)

// Why: .tsx/.jsx files share the base 'typescript'/'javascript' language ids
// in Monaco's registry (there is no separate 'typescriptreact' id), so the
// compiler options on those defaults apply to both. Without jsx enabled, the
// worker raises TS17004 "Cannot use JSX unless the '--jsx' flag is provided"
// on every JSX tag. Preserve mode is enough to allow parsing without forcing
// an emit transform (we never emit — this is a read-only language service).
monacoTS.typescriptDefaults.setCompilerOptions({
  ...monacoTS.typescriptDefaults.getCompilerOptions(),
  jsx: monacoTS.JsxEmit.Preserve
})
monacoTS.javascriptDefaults.setCompilerOptions({
  ...monacoTS.javascriptDefaults.getCompilerOptions(),
  jsx: monacoTS.JsxEmit.Preserve
})

runMonacoSetupSteps([
  ['Vue language registration', () => registerVueLanguage(monaco)],
  ['Svelte language registration', () => registerSvelteLanguage(monaco)],
  ['Astro language registration', () => registerAstroLanguage(monaco)],
  ['Glimmer language registration', () => registerGlimmerLanguages(monaco)],
  ['CUDA language registration', () => registerCudaLanguage(monaco)],
  ['Nim language registration', () => registerNimLanguage(monaco)],
  ['Lean language registration', () => registerLeanLanguage(monaco)],
  ['Typst language registration', () => registerTypstLanguage(monaco)],
  ['Zig language registration', () => registerZigLanguage(monaco)],
  ['Groovy language registration', () => registerGroovyLanguage(monaco)],
  ['CMake language registration', () => registerCMakeLanguage(monaco)],
  ['Swift language registration', () => registerSwiftLanguage(monaco)],
  ['JSONL language registration', () => registerJsonlLanguage(monaco)],
  ['dotenv language registration', () => registerDotenvLanguage(monaco)],
  ['Quarto language registration', () => registerQuartoLanguage(monaco)],
  ['Markdown language registration', () => registerMarkdownLanguage(monaco)],
  ['shell Markdown alias registration', () => registerShellMarkdownAliases(monaco)],
  ['delayer cancellation guard', installMonacoDelayerCancellationGuard],
  ['diff editor disposal guard', () => installMonacoDiffEditorDisposalGuard(monaco)],
  ['diff viewport tokenization', () => installMonacoDiffViewportTokenization(monaco)],
  ['peek references preview options', installMonacoPeekReferencesPreviewOptions],
  // Why: Monaco's built-in context-menu Paste reads navigator.clipboard, which is blocked in
  // Quirky's sandboxed renderer. Route it through the trusted IPC bridge so right-click Paste
  // works like Cmd+V (which already works via native events).
  ['context-menu paste', () => installMonacoContextMenuPaste(monaco)]
])

defineGraphiteMonacoThemes(monaco)

// Configure Monaco to use the locally bundled editor instead of CDN
loader.config({ monaco })

const unregisterEditorModelRegistry = editorModelRegistry.register(monaco)
if (import.meta.hot) {
  import.meta.hot.dispose(unregisterEditorModelRegistry)
}
// Re-export for convenience
export { monaco }
