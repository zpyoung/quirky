import 'electron'

declare global {
  namespace Electron {
    // Electron's generated BrowserWindow overloads omit this inherited EventEmitter event.
    // oxlint-disable-next-line typescript/consistent-type-definitions -- overload augmentation requires interface merging
    interface BrowserWindow {
      on(event: 'newListener', listener: (eventName: string | symbol) => void): this
    }
  }
}
