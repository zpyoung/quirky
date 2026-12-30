import { useCallback, useState } from 'react'
import { BackHandler } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router'
import { resolvePairConfirmRouteState } from '../src/transport/pair-confirm-state'
import { PairConfirmView } from '../src/onboarding/PairConfirmView'
import { usePreProfilePairing } from '../src/onboarding/use-pre-profile-pairing'

type Status = 'awaiting-confirm' | 'connecting' | 'error'

export default function PairConfirmScreen() {
  const router = useRouter()
  const insets = useSafeAreaInsets()
  const params = useLocalSearchParams<{ code?: string }>()
  const [status, setStatus] = useState<Status>('awaiting-confirm')
  const [errorMessage, setErrorMessage] = useState('')
  const { logs, setRootRef, pair } = usePreProfilePairing('pair-confirm')

  const routeState = resolvePairConfirmRouteState(params.code)
  const offer = routeState.offer
  const resolvedStatus =
    status === 'awaiting-confirm' && routeState.kind === 'error' ? 'error' : status
  const resolvedErrorMessage =
    status === 'awaiting-confirm' && routeState.kind === 'error'
      ? routeState.errorMessage
      : errorMessage

  const cancel = useCallback(() => {
    router.replace('/')
  }, [router])

  useFocusEffect(
    useCallback(() => {
      const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
        cancel()
        return true
      })
      return () => subscription.remove()
    }, [cancel])
  )

  async function confirm() {
    if (!offer) {
      return
    }
    setStatus('connecting')
    await pair(offer, (message) => {
      setStatus('error')
      setErrorMessage(message)
    })
  }

  return (
    <PairConfirmView
      status={resolvedStatus}
      errorMessage={resolvedErrorMessage}
      logs={logs}
      rootRef={setRootRef}
      topInset={insets.top}
      onCancel={cancel}
      onConfirm={() => void confirm()}
    />
  )
}
