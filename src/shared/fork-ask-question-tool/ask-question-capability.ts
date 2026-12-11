// Why: client → host capability, sent in clientCapabilities (not RUNTIME_CAPABILITIES) — it
// tells the host this connection owns a surface capable of docking an ask card.
export const ASK_SURFACE_CLIENT_CAPABILITY = 'ask.surface.v1' as const
// client → host: this connection also shows pane-less `cli` asks inside the worktree they carry,
// so the host may register a native chat's ask with no desktop window open.
export const ASK_WORKTREE_SURFACE_CLIENT_CAPABILITY = 'ask.worktree-surface.v1' as const
/** Client → host: this connection can dock a CLI ask in its native chat. */
export const ASK_NATIVE_CHAT_SURFACE_CLIENT_CAPABILITY = 'ask.native-chat-surface.v1' as const
export const ASK_REGISTRY_RUNTIME_CAPABILITY = 'ask.registry.v1' as const
