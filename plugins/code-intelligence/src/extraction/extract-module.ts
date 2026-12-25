import { parse } from '@babel/parser'
import { ConditionReader } from './condition-reader'
import { DeclarationCollector } from './declaration-collector'
import { ExpressionReader } from './expression-reference'
import { emptyFacts, FactRecorder } from './fact-recorder'
import type { ModuleFacts } from './module-facts'
import { HandoffRecorder } from './handoff-recorder'
import { ModuleLinkage } from './module-linkage'
import { ModuleWalker } from './module-walker'
import { pluginManifestFacts } from './plugin-manifest-facts'
import { parserPlugins, type SourceLanguage } from './source-language'
import { SourceText } from './source-text'
import { ValueDeclarations } from './value-declarations'
import { WriteEffects } from './write-effects'

/** Reads one file on its own. The same text always gives the same facts, whatever is around it. */
export function extractModule(text: string, language: SourceLanguage): ModuleFacts {
  try {
    if (language === 'plugin') {
      return pluginManifestFacts(text)
    }
    const { program, comments, errors } = parse(text, {
      sourceType: 'unambiguous',
      plugins: parserPlugins(language),
      errorRecovery: true,
      attachComment: false,
      allowAwaitOutsideFunction: true,
      allowReturnOutsideFunction: true,
      allowUndeclaredExports: true
    })
    const recorder = new FactRecorder(new SourceText(text, comments ?? []))
    const reader = new ExpressionReader(recorder)
    const values = new ValueDeclarations(recorder, reader)
    const declarations = new DeclarationCollector(recorder, reader, values)
    const linkage = new ModuleLinkage(recorder, reader, declarations)
    const effects = new WriteEffects(recorder, reader)
    const handoffs = new HandoffRecorder(recorder, reader)
    const conditions = new ConditionReader(recorder, reader)
    new ModuleWalker(
      recorder,
      reader,
      values,
      declarations,
      linkage,
      effects,
      handoffs,
      conditions
    ).program(program)
    return { ...recorder.facts, state: errors?.length ? 'partial' : 'indexed' }
  } catch {
    // One file nobody can parse is counted as failed. It must not cost the others their index.
    return emptyFacts('failed')
  }
}
