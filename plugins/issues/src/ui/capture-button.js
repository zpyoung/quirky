import { captureDestination, offerCapture } from '@quirky/plugin-sdk/panel'
import { button, t } from './controls.js'

let destination = null

/** Asked on every load, so the buttons follow the plugin that takes them being turned on or off. */
export async function findCaptureDestination() {
  destination = await captureDestination()
}

/** Offers one record for saving elsewhere, or null when nothing can take it. */
export function captureButton({ project, message }, { type, id, title }) {
  return (
    destination &&
    button(destination.title, async () => {
      const opened = await offerCapture({
        projectKey: project.key,
        title,
        record: { type, id }
      })
      if (!opened) {
        message(t("Couldn't open this to save it. Refresh and try again."), true)
      }
    })
  )
}
