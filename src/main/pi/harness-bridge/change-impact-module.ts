import { isAbsolute, join } from 'node:path'
import { CHANGE_IMPACT_CONTRACT } from '../../../shared/harness-bridge/change-impact-contract'
import type { LanguageToolsAnswer } from '../../../shared/harness-bridge/language-tools-contract'
import { readContainedSource, sourceDirectoryCheck } from '../../plugins/contained-source-file'
import { sourceLines } from './introduced-diagnostics'
import { ChatChangeImpact } from './chat-change-impact'
import type { HarnessChat } from './chat-capabilities'
import { columnOf, pathInWorkspace, type ChatLanguageTools } from './chat-language-tools'
import {
  defineHostModule,
  HarnessBridgeError,
  hostRequest,
  type HostHarnessModule
} from './host-module'
import type { ImpactProviderSource } from './impact-provider'

const { requests } = CHANGE_IMPACT_CONTRACT
const NO_SERVER = { status: 'unavailable', reason: 'server_missing' } as const
const NO_PROVIDER = { status: 'unavailable', reason: 'no-provider' } as const
type Navigation = Parameters<ChatLanguageTools['ask']>[0]

/** The first line that has the name, for a question without an index to say where it stands. */
async function lineWith(
  root: string,
  path: string,
  symbol: string,
  signal: AbortSignal
): Promise<number | null> {
  const inside = await pathInWorkspace(root, path)
  const read =
    inside && (await readContainedSource(root, inside, sourceDirectoryCheck(root), signal))
  if (!read || read.kind !== 'file') {
    return null
  }
  const text = read.bytes.toString('utf8')
  const at = sourceLines(text).findIndex((_line, index) => columnOf(text, index + 1, symbol))
  return at === -1 ? null : at + 1
}

async function navigate(
  tools: ChatLanguageTools,
  {
    kind,
    path,
    line,
    symbol
  }: Pick<Navigation, 'kind' | 'path'> & { line?: number; symbol: string },
  signal: AbortSignal
): Promise<LanguageToolsAnswer> {
  const root = await tools.root()
  if (typeof root !== 'string') {
    const isRemote = root.refused === 'peer_unsupported'
    return { ...NO_SERVER, reason: isRemote ? 'peer_unsupported' : 'workspace_unavailable' }
  }
  const file = isAbsolute(path) ? path : join(root, path)
  const at = line ?? (await lineWith(root, file, symbol, signal))
  return at === null
    ? { ...NO_SERVER, reason: 'position_unavailable' }
    : tools.ask({ kind, path: file, line: at, symbol }, signal)
}

/** One chat's impact questions. The workspace, the provider and the grant come from the host. */
export function changeImpactModule(
  source: ImpactProviderSource | null,
  chat: HarnessChat,
  workspaceId: string,
  tools: ChatLanguageTools | null
): HostHarnessModule {
  const impact = source && tools && new ChatChangeImpact(source, chat, workspaceId, tools)
  const share = tools?.share()
  const module = defineHostModule(CHANGE_IMPACT_CONTRACT, {
    requests: {
      available: hostRequest(
        requests.available,
        async () => (await impact?.available()) ?? NO_PROVIDER
      ),
      'before-edit': hostRequest(requests['before-edit'], async ({ path }, { signal }) => ({
        kept: (await tools?.beforeEdit(path, signal)) ?? false
      })),
      ask: hostRequest(
        requests.ask,
        async (question, { signal, checks }) =>
          (await impact?.ask(question, signal, checks)) ?? NO_PROVIDER
      ),
      more: hostRequest(
        requests.more,
        async ({ cursor }, { signal }) => (await impact?.more(cursor, signal)) ?? NO_PROVIDER
      ),
      expand: hostRequest(
        requests.expand,
        async ({ step }, { signal }) => (await impact?.expand(step, signal)) ?? NO_PROVIDER
      ),
      problems: hostRequest(requests.problems, async ({ paths, missedEdits }, { signal }) => {
        const until = share?.until(signal)
        const root = await tools?.root()
        return typeof root === 'string' && tools && until
          ? tools.check(
              { paths: paths.map((path) => join(root, path)), missedEdits, automatic: false },
              until
            )
          : { files: paths.map((path) => ({ ...NO_SERVER, path })), unchecked: 0 }
      }),
      navigate: hostRequest(
        requests.navigate,
        async (question, { signal }) =>
          (tools && share && (await navigate(tools, question, share.until(signal)))) ?? NO_SERVER
      )
    },
    events: {}
  })
  return {
    ...module,
    stopped: () => {
      impact?.stop()
      share?.stop(new HarnessBridgeError('module-off'))
    }
  }
}
