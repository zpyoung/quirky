import { parse } from '@babel/parser'
import { DeclarationCollector } from './declaration-collector'
import { ExpressionReader } from './expression-reference'
import { emptyFacts, FactRecorder } from './fact-recorder'
import type { ModuleFacts } from './module-facts'
import { ModuleLinkage } from './module-linkage'
import { ModuleWalker } from './module-walker'
import { parserPlugins, type SourceLanguage } from './source-language'
import { SourceText } from './source-text'
import { ValueDeclarations } from './value-declarations'
import { WriteEffects } from './write-effects'

/** Reads one file on its own. The same text always gives the same facts, whatever is around it. */
export function extractModule(text: string, language: SourceLanguage): ModuleFacts {
  try {
    const { program, errors } = parse(text, {
      sourceType: 'unambiguous',
      plugins: parserPlugins(language),
      errorRecovery: true,
      attachComment: false,
      allowAwaitOutsideFunction: true,
      allowReturnOutsideFunction: true,
      allowUndeclaredExports: true
    })
    const recorder = new FactRecorder(new SourceText(text))
    const reader = new ExpressionReader(recorder)
    const values = new ValueDeclarations(recorder, reader)
    const declarations = new DeclarationCollector(recorder, reader, values)
    const linkage = new ModuleLinkage(recorder, reader, declarations)
    const effects = new WriteEffects(recorder, reader)
    new ModuleWalker(recorder, reader, values, declarations, linkage, effects).program(program)
    return { ...recorder.facts, state: errors?.length ? 'partial' : 'indexed' }
  } catch {
    // One file nobody can parse is counted as failed. It must not cost the others their index.
    return emptyFacts('failed')
  }
}
