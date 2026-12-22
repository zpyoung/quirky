import type { MountAdapter } from '../recording-scenario'
import { mountFixture } from '../recorder-fixture-shape'
import type { operationModuleLoader } from '../operation-module-loader'
import { recordedOutcomeOrFailure } from '../recorded-sender'

const TERMINAL = 'terminal-1'
const DEVICE_TOKEN = 'device-token-1'
const CONNECTION = 'connection-1'
/** Four base64 characters per byte-triple; short enough that one chunk covers a whole upload. */
const IMAGE_BASE64 = 'AAAA'.repeat(8)

/** Clipboard image upload, attachment and native-chat paste. */
export function clipboardImageMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  return {
    'clipboard.image-upload': ({ client }) => {
      const save = modules.load<typeof import('../../../session/mobile-clipboard-image')>(
        'mobile/src/session/mobile-clipboard-image.ts'
      ).saveMobileClipboardImageAsTempFile
      return recordedOutcomeOrFailure('path', 'unsaved', (args, name) =>
        save(client, String(args.data ?? IMAGE_BASE64), {
          connectionId: name === 'local' ? null : CONNECTION
        })
      )
    },
    'clipboard.image-terminal-attachment': ({ client, effect }) => {
      const attach = modules.load<typeof import('../../../session/mobile-image-attachment')>(
        'mobile/src/session/mobile-image-attachment.ts'
      ).attachMobileImageToTerminal
      return recordedOutcomeOrFailure('attached', 'unattached', (args, name) =>
        attach(
          'library',
          mountFixture<Parameters<typeof attach>[1]>({
            client,
            terminal: TERMINAL,
            deviceToken: name === 'anonymous' ? null : DEVICE_TOKEN,
            getConnectionId: () => Promise.resolve(CONNECTION),
            pickImage: () =>
              Promise.resolve(name === 'cancelled' ? null : { base64: IMAGE_BASE64 }),
            onUploadStart: () => effect('upload-start', {}),
            beforeTerminalSend: (terminal: string) => {
              effect('before-terminal-send', { terminal })
              return Promise.resolve(name !== 'blocked')
            }
          })
        )
      )
    },
    'nativeChat.image-upload': ({ client, effect }) => {
      const upload = modules.load<
        typeof import('../../../session/mobile-native-chat-image-attachment')
      >('mobile/src/session/mobile-native-chat-image-attachment.ts').uploadMobileNativeChatImages
      return recordedOutcomeOrFailure('uploaded', 'unuploaded', (args, name) =>
        upload(
          'library',
          mountFixture<Parameters<typeof upload>[1]>({
            client,
            getConnectionId: () => Promise.resolve(CONNECTION),
            pickImages: () =>
              name === 'cancelled'
                ? []
                : name === 'two'
                  ? [{ base64: IMAGE_BASE64 }, { base64: IMAGE_BASE64, uri: 'file:///b.png' }]
                  : [{ base64: IMAGE_BASE64, uri: 'file:///a.png' }],
            onUploadStart: () => effect('upload-start', {}),
            onImageUploaded: (image) => effect('image-uploaded', image)
          })
        )
      )
    },
    'nativeChat.image-paste': ({ client }) => {
      const paste = modules.load<typeof import('../../../session/mobile-native-chat-image-send')>(
        'mobile/src/session/mobile-native-chat-image-send.ts'
      ).pasteMobileNativeChatImagePaths
      return recordedOutcomeOrFailure('pasted', 'unpasted', (args, name) =>
        paste(
          mountFixture<Parameters<typeof paste>[0]>({
            client,
            terminal: TERMINAL,
            deviceToken: name === 'anonymous' ? null : DEVICE_TOKEN,
            imagePaths: name === 'two' ? ['/tmp/a.png', '/tmp/b.png'] : ['/tmp/a.png'],
            followedByText: name !== 'trailing',
            ...(name === 'burst' ? { clearInput: '' } : {})
          })
        )
      )
    }
  }
}
