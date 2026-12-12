import { createElement, Fragment } from 'react'
import { withWorkspaceRoute } from '../../../../src/navigation/workspace-route'
import { MobileSessionRouteScreen } from '../../../../src/session/MobileSessionRouteScreen'
import { MobileDictationHostProvider } from '../../../../src/dictation/mobile-dictation-host'
import { MobileDictationPresentationBridge } from '../../../../src/dictation/mobile-dictation-presentation'
import { MobileDraftClipboardImagesProvider } from '../../../../src/session/MobileDraftClipboardImagesProvider'

/**
 * The page's route for the session screen: the screen itself. The native route file mounts the shell, whose
 * native view module throws at import in a browser, and the manifest imports every route.
 *
 * Dictation capture stays mounted here, under the session route's audio grants, and the bridge
 * publishes its presentation to the root layout, which floats the pill above every route. The
 * file-save provider that used to sit here is gone: the preview reaches its mutations directly.
 */
export default withWorkspaceRoute(function MobileSessionScreen() {
  return createElement(
    MobileDictationHostProvider,
    null,
    createElement(
      MobileDraftClipboardImagesProvider,
      null,
      createElement(
        Fragment,
        null,
        createElement(MobileSessionRouteScreen, null),
        createElement(MobileDictationPresentationBridge, null)
      )
    )
  )
})
