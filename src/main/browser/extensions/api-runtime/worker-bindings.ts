import {
  installExtensionBindings,
  type ExtensionWorkerBoot
} from '../../../../shared/browser-extension-bindings'

export function browserExtensionWorkerSource(boot: ExtensionWorkerBoot): string {
  return `(${installExtensionBindings.toString()})(${JSON.stringify(boot)});\n`
}
