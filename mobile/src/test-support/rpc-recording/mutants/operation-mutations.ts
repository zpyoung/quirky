import type { OperationMutation } from '../operation-module-loader'

/** Each edit must change visible state, proving `state()` observes the operation. */
export const OPERATION_MUTATIONS = {
  // A lost ack reads as a definite rejection, inviting a duplicate send.
  'native-chat-send-delivery-unknown': {
    file: 'mobile-native-chat-send.ts',
    before: `    return isRpcDeliveryUnknown(error) || isLogicalClientCutoverError(error)
      ? 'unknown'
      : 'rejected'`,
    after: `    return isLogicalClientCutoverError(error) ? 'unknown' : 'rejected'`
  },
  // A stale workspace response poisons the search cache.
  race: {
    file: 'generation-scoped-request-owner.ts',
    before: `    if (state.generation !== this.currentGeneration) {
      return 'retired-generation'
    }
`,
    after: ''
  },
  // Lets a null result envelope reach `result.ok`.
  acceptance: {
    file: 'task-project-board-reply-schema.ts',
    before: `export const taskProjectMutationStatusSchema = z.looseObject({
  ok: optionalOk,
  error: optionalProjectError
})`,
    after: `export const taskProjectMutationStatusSchema = z.unknown()`
  },
  // Interprets inside the request chain, abandoning the sibling comment request out of order.
  order: {
    file: 'use-mobile-tasks-item-detail-loading.tsx',
    before: `        linearIssueRead.request(
          client,
          {
            id: actionItem.source.id,
            workspaceId: actionItem.source.workspaceId
          },
          { timeoutMs: 30_000 }
        ),`,
    after: `        linearIssueRead
          .request(
            client,
            {
              id: actionItem.source.id,
              workspaceId: actionItem.source.workspaceId
            },
            { timeoutMs: 30_000 }
          )
          .then((response) => {
            linearIssueRead.interpret(response)
            return response
          }),`
  },
  // Decodes the envelope instead of the snapshot, so the Home card publishes nothing.
  'home-accounts-envelope': {
    file: 'mobile-home-host-requests.ts',
    before: 'const snapshot = decodeAccountsSnapshot(accounts.value)',
    after: 'const snapshot = decodeAccountsSnapshot(reply)'
  },
  // Writes every chunk at offset 0: the length still matches, only the bytes are wrong.
  'mobile-web-bundle-chunk-placement': {
    file: 'mobile-web-bundle-fetch.ts',
    before: 'whole.set(bytes, offset)',
    after: 'whole.set(bytes, 0)'
  },
  // Unchecked catalog reader: a reply with neither rows nor `unchanged` shows an empty host, not a
  // failure.
  'worktree-catalog-unchecked-reader': {
    file: 'worktree-catalog-operations.ts',
    before: "read: rpcResultVariant('worktree-catalog', worktreeCatalogSchema)",
    after:
      "read: (raw: unknown) => ({ compatible: true, variant: 'worktree-catalog', value: raw, salvage: { droppedPaths: [], droppedCount: 0 } })"
  },
  // Reads the push test result one level above the envelope, so an accepted test reports failure.
  // Re-anchored when step 7 deleted the cast the checked reader made unnecessary; same defect.
  'push-test-envelope': {
    file: 'notification-display-test.tsx',
    before: 'const result = delivered.value',
    after: 'const result = reply as unknown as typeof delivered.value'
  },
  // Publishes the repo reply's payload instead of the member the reader took off it.
  'task-screen-repo-envelope': {
    file: 'use-mobile-tasks-route-and-item-state.tsx',
    before: 'return newTabRepoListRead.interpret(reply) as RepoSummary[]',
    after: 'return (reply as { result?: unknown }).result as RepoSummary[]'
  },
  // The sheet keeps the previous workspace's teams after a switch.
  'linear-workspace-context-reload': {
    file: 'mobile-tasks-filter-pickers.tsx',
    before: `          void linearWorkspaceSelect
            .request(client, { workspaceId })
            .then(() => loadLinearContext())`,
    after: `          void linearWorkspaceSelect
            .request(client, { workspaceId })
            .then(() => undefined)`
  },
  // Reads the overrides one level above the settings envelope.
  'bot-overrides-envelope': {
    file: 'settings-read-operations.ts',
    before: "settings == null ? undefined : settingsField(settings, 'prBotAuthorOverrides')",
    after: "raw == null ? undefined : settingsField(raw, 'prBotAuthorOverrides')"
  },
  // Publishes the settings envelope instead of the accepted operation value.
  'workspace-context-envelope': {
    file: 'use-new-workspace-runtime-context.ts',
    before:
      '(settingsResult.value as NewWorktreeRuntimeSettings & { visibleTaskProviders?: unknown })',
    after:
      '(settingsRes.value.result as NewWorktreeRuntimeSettings & { visibleTaskProviders?: unknown })'
  },
  // Treats any successful linear.status reply as a connected Linear account.
  'home-providers-linear': {
    file: 'mobile-home-host-requests.ts',
    before: 'linearConnected: linear?.connected === true',
    after: 'linearConnected: linear !== null'
  },
  // Reads the host platform from the wrong result field.
  'repo-metadata-platform': {
    file: 'host-screen-reply-schema.ts',
    before: `  .looseObject({ platform: salvagedOptional('platform', z.enum(NODE_PLATFORM_NAMES)) })
  .transform((reply) => reply.platform ?? null)`,
    after: `  .looseObject({
    platform: salvagedOptional('platform', z.enum(NODE_PLATFORM_NAMES)),
    hostPlatform: salvagedOptional('hostPlatform', z.enum(NODE_PLATFORM_NAMES))
  })
  .transform((reply) => reply.hostPlatform ?? null)`
  },
  // Hydrates the runtime task settings from the envelope rather than the accepted value.
  'task-hydration-envelope': {
    file: 'use-mobile-tasks-runtime-hydration.tsx',
    before: '((settingsResult.value ?? {}) as RuntimeTaskSettings)',
    after: '((settingsResponse.result ?? {}) as RuntimeTaskSettings)'
  },
  // The shown preset no longer follows the tap.
  'task-preferences-optimistic': {
    file: 'use-mobile-tasks-client-settings-actions.tsx',
    before: `      setDefaultGitHubPreset(preset)
      if (!client || !taskUiReady) {
        return
      }`,
    after: `      if (!client || !taskUiReady) {
        setDefaultGitHubPreset(preset)
        return
      }`
  },
  // Publishes the settings envelope as the refreshed workspace runtime settings.
  'workspace-submit-envelope': {
    file: 'use-new-workspace-create-submit.ts',
    before: 'latestRuntimeSettings = settings.value as NewWorktreeRuntimeSettings',
    after: 'latestRuntimeSettings = settingsReply.result as NewWorktreeRuntimeSettings'
  },
  // Reads settings eagerly, so a null result throws before the sibling's refusal is checked.
  'new-tab-deferred-settings-read': {
    file: 'settings-read-operations.ts',
    before: '  value: () => settingsMember(raw),',
    after: '  value: ((settings) => () => settings)(settingsMember(raw)),'
  },
  // A correlated refusal reports the sibling's error instead of the operation's own.
  'new-tab-refusal-order': {
    file: 'mobile-new-tab-agent-loader.ts',
    before: `  const readSettings = newTabSettingsRead.interpret(settingsResponse)`,
    after: `  const detected0 = detectedAgents.interpret(detectedAgents.reply)
  void detected0
  const readSettings = newTabSettingsRead.interpret(settingsResponse)`
  },
  // Publishes an unaccepted read, blanking settings a refusal should have left alone. Invisible
  // to any scenario that refuses before the screen ever held data.
  'workspace-context-refusal-blanks': {
    file: 'use-new-workspace-runtime-context.ts',
    before: `      if (settingsValue) {
        setRuntimeSettings(settingsValue)
      }`,
    after: '      setRuntimeSettings(settingsValue)'
  },
  // A refused send loses the composed draft.
  'terminal-send-refusal-restores-draft': {
    file: 'use-mobile-session-terminal-send-actions.ts',
    before: `      if (!accepted) {
        restoreRejectedDraft()
      }`,
    after: `      if (accepted) {
        restoreRejectedDraft()
      }`
  },
  // Opens the terminal against the first listed repo's machine.
  'worktree-connection-first-repo': {
    file: 'use-mobile-session-accessory-selection.ts',
    before: 'return repos.find((repo) => repo.id === repoId)?.connectionId?.trim() || null',
    after: 'return repos[0]?.connectionId?.trim() || null'
  },
  // A refused checks leg takes the whole sidebar to `error`.
  'pr-sidebar-checks-failure-state': {
    file: 'mobile-pr-sidebar-state.ts',
    before: `      return {
        kind: 'ready',
        data: { pr, details: null, checks: [], checksError: checksOutcome.error }
      }`,
    after: '      return failureState(checksOutcome.error)'
  },
  // A tokenless phone claims the floor under an empty id.
  'display-mode-unconditional-client': {
    file: 'use-mobile-session-terminal-stream-display.ts',
    before: `          ...(deviceTokenRef.current
            ? { client: { id: deviceTokenRef.current, type: 'mobile' as const } }
            : {}),`,
    after: `          client: { id: deviceTokenRef.current, type: 'mobile' as const },`
  },
  // Tells the host to drive at a null size before any surface measured one.
  'display-mode-unmeasured-viewport': {
    file: 'use-mobile-session-terminal-stream-display.ts',
    before: `          ...(viewportRef.current && next === 'auto' ? { viewport: viewportRef.current } : {})`,
    after: `          ...(next === 'auto' ? { viewport: viewportRef.current } : {})`
  },
  // Sends `afterTabId: null` instead of omitting it.
  'create-after-tab-id-null': {
    file: 'use-mobile-session-terminal-create-actions.ts',
    before: '      const afterTabId = activeSessionTabId ?? undefined',
    after: '      const afterTabId = activeSessionTabId'
  },
  // Swaps the two quick-command members, so a saved shell command arrives as an agent prompt and an
  // agent prompt arrives as a startup command. Invisible to any scenario that fills neither.
  'create-quick-command-keys': {
    file: 'mobile-session-terminal-create-request.ts',
    before: `    ...(options?.startupCommand ? { command: options.startupCommand } : {}),
    ...(options?.startupCommandDelivery
      ? { startupCommandDelivery: options.startupCommandDelivery }
      : {}),
    ...(options?.agentPrompt ? { agentPrompt: options.agentPrompt } : {}),`,
    after: `    ...(options?.startupCommand ? { agentPrompt: options.startupCommand } : {}),
    ...(options?.startupCommandDelivery
      ? { startupCommandDelivery: options.startupCommandDelivery }
      : {}),
    ...(options?.agentPrompt ? { command: options.agentPrompt } : {}),`
  },
  // A second tap while the host is answering opens a second terminal.
  'create-second-tap-in-flight': {
    file: 'use-mobile-session-terminal-create-actions.ts',
    before: '    if (creatingTerminalRef.current) {',
    after: '    if (false && creatingTerminalRef.current) {'
  },
  // A refused tab load skips the terminal load and both refresh timers.
  'startup-tab-load-rejects-sequence': {
    file: 'use-mobile-session-startup.ts',
    before: '      await ensureSessionTabs().catch(() => null)',
    after: '      await ensureSessionTabs()'
  },
  // Accepts a `null` Linear status; only the `result-null` matrix partition can see it.
  'linear-status-nullable': {
    file: 'task-list-reply-schema.ts',
    before: `  activeWorkspaceId: salvagedOptional('activeWorkspaceId', z.string().nullable())
})`,
    after: `  activeWorkspaceId: salvagedOptional('activeWorkspaceId', z.string().nullable())
}).nullable()`
  },
  // Collapses an explicit `avatarUrl: null` into absence.
  'assignable-user-avatar-null-collapse': {
    file: 'task-provider-entity-reply-schema.ts',
    before: `  name: prNullableText('name'),
  avatarUrl: prNullableText('avatarUrl')`,
    after: `  name: prNullableText('name'),
  avatarUrl: prText('avatarUrl')`
  },
  // Publishes the settings envelope as the refreshed task runtime settings.
  'task-workspace-envelope': {
    file: 'use-mobile-tasks-workspace-create-actions.tsx',
    before: 'latestRuntimeTaskSettings = (settingsResult.value ?? {}) as RuntimeTaskSettings',
    after: 'latestRuntimeTaskSettings = (settingsReply.result ?? {}) as RuntimeTaskSettings'
  }
} as const satisfies Record<string, Omit<OperationMutation, 'name'>>

export type Mutation = keyof typeof OPERATION_MUTATIONS

/** The spec the loader applies, carrying the name only so a half-applied anchor can report it. */
export function operationMutation(name: Mutation): OperationMutation {
  return { name, ...OPERATION_MUTATIONS[name] }
}
