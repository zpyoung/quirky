import type { EmulatorSelectionRequired } from '../../../../shared/emulator-opening-preferences'
import { translate } from '@/i18n/i18n'
export function emulatorOpeningMessage(reason: EmulatorSelectionRequired): string {
  switch (reason) {
    case 'missing':
      return translate(
        'auto.components.emulator.pane.emulator.opening.message.253ad8a792',
        'The saved device is no longer on this computer. Choose another device.'
      )
    case 'unavailable':
      return translate(
        'auto.components.emulator.pane.emulator.opening.message.622b8def5c',
        'The saved device runtime is unavailable. Choose another device or install its runtime.'
      )
    case 'ask':
      return translate(
        'auto.components.emulator.pane.emulator.opening.message.65ec215956',
        'Choose a device to open.'
      )
    case 'first-use':
      return translate(
        'auto.components.emulator.pane.emulator.opening.message.4d36a83274',
        'Choose your first device. Quirky will remember successful selections on this computer.'
      )
  }
}
