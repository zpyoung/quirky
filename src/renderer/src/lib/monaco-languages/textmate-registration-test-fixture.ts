import type * as Monaco from 'monaco-editor'
import { vi } from 'vitest'

export function createMonacoMock(registered: Monaco.languages.ILanguageExtensionPoint[] = []) {
  let tokensFactory: Monaco.languages.TokensProviderFactory | undefined
  const languages = {
    getLanguages: () => registered,
    register: vi.fn((language: Monaco.languages.ILanguageExtensionPoint) => {
      registered.push(language)
      return { dispose: vi.fn() }
    }),
    setLanguageConfiguration: vi.fn(() => ({ dispose: vi.fn() })),
    registerTokensProviderFactory: vi.fn(
      (_id: string, factory: Monaco.languages.TokensProviderFactory) => {
        tokensFactory = factory
        return { dispose: vi.fn() }
      }
    )
  }
  return {
    monaco: { languages },
    createTokensProvider() {
      if (!tokensFactory) {
        throw new Error('Tokens provider factory was not registered')
      }
      return tokensFactory.create()
    }
  }
}
