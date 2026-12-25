import {
  analyzedWorkspace,
  type AnalyzerPluginHost,
  type WorkspaceMember
} from '../behavior-review/analyzed-workspace'
import { BEHAVIOR_ANALYZER } from '../behavior-review/behavior-reviews'
import type { ProviderReader } from '../plugins/plugin-provider-read'
import { limitation } from './cited-answer'

/** How an agent asks for a path itself, instead of getting a map of the repository in its prompt. */
export async function codePathAccess(
  workspace: WorkspaceMember,
  plugins: AnalyzerPluginHost | null,
  reader: ProviderReader
): Promise<string> {
  if (!plugins) {
    return limitation('not-enabled').text
  }
  try {
    const found = await analyzedWorkspace(workspace, plugins)
    if (typeof found === 'string') {
      return limitation(found).text
    }
    const { projectKey, workspaceId } = found
    const route = { pluginKey: BEHAVIOR_ANALYZER, projectKey, name: 'cited_summary', version: 1 }
    const { available } = await plugins.providers.check(route, reader)
    if (!available) {
      return limitation('incompatible').text
    }
    if (!/^[\w:.-]+$/.test(projectKey)) {
      return limitation('failed').text
    }
    return [
      `Code Intelligence can say where a path of the code goes and what depends on it, with citations. Read its tools and guide with \`quirky plugin tools ${BEHAVIOR_ANALYZER} --project ${projectKey} --json\`, then call \`cited_summary\` for the paths you need.`,
      `The workspaceId is ${JSON.stringify(workspaceId)}. If a call is refused or there is no index, say so and go on with your usual work.`
    ].join('\n')
  } catch {
    return limitation('failed').text
  }
}
