import AsyncStorage from '@react-native-async-storage/async-storage'
import { useEffect, useRef, useState } from 'react'
import {
  normalizeUsagePercentageDisplay,
  type UsagePercentageDisplay
} from '../../../src/shared/usage-percentage-display'
import { MobileHomeUsageView, type MobileHomeUsageData } from './MobileHomeUsageView'

const DISPLAY_KEY = 'quirky.mobile.usage-percentage-display'

export function MobileHomeUsage(props: MobileHomeUsageData) {
  const [display, setDisplay] = useState<UsagePercentageDisplay>('used')
  const touched = useRef(false)
  useEffect(() => {
    let active = true
    void AsyncStorage.getItem(DISPLAY_KEY)
      .then((value) => {
        if (active && !touched.current) {
          setDisplay(normalizeUsagePercentageDisplay(value))
        }
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [])

  function selectDisplay(value: UsagePercentageDisplay) {
    touched.current = true
    setDisplay(value)
    void AsyncStorage.setItem(DISPLAY_KEY, value).catch(() => {})
  }

  return <MobileHomeUsageView {...props} display={display} onSelectDisplay={selectDisplay} />
}
