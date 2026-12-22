import { describe, expect, it } from 'vitest'
import {
  documentModuleNames,
  documentModuleSource,
  exportedLifecycleFunctions,
  parseTimeEffects,
  sequenceCalls,
  topLevelDeclarationsReachAnElement
} from '../../test-support/webview-document-census'

// ES module bodies run once per page while the web component mounts the document many times, so a
// module may declare and never run: an effect at parse time would survive every stop.
const DIRECTORY = import.meta.dirname

/** The entry is the one file allowed a statement at its top level — it is the call. */
const ENTRY = 'native-document-entry'

/** The sequence that calls the starts, which is not a module with a start of its own. */
const THE_SEQUENCE = 'create-terminal-document'

const MODULES = documentModuleNames(DIRECTORY, [ENTRY])

const moduleSource = (name: string) => documentModuleSource(DIRECTORY, name)

const sequenceCallsTo = (functionName: string) =>
  sequenceCalls(moduleSource(THE_SEQUENCE), functionName, [
    'startTerminalDocument',
    'stopTerminalDocument'
  ])

describe('the document modules at parse time', () => {
  it('do no work: every effect is in a start function the hosts call', () => {
    expect(MODULES.length).toBeGreaterThan(30)
    expect(MODULES.flatMap((name) => parseTimeEffects(name, moduleSource(name)))).toEqual([])
  })

  it('declare nothing that reaches an element', () => {
    // A declaration whose initialiser reads an element is work by effect, whatever its shape.
    for (const name of MODULES) {
      expect({
        name,
        reaches: topLevelDeclarationsReachAnElement(name, moduleSource(name))
      }).toEqual({ name, reaches: false })
    }
  })

  it('start and stop: the sequence calls every one there is, and undoes them in reverse', () => {
    // Compared by name: a count would agree for a module exporting a start nobody runs.
    // `stopEdgeScroll` ends a drag rather than a lifecycle; `stopSelectionOverlay` reaches it.
    const exported = (keyword: 'start' | 'stop') =>
      MODULES.filter((name) => name !== THE_SEQUENCE).flatMap((name) =>
        exportedLifecycleFunctions(moduleSource(name), keyword, 'TerminalDocumentScope')
      )

    const started = sequenceCallsTo('startTerminalDocument')
    // `cancelDocumentFrames` is not a module's stop; its position is asserted below.
    const stopped = sequenceCallsTo('stopTerminalDocument').filter(
      (name) => name !== 'cancelDocumentFrames'
    )
    expect([...started].sort()).toEqual(exported('start').sort())
    expect([...stopped].sort()).toEqual(
      exported('stop')
        .filter((name) => name !== 'stopEdgeScroll')
        .sort()
    )

    // Stops run in reverse start order and the frames go last, so nothing is torn down in use.
    const paired = started.filter((name) => stopped.includes(name.replace(/^start/, 'stop')))
    expect(paired.map((name) => name.replace(/^start/, 'stop'))).toEqual(
      stopped.filter((name) => paired.includes(name.replace(/^stop/, 'start'))).toReversed()
    )
    expect(sequenceCallsTo('stopTerminalDocument').at(-1)).toBe('cancelDocumentFrames')
  })
})
