import { useEffect, useMemo, useState } from 'react'
import { Loader2, MessageSquarePlus } from 'lucide-react'
import AgentLaunchPicker from '@/components/agent/AgentLaunchPicker'
import { isTuiAgent } from '../../../../shared/tui-agent-config'
import type { AgentLaunchOverrides } from '../../../../shared/fork-automation-launch-settings/agent-launch-overrides'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { translate } from '@/i18n/i18n'
import { getAgentCatalog, getAgentLabel } from '@/lib/agent-catalog'
import {
  buildAgentSessionContinuationPrompt,
  hasFullAgentSessionContext,
  type AgentSessionContinuationContextMode,
  type AgentSessionContinuationRequest
} from '@/lib/agent-session-continuation'
import {
  detectAgentSessionContinuationAgents,
  launchAgentSessionContinuation
} from '@/lib/launch-agent-session-continuation'
import { useAppStore } from '@/store'
import { isTuiAgentEnabled } from '../../../../shared/tui-agent-selection'
import { PI_BOLT_AGENT_ID } from '../../../../shared/plugins/pi-bolt-agent-id'
import type { TuiAgent } from '../../../../shared/tui-agent'
import {
  chooseInitialContinuationAgent,
  hasSpecificStartDirectory,
  unsupportedChatStartDirectoryMessage
} from './agent-session-continuation-selection'

type AgentSessionContinuationDialogProps = {
  open: boolean
  request: AgentSessionContinuationRequest | null
  onOpenChange: (open: boolean) => void
  /** Fires after the new session launched, so a host can step aside for the new tab. */
  onStarted?: () => void
}

const EMPTY_DISABLED_AGENTS: TuiAgent[] = []

