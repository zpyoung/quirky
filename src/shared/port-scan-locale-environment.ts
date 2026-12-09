/** Dock-launched macOS apps have no LANG, so lsof prints non-ASCII paths as \xNN; en_US.UTF-8 yields the paths workspaces are matched against. */
export function portScanLocaleEnvironment(): NodeJS.ProcessEnv {
  return { ...process.env, LC_ALL: 'en_US.UTF-8' }
}
