import { AppState } from 'react-native'

export function holdTerminalToolbarKey(_nativeEvent: unknown, release: () => void): () => void {
  const listener = AppState.addEventListener('change', (state) => {
    if (state !== 'active') {
      release()
    }
  })
  return () => listener.remove()
}
