# Follow-ups

Schedule reviews of completed sessions and inspect proposed Issues in the desktop owner review dialog.

Use Node 24 and a Quirky CLI and host that support API 2. The standalone archive includes the SDK in `sdk/`. If copying this folder from Quirky source, copy `src/packages/plugin-sdk` into `sdk/` first.

```sh
npm install --ignore-scripts
npm test
npm run build
quirky plugin link .
npm run dev
```

Set `QUIRKY_PLUGIN_PROJECT_ID` to your project ID before starting the host. Enable the plugin system in Settings → Plugins. Review the folder and permissions under Settings → Plugins. Future builds in this folder can execute code with your account's access. Run `quirky plugin status lab.follow-ups --json` to check which revision is running.

To allow paid review sessions, configure the host's `QUIRKY_PLUGIN_REVIEW_AGENT` and a positive `QUIRKY_PLUGIN_LAUNCH_LIMIT`. The default budget is zero. Review the exact draft in Settings before creating an Issue.

For distribution use only the ready tree in `.quirky/builds/<sha256>`. Commit the manifest and built assets at the root of a release branch. Never commit credentials, signing keys, local caches or dependencies.
