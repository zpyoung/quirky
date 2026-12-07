import { useState } from 'react'
import {
  PEER_COLOR_TOKENS,
  PEER_EFFORT_MAX_LENGTH,
  PEER_MODEL_MAX_LENGTH,
  peerColorForKey,
  savedPeerKey,
  type PeerColorToken,
  type SavedPeer
} from '../../../../shared/consult/consult-saved-peer'
import { isPeerEligibleAgent } from '../../../../shared/consult/consult-peer-eligibility'
import { isStructuredAgentId } from '../../../../shared/agent-session-provider-handle-encoding'
import {
  harnessUnavailableWords,
  type HostHarnessCatalog
} from '../chat/composer/use-host-harness-catalog'
import { structuredAgentLabel } from '@/lib/structured-agent-session-launch-label'
import { createBrowserUuid } from '@/lib/browser-uuid'
import { cn } from '@/lib/utils'
import { translate } from '@/i18n/i18n'
import { Button } from '../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../ui/dialog'
import { Input } from '../ui/input'
import { Label } from '../ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select'
import { PEER_SWATCH_CLASS } from '../chat/consult/peer-color-classes'
import { peerNameProblem } from './peer-draft-validation'

const DEFAULT_EFFORT = '__default__'

type PeerDraft = {
  name: string
  agent: string
  model: string
  effort: string
  color: PeerColorToken | null
}

function draftFrom(peer: SavedPeer | null): PeerDraft {
  return {
    name: peer?.name ?? '',
    agent: peer?.agent ?? '',
    model: peer?.model ?? '',
    effort: peer?.effort ?? DEFAULT_EFFORT,
    color: peer?.color ?? null
  }
}

/**
 * Adds or edits a saved peer. Validates before saving and shows the reason inline; the harness
 * list is the eligible harnesses on this host, and the model list is that harness's catalog.
 */
