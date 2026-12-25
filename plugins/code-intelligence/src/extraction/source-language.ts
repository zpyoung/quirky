import type { ParserOptions } from '@babel/parser'

/** `plugin` is a plugin's manifest, which declares contracts and holds no code. */
export type SourceLanguage = CodeLanguage | 'plugin'
type CodeLanguage = 'ts' | 'dts' | 'tsx' | 'js'

const DECORATORS = ['decorators', 'decoratorAutoAccessors'] as const

const PLUGINS: Readonly<Record<CodeLanguage, NonNullable<ParserOptions['plugins']>>> = {
  ts: ['typescript', ...DECORATORS],
  dts: [['typescript', { dts: true }], ...DECORATORS],
  tsx: ['typescript', 'jsx', ...DECORATORS],
  js: ['jsx', ...DECORATORS]
}

/** The language a file name stands for, or null for a file this index doesn't parse. */
export function sourceLanguage(relativePath: string): SourceLanguage | null {
  if (/(^|\/)quirky-plugin\.json$/.test(relativePath)) {
    return 'plugin'
  }
  if (/\.d\.[cm]?ts$/.test(relativePath)) {
    return 'dts'
  }
  if (/\.[cm]?ts$/.test(relativePath)) {
    return 'ts'
  }
  if (relativePath.endsWith('.tsx')) {
    return 'tsx'
  }
  return /\.[cm]?jsx?$/.test(relativePath) ? 'js' : null
}

/** Whether imports can name what a file declares. */
export function isCodePath(relativePath: string): boolean {
  const language = sourceLanguage(relativePath)
  return language !== null && language !== 'plugin'
}

export function parserPlugins(language: CodeLanguage): ParserOptions['plugins'] {
  return [...PLUGINS[language]]
}
