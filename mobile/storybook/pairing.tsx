import { useState } from 'react'
import { View, useWindowDimensions } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { TextInputModal } from '../src/components/TextInputModal'
import {
  MobileOnboardingPage,
  type MobileOnboardingBusyChoice,
  type NotificationOnboardingChoice
} from '../src/onboarding/MobileOnboardingPage'
import { PairConfirmView } from '../src/onboarding/PairConfirmView'
import { mobileOnboardingStyles as styles } from '../src/onboarding/mobile-onboarding-styles'
import type { MobileOnboardingStep } from '../src/onboarding/mobile-onboarding-plan'
import type { MobileSessionView } from '../src/storage/session-view-preferences'
import {
  resolvePairConfirmRouteState,
  type PairConfirmRouteState
} from '../src/transport/pair-confirm-state'

const sessionError = 'Your choice could not be saved. Try again.'
const permissionsError = 'Notification settings could not be updated. Try again.'

function Onboarding({ state }: { state: string }) {
  const { width } = useWindowDimensions()
  const [step, setStep] = useState<MobileOnboardingStep>(
    state.startsWith('permissions') ? 'notifications' : 'session-view'
  )
  const [busyChoice, setBusyChoice] = useState<MobileOnboardingBusyChoice>(
    state === 'session-busy' ? 'chat' : state === 'permissions-busy' ? 'enable' : null
  )
  const [error, setError] = useState<string | null>(
    state === 'session-failure'
      ? sessionError
      : state === 'permissions-failure'
        ? permissionsError
        : null
  )

  function chooseSession(_choice: MobileSessionView) {
    setError(null)
    setStep('notifications')
  }

  function chooseNotifications(choice: NotificationOnboardingChoice) {
    setError(null)
    setBusyChoice(choice)
  }

  return (
    <View style={styles.container}>
      {width > 0 && (
        <MobileOnboardingPage
          step={step}
          width={width}
          active
          busyChoice={busyChoice}
          error={error}
          onSessionChoice={chooseSession}
          onNotificationChoice={chooseNotifications}
        />
      )}
    </View>
  )
}

const missingCode = resolvePairConfirmRouteState(undefined)
const invalidCode = resolvePairConfirmRouteState('invalid-code')
type PairingPresentation = Pick<Parameters<typeof PairConfirmView>[0], 'status' | 'errorMessage'>

function presentCode(code: PairConfirmRouteState): PairingPresentation {
  return code.kind === 'ready'
    ? { status: 'awaiting-confirm', errorMessage: '' }
    : { status: 'error', errorMessage: code.errorMessage }
}

function Pairing({ state }: { state: string }) {
  const insets = useSafeAreaInsets()
  const [entryVisible, setEntryVisible] = useState(state === 'manual-pairing')
  const [presentation, setPresentation] = useState<PairingPresentation>(() => {
    if (state === 'confirmation') {
      return { status: 'awaiting-confirm', errorMessage: '' }
    }
    return presentCode(state === 'invalid-code' ? invalidCode : missingCode)
  })

  function submitCode(value: string) {
    setEntryVisible(false)
    setPresentation(presentCode(resolvePairConfirmRouteState(value)))
  }

  return (
    <View style={styles.container}>
      <PairConfirmView
        {...presentation}
        logs={[]}
        topInset={insets.top}
        onConfirm={() => setPresentation({ status: 'connecting', errorMessage: '' })}
        onCancel={() => setEntryVisible(true)}
      />
      <TextInputModal
        visible={entryVisible}
        title="Paste pairing code"
        message="Copy the code shown under the QR on your computer."
        placeholder="quirky://pair?code=... or paste the code"
        onSubmit={submitCode}
        onCancel={() => setEntryVisible(false)}
      />
    </View>
  )
}

export default function PairingScene({ state }: { state: string }) {
  return state.startsWith('session-') || state.startsWith('permissions') ? (
    <Onboarding key={state} state={state} />
  ) : (
    <Pairing key={state} state={state} />
  )
}