export function PeerEditorDialog({
  open,
  peer,
  peers,
  catalog,
  onOpenChange,
  onSave
}: {
  open: boolean
  /** Null adds a new peer. */
  peer: SavedPeer | null
  peers: readonly SavedPeer[]
  catalog: HostHarnessCatalog
  onOpenChange: (open: boolean) => void
  onSave: (peer: SavedPeer) => void
}): React.JSX.Element {
  const [draft, setDraft] = useState(() => draftFrom(peer))
  const [touched, setTouched] = useState(false)
  const name = draft.name.trim()
  const model = draft.model.trim()
  const nameProblem = peerNameProblem(name, peers, peer?.id ?? null, name !== peer?.name)
  const agentChosen = isStructuredAgentId(draft.agent) && isPeerEligibleAgent(draft.agent)
  const problem = nameProblem
    ? nameProblem
    : !agentChosen
      ? translate('components.settings.peers.harnessRequired', 'Pick a harness.')
      : model === ''
        ? translate('components.settings.peers.modelRequired', 'Pick or enter a model.')
        : null

  const eligible = catalog.harnesses.filter((entry) => isPeerEligibleAgent(entry.agent))
  const harnessChoices =
    peer && !eligible.some((entry) => entry.agent === peer.agent)
      ? [...eligible, { agent: peer.agent, state: 'unavailable' as const, reason: null }]
      : eligible

  const models = agentChosen ? catalog.modelsOf(draft.agent) : null
  const catalogLoading = agentChosen && !catalog.catalogSettled(draft.agent)
  const selectedModel = models?.find((entry) => entry.id === model) ?? null
  const efforts = selectedModel?.efforts ?? []

  const update = (patch: Partial<PeerDraft>): void =>
    setDraft((current) => ({ ...current, ...patch }))

  const pickHarness = (agent: string): void => {
    update({ agent, model: '', effort: DEFAULT_EFFORT })
    catalog.prepare(agent)
  }

  const save = (): void => {
    setTouched(true)
    if (problem !== null || !agentChosen) {
      return
    }
    const id = peer?.id ?? createBrowserUuid()
    onSave({
      id,
      name,
      agent: draft.agent,
      model,
      effort: draft.effort === DEFAULT_EFFORT ? null : draft.effort,
      color: draft.color
    })
  }

  const autoColor = peerColorForKey(savedPeerKey(peer?.id ?? ''))

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {peer
              ? translate('components.settings.peers.editTitle', 'Edit peer')
              : translate('components.settings.peers.addTitle', 'Add peer')}
          </DialogTitle>
          <DialogDescription>
            {translate(
              'components.settings.peers.dialogDescription',
              'A peer reads your chat and replies, but never edits files or runs commands.'
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="peer-name">{translate('components.settings.peers.name', 'Name')}</Label>
            <Input
              id="peer-name"
              value={draft.name}
              maxLength={64}
              autoFocus
              placeholder={translate('components.settings.peers.namePlaceholder', 'reviewer')}
              aria-invalid={touched && nameProblem !== null}
              onChange={(event) => update({ name: event.target.value })}
            />
          </div>

          <div className="space-y-1.5">
            <Label>{translate('components.settings.peers.harness', 'Harness')}</Label>
            <Select value={draft.agent || undefined} onValueChange={pickHarness}>
              <SelectTrigger size="sm" className="w-full">
                <SelectValue
                  placeholder={translate('components.settings.peers.pickHarness', 'Pick a harness')}
                />
              </SelectTrigger>
              <SelectContent>
                {harnessChoices.map((entry) => {
                  const unavailable = entry.state === 'unavailable' && entry.agent !== peer?.agent
                  return (
                    <SelectItem key={entry.agent} value={entry.agent} disabled={unavailable}>
                      {structuredAgentLabel(entry.agent)}
                      {unavailable ? (
                        <span className="text-muted-foreground">
                          {' '}
                          {harnessUnavailableWords(entry.reason, catalog.hostLabel)}
                        </span>
                      ) : null}
                    </SelectItem>
                  )
                })}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="peer-model">
              {translate('components.settings.peers.model', 'Model')}
            </Label>
            {!agentChosen ? (
              <p className="text-xs text-muted-foreground">
                {translate('components.settings.peers.pickHarnessFirst', 'Pick a harness first.')}
              </p>
            ) : catalogLoading ? (
              <p className="text-xs text-muted-foreground">
                {translate('components.settings.peers.loadingModels', 'Loading models...')}
              </p>
            ) : models && models.length > 0 ? (
              <Select
                value={model || undefined}
                onValueChange={(value) => update({ model: value, effort: DEFAULT_EFFORT })}
              >
                <SelectTrigger id="peer-model" size="sm" className="w-full">
                  <SelectValue
                    placeholder={translate('components.settings.peers.pickModel', 'Pick a model')}
                  />
                </SelectTrigger>
                <SelectContent>
                  {model !== '' && !selectedModel ? (
                    <SelectItem value={model}>{model}</SelectItem>
                  ) : null}
                  {models.map((entry) => (
                    <SelectItem key={entry.id} value={entry.id}>
                      {entry.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <Input
                id="peer-model"
                value={draft.model}
                maxLength={PEER_MODEL_MAX_LENGTH}
                placeholder={translate('components.settings.peers.modelIdPlaceholder', 'Model id')}
                onChange={(event) => update({ model: event.target.value })}
              />
            )}
          </div>

          {agentChosen && efforts.length === 0 && model !== '' ? (
            <div className="space-y-1.5">
              <Label htmlFor="peer-effort">
                {translate('components.settings.peers.effort', 'Effort')}
              </Label>
              <Input
                id="peer-effort"
                value={draft.effort === DEFAULT_EFFORT ? '' : draft.effort}
                maxLength={PEER_EFFORT_MAX_LENGTH}
                placeholder={translate('components.settings.peers.effortDefault', 'Default')}
                onChange={(event) =>
                  update({ effort: event.target.value.trim() || DEFAULT_EFFORT })
                }
              />
            </div>
          ) : efforts.length > 0 ? (
            <div className="space-y-1.5">
              <Label>{translate('components.settings.peers.effort', 'Effort')}</Label>
              <Select value={draft.effort} onValueChange={(effort) => update({ effort })}>
                <SelectTrigger size="sm" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={DEFAULT_EFFORT}>
                    {translate('components.settings.peers.effortDefault', 'Default')}
                  </SelectItem>
                  {draft.effort !== DEFAULT_EFFORT &&
                  !efforts.some((entry) => entry.value === draft.effort) ? (
                    <SelectItem value={draft.effort}>{draft.effort}</SelectItem>
                  ) : null}
                  {efforts.map((entry) => (
                    <SelectItem key={entry.value} value={entry.value}>
                      {entry.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}

          <div className="space-y-1.5">
            <Label>{translate('components.settings.peers.color', 'Color')}</Label>
            <div
              role="radiogroup"
              aria-label={translate('components.settings.peers.color', 'Color')}
              className="flex flex-wrap items-center gap-2"
            >
              <Button
                type="button"
                role="radio"
                aria-checked={draft.color === null}
                variant={draft.color === null ? 'secondary' : 'ghost'}
                size="sm"
                onClick={() => update({ color: null })}
              >
                <span
                  aria-hidden
                  className={cn(
                    'size-2.5 rounded-full',
                    peer ? PEER_SWATCH_CLASS[autoColor] : 'bg-muted'
                  )}
                />
                {translate('components.settings.peers.colorAutomatic', 'Automatic')}
              </Button>
              {PEER_COLOR_TOKENS.map((token) => (
                <button
                  key={token}
                  type="button"
                  role="radio"
                  aria-checked={draft.color === token}
                  aria-label={token}
                  onClick={() => update({ color: token })}
                  className={cn(
                    'size-5 rounded-full outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
                    PEER_SWATCH_CLASS[token],
                    draft.color === token &&
                      'ring-2 ring-foreground ring-offset-2 ring-offset-background'
                  )}
                />
              ))}
            </div>
          </div>

          {touched && problem ? (
            <p role="alert" className="text-xs text-destructive">
              {problem}
            </p>
          ) : null}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {translate('components.settings.peers.cancel', 'Cancel')}
          </Button>
          <Button type="button" onClick={save}>
            {translate('components.settings.peers.save', 'Save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
