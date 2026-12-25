import type { z } from 'zod'
import {
  SHORTER_OUTPUT_CONTRACT,
  SHORTER_OUTPUT_LIMITS,
  type KeptOutput
} from '../../../shared/harness-bridge/shorter-output-contract'
import type { HarnessExtensionPlan } from './harness-extension-plan'
import {
  defineHostModule,
  hostEvent,
  hostRequest,
  type HostHarnessModule,
  type HostModuleCall
} from './host-module'
import type { KeptOutputs } from './kept-outputs'

const { requests, events } = SHORTER_OUTPUT_CONTRACT
type Piece = z.infer<typeof requests.keep.params>

/** The chat's own words for the last request, which phones show too. */
function requestNote({
  outputs,
  characters,
  stopped
}: z.infer<(typeof events)['request-shortened']>): string | null {
  if (stopped) {
    return 'The provider refused a shortened request, so this chat sends whole output until it starts again.'
  }
  return outputs === 0
    ? null
    : `The last request left out about ${Math.ceil(characters / 1000)} KB from ${outputs} tool ${outputs === 1 ? 'output' : 'outputs'}. The agent can read it back.`
}

/** One chat's originals. The chat and its workspace come from the connection, never the message. */
export function shorterOutputModule(
  kept: KeptOutputs,
  qualifies: HarnessExtensionPlan['qualifies']
): HostHarnessModule {
  /** Pieces arrive in order, one output at a time; one cut off is replaced by the next. */
  let arriving: { output: KeptOutput; parts: number } | null = null

  const assembled = ({ part, parts, text, ...output }: Piece): KeptOutput | null => {
    if (part === 0) {
      arriving = { output: { ...output, text }, parts: 1 }
    } else if (
      arriving?.output.operation === output.operation &&
      arriving.parts === part &&
      arriving.output.text.length + text.length <= SHORTER_OUTPUT_LIMITS.output
    ) {
      arriving = {
        output: { ...output, text: arriving.output.text + text },
        parts: part + 1
      }
    } else {
      arriving = null
    }
    if (arriving?.parts !== parts) {
      return null
    }
    const { output: whole } = arriving
    arriving = null
    return whole
  }
  const scopeOf = ({ scope: { session, workspace } }: HostModuleCall) => ({ session, workspace })

  return defineHostModule(SHORTER_OUTPUT_CONTRACT, {
    requests: {
      terms: hostRequest(requests.terms, () => ({
        nativeCompaction: qualifies('native-compaction'),
        signedCompaction: qualifies('extension-signed-compaction')
      })),
      keep: hostRequest(requests.keep, (piece, call) => {
        const output = assembled(piece)
        return { kept: output !== null && kept.keep(scopeOf(call), output) }
      }),
      recall: hostRequest(requests.recall, (request, call) => kept.recall(scopeOf(call), request))
    },
    events: {
      'request-shortened': hostEvent(events['request-shortened'], (report, call) =>
        call.note(requestNote(report))
      )
    }
  })
}
