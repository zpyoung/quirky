// Capability ordering has its own suite; the others go straight to connected.
export const negotiateMobileRuntimeCapabilities = (args: { onReady: () => void }) => args.onReady()
