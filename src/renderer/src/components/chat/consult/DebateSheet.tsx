import { useState } from 'react'
import {
  DEBATE_ROUNDS_MAX,
  DEBATE_ROUNDS_MIN,
  resolveDebateDefaultRounds
} from '../../../../../shared/consult/consult-limits'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle
} from '@/components/ui/sheet'
import { Textarea } from '@/components/ui/textarea'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { useConsultRoster, type PeerPickerSource } from '../composer/use-peer-suggestions'
import type { ConsultController } from './use-consult'
import { useChatAppearanceScopeProps } from '../chat-appearance-style'

type DebateSheetProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  source: PeerPickerSource
  consult: ConsultController
}

/** Picks a saved peer, the rounds and a topic, then starts a debate in the chat. */
export function DebateSheet({
  open,
  onOpenChange,
  source,
  consult
}: DebateSheetProps): React.JSX.Element {
  const scope = useChatAppearanceScopeProps('w-96 sm:max-w-md')
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" {...scope}>
        <SheetHeader>
          <SheetTitle>
            {translate('components.chat.composer.debateTitle', 'Start a debate')}
          </SheetTitle>
          <SheetDescription>
            {translate(
              'components.chat.composer.debateDescription',
              'A peer argues the other side of a topic with this chat’s agent.'
            )}
          </SheetDescription>
        </SheetHeader>
        <DebateForm source={source} consult={consult} onDone={() => onOpenChange(false)} />
      </SheetContent>
    </Sheet>
  )
}

function DebateForm({
  source,
  consult,
  onDone
}: {
  source: PeerPickerSource
  consult: ConsultController
  onDone: () => void
}): React.JSX.Element {
  const defaultRounds = resolveDebateDefaultRounds(
    useAppStore((state) => state.settings?.debateDefaultRounds)
  )
  const peers = useConsultRoster(source, true).filter((peer) => peer.saved)
  const [peerName, setPeerName] = useState('')
  const selectScope = useChatAppearanceScopeProps()
  const [rounds, setRounds] = useState(String(defaultRounds))
  const [topic, setTopic] = useState('')
  const [starting, setStarting] = useState(false)

  const roundsValue = Number(rounds)
  const roundsValid =
    Number.isInteger(roundsValue) &&
    roundsValue >= DEBATE_ROUNDS_MIN &&
    roundsValue <= DEBATE_ROUNDS_MAX
  const chosen = peers.find((peer) => peer.name === peerName)
  const ready =
    chosen !== undefined &&
    chosen.unavailableReason === null &&
    roundsValid &&
    topic.trim() !== '' &&
    !starting

  const start = async (): Promise<void> => {
    if (!ready) {
      return
    }
    setStarting(true)
    try {
      const took = await consult.actions.debateStart({
        peer: { kind: 'name', name: chosen.name },
        rounds: roundsValue,
        topic: topic.trim()
      })
      if (took) {
        onDone()
      }
    } finally {
      setStarting(false)
    }
  }

  return (
    <form
      className="flex flex-col gap-4 px-4 pb-4"
      onSubmit={(event) => {
        event.preventDefault()
        void start()
      }}
    >
      <div className="space-y-1.5">
        <Label>{translate('components.chat.composer.debatePeer', 'Peer')}</Label>
        {peers.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            {translate(
              'components.chat.composer.debateNoPeers',
              'No saved peers yet · save one in Settings'
            )}
          </p>
        ) : (
          <Select value={peerName || undefined} onValueChange={setPeerName}>
            <SelectTrigger size="sm" className="w-full">
              <SelectValue
                placeholder={translate('components.chat.composer.debatePickPeer', 'Pick a peer')}
              />
            </SelectTrigger>
            <SelectContent {...selectScope}>
              {peers.map((peer) => (
                <SelectItem
                  key={peer.key}
                  value={peer.name}
                  disabled={peer.unavailableReason !== null}
                >
                  {peer.name}
                  <span className="text-muted-foreground">
                    {' '}
                    {peer.unavailableReason ??
                      [peer.agent, peer.model, peer.effort].filter(Boolean).join(' · ')}
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="debate-rounds">
          {translate('components.chat.composer.debateRounds', 'Rounds')}
        </Label>
        <Input
          id="debate-rounds"
          type="number"
          inputMode="numeric"
          min={DEBATE_ROUNDS_MIN}
          max={DEBATE_ROUNDS_MAX}
          step={1}
          value={rounds}
          aria-invalid={!roundsValid}
          onChange={(event) => setRounds(event.target.value)}
        />
        {roundsValid ? null : (
          <p role="alert" className="text-xs text-destructive">
            {translate(
              'components.chat.composer.debateRoundsRange',
              'Enter a whole number from {{min}} to {{max}}.',
              { min: DEBATE_ROUNDS_MIN, max: DEBATE_ROUNDS_MAX }
            )}
          </p>
        )}
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="debate-topic">
          {translate('components.chat.composer.debateTopic', 'Topic')}
        </Label>
        <Textarea
          id="debate-topic"
          rows={4}
          value={topic}
          autoFocus
          placeholder={translate(
            'components.chat.composer.debateTopicPlaceholder',
            'Is a per-worktree cache the right call?'
          )}
          onChange={(event) => setTopic(event.target.value)}
        />
      </div>

      <div className="flex justify-end">
        <Button type="submit" size="sm" disabled={!ready}>
          {translate('components.chat.composer.debateStart', 'Start debate')}
        </Button>
      </div>
    </form>
  )
}