export function AgentSessionContinuationDialog({
  open,
  request,
  onOpenChange,
  onStarted
}: AgentSessionContinuationDialogProps): React.JSX.Element {
  const settings = useAppStore((state) => state.settings)
  const [detectedAgents, setDetectedAgents] = useState<TuiAgent[]>([])
  const [selectedAgent, setSelectedAgent] = useState<TuiAgent | null>(null)
  const [launchOverrides, setLaunchOverrides] = useState<AgentLaunchOverrides>()
  const [contextMode, setContextMode] = useState<AgentSessionContinuationContextMode>('focused')
  const [detecting, setDetecting] = useState(true)
  const [selectedPiBolt, setSelectedPiBolt] = useState(false)
  const [detectionFailed, setDetectionFailed] = useState(false)
  const [starting, setStarting] = useState(false)
  const [showStarting, setShowStarting] = useState(false)
  const disabledAgents = settings?.disabledTuiAgents ?? EMPTY_DISABLED_AGENTS

  const agents = useMemo(
    () =>
      getAgentCatalog().filter(
        (agent) => detectedAgents.includes(agent.id) && isTuiAgentEnabled(agent.id, disabledAgents)
      ),
    [detectedAgents, disabledAgents]
  )
  const hasFullContext = request ? hasFullAgentSessionContext(request.source) : false
  const specificStartDirectory = hasSpecificStartDirectory(
    request?.initialCwd,
    request?.workspacePath
  )
  const piBoltStartDirectoryBlocked = selectedPiBolt && specificStartDirectory

  useEffect(() => {
    if (!open || !request) {
      return
    }
    let cancelled = false
    setDetecting(true)
    setDetectionFailed(false)
    setDetectedAgents([])
    setSelectedAgent(null)
    setSelectedPiBolt(false)
    setLaunchOverrides(undefined)
    setContextMode('focused')
    void detectAgentSessionContinuationAgents(request.worktreeId)
      .then((detected) => {
        if (cancelled) {
          return
        }
        const enabled = detected.filter((agent) => isTuiAgentEnabled(agent, disabledAgents))
        setDetectedAgents(enabled)
        setSelectedAgent(
          chooseInitialContinuationAgent({
            availableAgents: enabled,
            sourceAgent: request.source.sourceAgent,
            defaultAgent: settings?.defaultTuiAgent
          })
        )
        // Why guard-aware: the chat default only applies where a chat can honor the
        // requested start directory; otherwise the TUI choice stands.
        setSelectedPiBolt(
          settings?.defaultAgentOpensChat === true &&
            settings?.newChatEngine?.agent === PI_BOLT_AGENT_ID &&
            !hasSpecificStartDirectory(request.initialCwd, request.workspacePath)
        )
      })
      .catch((error) => {
        console.error('Agent detection failed for continuation dialog', error)
        if (!cancelled) {
          setDetectedAgents([])
          setSelectedAgent(null)
          setDetectionFailed(true)
        }
      })
      .finally(() => {
        if (!cancelled) {
          setDetecting(false)
        }
      })

    return () => {
      cancelled = true
    }
  }, [
    disabledAgents,
    open,
    request,
    settings?.defaultTuiAgent,
    settings?.defaultAgentOpensChat,
    settings?.newChatEngine?.agent
  ])

  useEffect(() => {
    if (!starting) {
      setShowStarting(false)
      return
    }
    // Why: local launches are often instant; defer the spinner so fast paths do not flicker.
    const timer = window.setTimeout(() => setShowStarting(true), 200)
    return () => window.clearTimeout(timer)
  }, [starting])

  const handleStart = async (): Promise<void> => {
    if (
      !request ||
      (!selectedAgent && !selectedPiBolt) ||
      piBoltStartDirectoryBlocked ||
      starting
    ) {
      return
    }
    const prompt = buildAgentSessionContinuationPrompt(request.source, contextMode)
    if (!prompt) {
      return
    }
    setStarting(true)
    const launched = await launchAgentSessionContinuation({
      ...(selectedPiBolt
        ? { agent: 'chat' as const, engine: PI_BOLT_AGENT_ID }
        : { agent: selectedAgent as TuiAgent }),
      ...(launchOverrides ? { launchOverrides } : {}),
      prompt,
      worktreeId: request.worktreeId,
      groupId: request.groupId,
      initialCwd: request.initialCwd,
      launchSource: request.launchSource
    })
    setStarting(false)
    if (launched) {
      onOpenChange(false)
      onStarted?.()
    }
  }

  const sourceName = request?.source.sourceTitle?.trim()
  const sourceAgentLabel = request?.source.sourceAgent
    ? getAgentLabel(request.source.sourceAgent)
    : null
  const startDisabled =
    detecting ||
    starting ||
    piBoltStartDirectoryBlocked ||
    (!selectedAgent && !selectedPiBolt) ||
    (agents.length === 0 && !selectedPiBolt)

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!starting) {
          onOpenChange(nextOpen)
        }
      }}
    >
      <DialogContent className="min-w-0 sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-sm">
            <MessageSquarePlus className="size-4" />
            {translate(
              'components.agentSessionContinuation.dialogTitle',
              'Hand Off to Another Agent'
            )}
          </DialogTitle>
          <DialogDescription className="text-xs">
            {translate(
              'components.agentSessionContinuation.dialogDescription',
              'Start a fresh Agent session from this stopping point. The original session stays unchanged.'
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="min-w-0 space-y-4">
          <div className="min-w-0 rounded-md border border-border bg-muted/30 px-3 py-2">
            <div className="truncate text-xs font-medium">
              {sourceName ||
                translate('components.agentSessionContinuation.untitledSession', 'Current session')}
            </div>
            {sourceAgentLabel ? (
              <div className="mt-0.5 text-[11px] text-muted-foreground">
                {translate(
                  'components.agentSessionContinuation.originalAgent',
                  'Original Agent: {{agent}}',
                  { agent: sourceAgentLabel }
                )}
              </div>
            ) : null}
          </div>

          <div className="min-w-0 space-y-1.5">
            <label className="text-xs font-medium">
              {translate('components.agentSessionContinuation.agent', 'Agent')}
            </label>
            <AgentLaunchPicker
              agents={agents.length ? agents : undefined}
              worktreeId={request?.worktreeId}
              allowPiBolt
              value={
                selectedPiBolt
                  ? { agent: 'chat', engine: PI_BOLT_AGENT_ID, overrides: launchOverrides }
                  : { agent: selectedAgent, overrides: launchOverrides }
              }
              onValueChange={(pick) => {
                if (pick.agent === 'chat' && pick.engine === PI_BOLT_AGENT_ID) {
                  setSelectedPiBolt(true)
                  setLaunchOverrides(pick.overrides)
                } else if (isTuiAgent(pick.agent)) {
                  setSelectedPiBolt(false)
                  setSelectedAgent(pick.agent)
                  setLaunchOverrides(pick.overrides)
                }
              }}
            />
            {detecting ? (
              <p className="text-[11px] text-muted-foreground">
                {translate(
                  'components.agentSessionContinuation.detectingAgents',
                  'Detecting Agents on this workspace host…'
                )}
              </p>
            ) : detectionFailed ? (
              <p className="text-[11px] text-destructive">
                {translate(
                  'components.agentSessionContinuation.detectionFailed',
                  'Could not detect Agents on this workspace host.'
                )}
              </p>
            ) : agents.length === 0 && !selectedPiBolt ? (
              <p className="text-[11px] text-muted-foreground">
                {translate(
                  'components.agentSessionContinuation.noAgents',
                  'No enabled Agents were detected on this workspace host.'
                )}
              </p>
            ) : null}
          </div>

          <div className="min-w-0 space-y-1.5">
            <label className="text-xs font-medium">
              {translate('components.agentSessionContinuation.context', 'Context')}
            </label>
            <Select
              value={contextMode}
              onValueChange={(value) =>
                setContextMode(value as AgentSessionContinuationContextMode)
              }
            >
              <SelectTrigger className="min-w-0 w-full" size="sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="focused">
                  {translate(
                    'components.agentSessionContinuation.modeFocused',
                    'Focused handoff (Recommended)'
                  )}
                </SelectItem>
                <SelectItem value="full" disabled={!hasFullContext}>
                  {translate(
                    'components.agentSessionContinuation.modeFull',
                    'Full session transcript'
                  )}
                </SelectItem>
              </SelectContent>
            </Select>
            <p className="text-[11px] leading-4 text-muted-foreground">
              {contextMode === 'focused'
                ? translate(
                    'components.agentSessionContinuation.modeFocusedDescription',
                    'Uses the latest status and current workspace, reading older transcript details only when needed.'
                  )
                : translate(
                    'components.agentSessionContinuation.modeFullDescription',
                    'Asks the new Agent to read the complete saved session before continuing. This can take longer and use significant context, plan usage, or API credits.'
                  )}
            </p>
          </div>

          {request?.initialCwd ? (
            <div className="text-[11px] text-muted-foreground">
              {translate('components.agentSessionContinuation.startsIn', 'Starts in:')}{' '}
              <span className="break-all font-mono text-foreground/80">{request.initialCwd}</span>
              {piBoltStartDirectoryBlocked ? (
                <span className="text-destructive">{unsupportedChatStartDirectoryMessage()}</span>
              ) : null}
            </div>
          ) : null}
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            disabled={starting}
            onClick={() => onOpenChange(false)}
          >
            {translate('components.native-chat.question.cancel', 'Cancel')}
          </Button>
          <Button
            type="button"
            autoFocus
            disabled={startDisabled}
            onClick={() => void handleStart()}
          >
            {showStarting ? <Loader2 className="size-3.5 animate-spin" /> : null}
            {starting
              ? translate('components.agentSessionContinuation.starting', 'Starting…')
              : translate('components.agentSessionContinuation.startSession', 'Start New Session')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
