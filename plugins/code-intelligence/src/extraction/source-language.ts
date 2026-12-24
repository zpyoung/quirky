import type { ParserOptions } from '@babel/parser'

export type SourceLanguage = 'ts' | 'dts' | 'tsx' | 'js'

const DECORATORS = ['decorators', 'decoratorAutoAccessors'] as const

const PLUGINS: Readonly<Record<SourceLanguage, NonNullable<ParserOptions['plugins']>>> = {
  ts: ['typescript', ...DECORATORS],
  dts: [['typescript', { dts: true }], ...DECORATORS],
  tsx: ['typescript', 'jsx', ...DECORATORS],
  js: ['jsx', ...DECORATORS]
}

/** The language a file name stands for, or null for a file this index doesn't parse. */
export function sourceLanguage(relativePath: string): SourceLanguage | null {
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

export function parserPlugins(language: SourceLanguage): ParserOptions['plugins'] {
  return [...PLUGINS[language]]
}
