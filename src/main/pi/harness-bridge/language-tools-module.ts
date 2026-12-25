import { LANGUAGE_TOOLS_CONTRACT } from '../../../shared/harness-bridge/language-tools-contract'
import { worktreeWorkspaceKey } from '../../../shared/workspace-scope'
import type { LanguageHost } from '../../language-navigation/language-lease'
import type { HarnessChat } from './chat-capabilities'
import { ChatLanguageTools } from './chat-language-tools'
import type { EditedFileReads } from './edited-file-read'
import {
  defineHostModule,
  HarnessBridgeError,
  hostRequest,
  type HostHarnessModule
} from './host-module'

const { requests } = LANGUAGE_TOOLS_CONTRACT
const MISSING = { status: 'unavailable', reason: 'server_missing' } as const

/** One chat's language tools. The workspace comes from the host, never from the extension. */
export function languageToolsModule(
  host: LanguageHost | null,
  { workspace, workspaceKind }: Pick<HarnessChat, 'workspace' | 'workspaceKind'>,
  reads: EditedFileReads
): HostHarnessModule {
  const workspaceId = workspaceKind === 'folder' ? workspace : worktreeWorkspaceKey(workspace)
  const tools = host && new ChatLanguageTools(host, workspaceId, reads)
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
        async (question, { signal }) => (await tools?.ask(question, signal)) ?? MISSING
      ),
      check: hostRequest(
        requests.check,
        async (request, { signal }) =>
          (await tools?.check(request, signal)) ?? {
            files: request.paths.map((path) => ({ ...MISSING, path })),
            unchecked: 0
          }
      )
    },
    events: {}
  })
  return { ...module, stopped: () => tools?.stop(new HarnessBridgeError('module-off')) }
}
