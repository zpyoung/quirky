import {
  connectLinear,
  disconnectLinear,
  getLinearStatus,
  selectLinearWorkspace,
  testLinearConnection,
  searchLinearIssues,
  readLinearIssueContext,
  searchLinearIssuesForAgents
} from './runtime-linear-command-dependencies'
import type {
  LinearIssueRequest,
  LinearWorkspaceSelection
} from './runtime-linear-command-dependencies'
import { _resetPreflightCache } from '../preflight/agent-detection'
import { RuntimeLinearReadCommands } from './runtime-linear-read-commands'

export class RuntimeLinearCommands extends RuntimeLinearReadCommands {
  async linearConnect(apiKey: string): ReturnType<typeof connectLinear> {
    const result = await connectLinear(apiKey)
    if (result.ok) {
      _resetPreflightCache()
    }
    return result
  }

  linearDisconnect(workspaceId?: string): { ok: true } {
    disconnectLinear(workspaceId)
    _resetPreflightCache()
    return { ok: true }
  }

  linearSelectWorkspace(workspaceId: LinearWorkspaceSelection): ReturnType<typeof getLinearStatus> {
    return selectLinearWorkspace(workspaceId)
  }

  linearStatus(): ReturnType<typeof getLinearStatus> {
    return getLinearStatus()
  }

  linearTestConnection(workspaceId?: string): ReturnType<typeof testLinearConnection> {
    return testLinearConnection(workspaceId)
  }

  linearSearchIssues(
    query: string,
    limit = 20,
    workspaceId?: LinearWorkspaceSelection
  ): ReturnType<typeof searchLinearIssues> {
    return searchLinearIssues(query, Math.min(Math.max(1, limit), 50), workspaceId)
  }

  linearSearchForAgents(args: {
    query: string
    limit?: number
    workspaceId?: (string & {}) | 'all'
  }): ReturnType<typeof searchLinearIssuesForAgents> {
    return searchLinearIssuesForAgents(args)
  }

  linearIssueContext(request: LinearIssueRequest): ReturnType<typeof readLinearIssueContext> {
    return readLinearIssueContext(request, (context) => this.linearResolveCurrentIssue(context))
  }
}
