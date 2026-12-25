import { createRequire } from 'node:module'
import { join } from 'node:path'
import { TYPESCRIPT_LANGUAGE_COMPILER } from '../../shared/quirkyd-artifacts'
import { CompilerLibraries } from './compiler-libraries'
import type {
  LanguageAnswer,
  LanguageServerMessage,
  LanguageServerReply,
  LanguageServerStart
} from './language-question'
import { TypescriptNavigation } from './typescript-navigation'
import type { Compiler } from './typescript-view'

function loadNavigation(start: LanguageServerStart): TypescriptNavigation {
  const { compilerDirectory, root, configuration } = start
  const compilerPath = join(compilerDirectory, TYPESCRIPT_LANGUAGE_COMPILER)
  const compiler: Compiler = createRequire(compilerPath)(compilerPath)
  return new TypescriptNavigation(
    compiler,
    new CompilerLibraries(compilerDirectory),
    root,
    configuration
  )
}

let start: LanguageServerStart | null = null
let navigation: TypescriptNavigation | null = null

process.on('message', (message: LanguageServerMessage) => {
  if (message.type === 'start') {
    start = message
    return
  }
  let answer: LanguageAnswer
  try {
    if (!start) {
      throw new Error('not_started')
    }
    navigation ??= loadNavigation(start)
    answer = navigation.answer(message)
  } catch {
    // Compiler errors quote source and paths, so none of their text goes back.
    answer = { status: 'unavailable', reason: 'server_failed' }
  }
  const reply: LanguageServerReply = { type: 'answer', id: message.id, answer }
  process.send?.(reply)
})
process.on('disconnect', () => process.exit(0))
