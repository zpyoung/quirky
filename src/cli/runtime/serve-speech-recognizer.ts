import { dirname, join } from 'node:path'
import { hasSpeechEnginePackage } from '../../shared/speech/native-recognizer/speech-recognizer-package'

/**
 * The installed app's node_modules holding transcribe-cpp, for quirkyd's on-device dictation.
 * electron-builder puts it in `resources/node_modules`, beside the app root; a dev checkout keeps
 * it in node_modules.
 */
export function findAppSpeechRecognizerDir(
  appRoot: string,
  platform: string = process.platform,
  arch: string = process.arch
): string | undefined {
  return [join(dirname(appRoot), 'node_modules'), join(appRoot, 'node_modules')].find((dir) =>
    hasSpeechEnginePackage(dir, platform, arch)
  )
}
