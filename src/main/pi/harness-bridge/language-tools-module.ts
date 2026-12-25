import { LANGUAGE_TOOLS_CONTRACT } from '../../../shared/harness-bridge/language-tools-contract'
import type { ChatLanguageTools } from './chat-language-tools'
import {
  defineHostModule,
  HarnessBridgeError,
  hostRequest,
  type HostHarnessModule
} from './host-module'

const { requests } = LANGUAGE_TOOLS_CONTRACT
const MISSING = { status: 'unavailable', reason: 'server_missing' } as const

/** One chat's language tools. The workspace comes from the host, never from the extension. */
export function languageToolsModule(tools: ChatLanguageTools | null): HostHarnessModule {
  const share = tools?.share()
  const module = defineHostModule(LANGUAGE_TOOLS_CONTRACT, {
    requests: {
      useful: hostRequest(requests.useful, async (_params, { signal }) => ({
        useful: (await tools?.useful(signal)) ?? false
      })),
      'before-edit': hostRequest(requests['before-edit'], async ({ path }, { signal }) => ({
        kept: (await tools?.beforeEdit(path, signal)) ?? false
      })),
      ask: hostRequest(
        requests.ask,
        async (question, { signal }) =>
          (share && (await tools?.ask(question, share.until(signal)))) ?? MISSING
      ),
      check: hostRequest(
        requests.check,
        async (request, { signal }) =>
          (share && (await tools?.check(request, share.until(signal)))) ?? {
            files: request.paths.map((path) => ({ ...MISSING, path })),
            unchecked: 0
          }
      )
    },
    events: {}
  })
  return { ...module, stopped: () => share?.stop(new HarnessBridgeError('module-off')) }
}
