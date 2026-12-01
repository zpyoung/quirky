import { useCallback, useMemo, useRef, useState } from 'react'
import {
  AGENT_CHAT_PERMISSION_MODE_OPTION_ID,
  closestPermissionModeWithin,
  isAgentChatPermissionMode
} from '../../../../../shared/agent-chat-permission-mode'
import { AGENT_SESSION_SWITCH_HARNESS_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session-runtime-capabilities'
import type {
  AgentSessionModelCatalogResult,
  AgentSessionModelOption
} from '../../../../../shared/agent-session-wire'
import { getExecutionHostLabel } from '../../../../../shared/execution-host'
import { getHostDisplayLabelOverrides } from '../../../../../shared/host-setting-overrides'
import type {
  AgentSessionSwitchBackgroundSummary,
  AgentSessionSwitchHarnessResult
} from '../../../../../shared/rpc-contract/structured-agent-session-switch-params'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import type {
  StructuredPromptItem,
  useStructuredAgentSession
} from '@/components/native-chat/use-structured-agent-session'
import { structuredAgentLabel } from '@/lib/structured-agent-session-launch-label'
import {
  readHostModelCatalogSnapshot,
  recordHostModelCatalogSnapshot
} from '@/runtime/host-model-catalog-snapshots'
import { callStructuredAgentSession } from '@/runtime/structured-agent-session-client'
import { useStructuredAgentSessionHostCapability } from '@/runtime/structured-agent-session-host-capability'
import { executionHostIdForStructuredTarget } from '@/runtime/structured-agent-session-owner'
import { switchStructuredAgentSessionHarness } from '@/runtime/structured-agent-session-switch-client'
import {
  useSwitchableHarnesses,
  type SwitchableHarnessReason
} from '@/runtime/use-switchable-harnesses'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import { modeLabel } from '../turn/ModeMarkerRow'
import type { SwitchConfirmDialogProps, SwitchConfirmFacts } from '../session/SwitchConfirmDialog'
import type {
  ComposerHarnessChoice,
  ComposerHarnessChoices,
  ComposerHarnessRow,
  ComposerHarnessSwitch
} from './composer-types'

type Controller = ReturnType<typeof useStructuredAgentSession>

/** What the switch reads of the chat: whether it is busy, and the journal that shows which
 *  harnesses it has used. */
export type ComposerHarnessController = Pick<
  Controller,
  'isWorking' | 'backgroundTasks' | 'prompts' | 'journalItems' | 'optionSurface'
>

type SwitchRefusal = Extract<AgentSessionSwitchHarnessResult, { status: 'refused' }>

/** A refused or unconfirmed switch, worded for the row that offers another try. */
export type ComposerHarnessSwitchFailure = {
  text: string
  /** Opens the Accounts page, on the section that fixes a sign-in or install where there is one. */
  openAccounts: () => void
  dismiss: () => void
}

type PendingSwitch = {
  agent: string
  options: Record<string, string> | undefined
  facts: SwitchConfirmFacts
  submitting: boolean
}

/** `unknown` is a switch whose outcome could not be confirmed, which is not a refusal. */
type Failure = {
  from: string
  to: string
  reason: SwitchRefusal['reason'] | 'unknown'
  detail?: string
}

const CATALOG_READ = { newLaunch: false, seedsModel: false } as const

function modelChoice(model: AgentSessionModelOption): ComposerHarnessChoice {
  const effort = model.efforts.find((candidate) => candidate.value === model.defaultEffort)
  const effortLabel = effort?.label ?? model.defaultEffort
  return {
    id: model.id,
    label: effortLabel ? `${model.label} · ${effortLabel}` : model.label,
    options: { model: model.id, ...(model.defaultEffort ? { effort: model.defaultEffort } : {}) },
    lastUsed: false
  }
}

function listedModels(
  target: RuntimeClientTarget,
  agent: string
): readonly AgentSessionModelOption[] | null {
  const catalog = readHostModelCatalogSnapshot(target, agent, CATALOG_READ)
  if (!catalog || catalog.origin === 'unknown' || catalog.models.length === 0) {
    return null
  }
  return [...catalog.models].sort((a, b) => Number(b.isDefault) - Number(a.isDefault))
}

/**
 * Reads the host's account-level catalog for `agent` into the snapshot store, and when the host
 * reports its first listing still running, holds a second read until that listing lands. A failed
 * read records nothing: it is not evidence the host has no list.
 */
async function loadHostCatalog(target: RuntimeClientTarget, agent: string): Promise<void> {
  const read = (params: { agent: string; waitForListing?: true }) =>
    callStructuredAgentSession<AgentSessionModelCatalogResult>(
      target,
      'agentSession.modelCatalog',
      params
    )
  try {
    let catalog = await read({ agent })
    recordHostModelCatalogSnapshot(target, agent, null, catalog)
    if (catalog.listingInProgress === true) {
      catalog = await read({ agent, waitForListing: true })
      recordHostModelCatalogSnapshot(target, agent, null, catalog)
    }
  } catch {
    // the picker settles on the default model
  }
}

function unavailableWords(reason: SwitchableHarnessReason | null, host: string): string {
  switch (reason) {
    case 'signed-out':
      return translate(
        'components.chat.composer.harnessSignedOut',
        'signed out, sign in in Accounts'
      )
    case 'not-on-host':
      return translate('components.chat.composer.harnessNotOnHost', 'not available on {{host}}', {
        host
      })
    case 'check-failed':
      return translate(
        'components.chat.composer.harnessCheckFailed',
        "couldn't check on {{host}}",
        { host }
      )
    default:
      return translate(
        'components.chat.composer.harnessNotInstalled',
        'not installed on {{host}}',
        { host }
      )
  }
}

function promptWords(prompt: StructuredPromptItem): string {
  const { body } = prompt
  if (body.kind === 'question') {
    return body.question
  }
  return [body.displayName ?? body.title, body.detail].filter((part) => part).join(': ')
}

function backgroundSummaries(
  controller: ComposerHarnessController
): AgentSessionSwitchBackgroundSummary[] {
  const view = controller.backgroundTasks
  if (!view.show) {
    return []
  }
  return view.tasks.map((task): AgentSessionSwitchBackgroundSummary => {
    const label = task.description ?? task.name ?? task.id
    return {
      kind: task.kind === 'agent' ? 'subagent' : task.kind === 'command' ? 'shell' : 'task',
      label
    }
  })
}

function localFacts(controller: ComposerHarnessController): SwitchConfirmFacts {
  return {
    turnRunning: controller.isWorking,
    background: backgroundSummaries(controller),
    pendingPrompts: controller.prompts.map((prompt) => ({
      kind: prompt.body.kind,
      text: promptWords(prompt)
    }))
  }
}

function interrupts(facts: SwitchConfirmFacts): boolean {
  return facts.turnRunning || facts.background.length > 0 || facts.pendingPrompts.length > 0
}

function refusalWords(failure: Failure): string {
  if (failure.reason === 'unknown') {
    return translate(
      'components.chat.composer.switchUnconfirmed',
      "Couldn't confirm the switch. Check the chat's engine."
    )
  }
  const to = structuredAgentLabel(failure.to)
  const stays = translate('components.chat.composer.switchStays', 'The chat stays on {{from}}.', {
    from: structuredAgentLabel(failure.from)
  })
  const couldNotStart = (why: string): string =>
    `${translate('components.chat.composer.switchCouldNotStart', "Couldn't start {{to}}: {{why}}.", { to, why })} ${stays}`
  switch (failure.reason) {
    case 'not-signed-in':
      return couldNotStart(
        translate('components.chat.composer.switchNotSignedIn', 'not signed in on this host')
      )
    case 'not-installed':
      return couldNotStart(
        translate('components.chat.composer.switchNotInstalled', 'not installed on this host')
      )
    case 'agent-unavailable':
      return couldNotStart(
        translate('components.chat.composer.switchUnavailable', 'not available on this host')
      )
    case 'same-agent':
      return translate(
        'components.chat.composer.switchSameAgent',
        'The chat is already on {{to}}.',
        { to }
      )
    case 'session-not-found':
      return couldNotStart(
        translate('components.chat.composer.switchNoSession', 'the chat is not open on the host')
      )
    case 'unsupported':
      return couldNotStart(
        translate('components.chat.composer.switchUnsupported', "this host can't switch engine")
      )
    case 'rewind-in-progress':
      return couldNotStart(
        translate('components.chat.composer.switchRewinding', 'a rewind is still running')
      )
    case 'start-failed':
      return couldNotStart(
        failure.detail ??
          translate('components.chat.composer.switchStartFailed', 'it did not start')
      )
  }
}

function openAccountsFor(failure: Failure): void {
  const { openSettingsTarget, openSettingsPage } = useAppStore.getState()
  const sectionId =
    failure.to === 'claude' || failure.to === 'codex' ? `accounts-${failure.to}` : undefined
  openSettingsTarget({ pane: 'accounts', repoId: null, ...(sectionId ? { sectionId } : {}) })
  openSettingsPage()
}

/**
 * Switching a chat's harness from the composer: the roster the picker and `/switch` list, the one
 * confirmation a switch that would interrupt work asks for, and the failure a refused switch leaves.
 * `harness` is undefined where the host serves no switch or lists only one harness, which is what
 * hides the picker and `/switch` there.
 */
export function useComposerHarnessSwitch(input: {
  controller: ComposerHarnessController
  sessionId: string
  /** The harness the chat is on now. */
  agent: string
  target: RuntimeClientTarget
  isVisible: boolean
}): {
  harness: ComposerHarnessSwitch | undefined
  confirm: SwitchConfirmDialogProps | null
  failure: ComposerHarnessSwitchFailure | null
} {
  const { controller, sessionId, agent, target, isVisible } = input
  const served = useStructuredAgentSessionHostCapability(
    target,
    AGENT_SESSION_SWITCH_HARNESS_RUNTIME_CAPABILITY
  )
  const roster = useSwitchableHarnesses(target, { hold: isVisible && served })
  const settings = useAppStore((state) => state.settings)
  const hostId = executionHostIdForStructuredTarget(target)
  const hostLabel =
    getHostDisplayLabelOverrides(settings).get(hostId) ?? getExecutionHostLabel(hostId)

  const [readCatalogs, setReadCatalogs] = useState<
    ReadonlyMap<string, readonly AgentSessionModelOption[] | null>
  >(() => new Map())
  const catalogRequests = useRef(new Set<string>())
  const prepare = useCallback(
    (harnessAgent: string) => {
      if (listedModels(target, harnessAgent) || catalogRequests.current.has(harnessAgent)) {
        return
      }
      catalogRequests.current.add(harnessAgent)
      void loadHostCatalog(target, harnessAgent).then(() =>
        setReadCatalogs((current) =>
          new Map(current).set(harnessAgent, listedModels(target, harnessAgent))
        )
      )
    },
    [target]
  )
  const modelsOf = useCallback(
    (harnessAgent: string) => readCatalogs.get(harnessAgent) ?? listedModels(target, harnessAgent),
    [readCatalogs, target]
  )

  const usedAgents = useMemo(() => {
    const used = new Set<string>()
    for (const item of controller.journalItems) {
      if (item.body.kind === 'switch') {
        used.add(item.body.fromAgent).add(item.body.toAgent)
      }
    }
    return used
  }, [controller.journalItems])

  const switchedOff: Partial<Record<string, boolean>> | undefined = settings?.nativeChatProviders
  const harnesses = useMemo(() => {
    const offered = roster.filter(
      (entry) => entry.agent === agent || switchedOff?.[entry.agent] !== false
    )
    return offered.some((entry) => entry.agent === agent)
      ? offered
      : [{ agent, state: 'available' as const, reason: null, capabilities: null }, ...offered]
  }, [agent, roster, switchedOff])
  const rows = useMemo<ComposerHarnessRow[]>(
    () =>
      harnesses.map((entry): ComposerHarnessRow => {
        const preselected = modelsOf(entry.agent)?.[0]
        return {
          agent: entry.agent,
          label: structuredAgentLabel(entry.agent),
          isCurrent: entry.agent === agent,
          unavailableReason:
            entry.state === 'unavailable' ? unavailableWords(entry.reason, hostLabel) : null,
          startsOn: preselected ? modelChoice(preselected).label : null,
          usedHere: entry.agent !== agent && usedAgents.has(entry.agent)
        }
      }),
    [agent, harnesses, hostLabel, modelsOf, usedAgents]
  )

  const [pending, setPending] = useState<PendingSwitch | null>(null)
  const [failure, setFailure] = useState<Failure | null>(null)
  const inFlight = useRef(false)
  const controllerRef = useRef(controller)
  controllerRef.current = controller

  const attempt = useCallback(
    async (
      to: string,
      options: Record<string, string> | undefined,
      interrupt: 'none' | 'stop-turn-and-background',
      carryPrompts: boolean
    ) => {
      if (inFlight.current) {
        return
      }
      inFlight.current = true
      setFailure(null)
      setPending((current) => (current ? { ...current, submitting: true } : current))
      try {
        const result = await switchStructuredAgentSessionHarness(target, sessionId, {
          agent: to,
          ...(options ? { options } : {}),
          interrupt,
          carryPrompts
        })
        if (result.status === 'busy') {
          setPending({
            agent: to,
            options,
            submitting: false,
            facts: {
              turnRunning: result.turnRunning,
              background: result.background,
              pendingPrompts: result.pendingPrompts.map(({ kind, text }) => ({ kind, text }))
            }
          })
          return
        }
        setPending(null)
        // the shown failure clears itself once the live status reports a harness other than `from`
        if (result.status === 'unknown') {
          setFailure({ from: agent, to, reason: 'unknown' })
        } else if (result.status === 'refused') {
          setFailure({
            from: agent,
            to,
            reason: result.reason,
            ...(result.detail ? { detail: result.detail } : {})
          })
        }
      } finally {
        inFlight.current = false
      }
    },
    [agent, sessionId, target]
  )

  const switchTo = useCallback(
    (to: string, options?: Record<string, string>) => {
      const facts = localFacts(controllerRef.current)
      if (interrupts(facts)) {
        setFailure(null)
        setPending({ agent: to, options, facts, submitting: false })
        return
      }
      void attempt(to, options, 'none', false)
    },
    [attempt]
  )

  const surface = controller.optionSurface
  const footerFor = useCallback(
    (to: string): string => {
      const label = structuredAgentLabel(to)
      const handoff = translate(
        'components.chat.composer.harnessFooter',
        'Switches now; {{agent}} gets the handoff with your next message.',
        { agent: label }
      )
      const modeOption = surface
        .getSnapshot()
        .find((descriptor) => descriptor.id === AGENT_CHAT_PERMISSION_MODE_OPTION_ID)
      const current = modeOption?.kind.type === 'select' ? modeOption.kind.currentValue : undefined
      if (!isAgentChatPermissionMode(current)) {
        return handoff
      }
      const lands = closestPermissionModeWithin(current, to)
      if (lands === current) {
        return handoff
      }
      const note = translate(
        'components.chat.composer.harnessPermissionNote',
        "Permission: {{from}} isn't available on {{agent}}, you'll be in {{to}}.",
        {
          from: modeLabel(current).toLowerCase(),
          to: modeLabel(lands).toLowerCase(),
          agent: label
        }
      )
      return `${handoff} ${note}`
    },
    [surface]
  )

  const choicesFor = useCallback(
    (to: string): ComposerHarnessChoices => {
      const models = modelsOf(to)
      if (!models && !readCatalogs.has(to)) {
        return { state: 'loading' }
      }
      const remembered: ComposerHarnessChoice[] = usedAgents.has(to)
        ? [
            {
              id: 'remembered',
              label: translate('components.chat.composer.harnessLastUsedModel', 'Last used model'),
              lastUsed: true
            }
          ]
        : []
      const listed = models?.map(modelChoice) ?? []
      const choices =
        remembered.length + listed.length > 0
          ? [...remembered, ...listed]
          : [
              {
                id: 'default',
                label: translate('components.chat.composer.harnessDefaultModel', 'Default model'),
                lastUsed: false
              }
            ]
      return { state: 'ready', choices }
    },
    [modelsOf, readCatalogs, usedAgents]
  )

  const harness = useMemo<ComposerHarnessSwitch | undefined>(
    () =>
      served && rows.length > 1
        ? {
            heading:
              target.kind === 'local'
                ? translate('components.chat.composer.harnessHeading', 'Engine')
                : translate('components.chat.composer.harnessHeadingHost', 'Engine on {{host}}', {
                    host: hostLabel
                  }),
            harnesses: rows,
            choicesFor,
            footerFor,
            prepare,
            switchTo
          }
        : undefined,
    [choicesFor, footerFor, hostLabel, prepare, rows, served, switchTo, target.kind]
  )

  const confirm = useMemo<SwitchConfirmDialogProps | null>(
    () =>
      pending
        ? {
            ...pending.facts,
            open: true,
            fromLabel: structuredAgentLabel(agent),
            toLabel: structuredAgentLabel(pending.agent),
            submitting: pending.submitting,
            onConfirm: () =>
              void attempt(
                pending.agent,
                pending.options,
                'stop-turn-and-background',
                pending.facts.pendingPrompts.length > 0
              ),
            onCancel: () => setPending(null)
          }
        : null,
    [agent, attempt, pending]
  )

  const shown = failure && failure.from === agent ? failure : null
  return {
    harness,
    confirm,
    failure: shown
      ? {
          text: refusalWords(shown),
          openAccounts: () => openAccountsFor(shown),
          dismiss: () => setFailure(null)
        }
      : null
  }
}
