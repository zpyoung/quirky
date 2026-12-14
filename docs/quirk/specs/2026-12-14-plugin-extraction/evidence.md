# Brainstorm delivery evidence

[Issue #1050](https://github.com/zpyoung/quirky/issues/1050) is a breaking cutover. Finish or export important native work before updating. Native sessions cannot resume and preferences are not imported. Existing files are left in place. See the [removal inventory](inventory.md) and [plugin scenarios SC-1 through SC-18](../../../../plugins/brainstorm/README.md).

## Reproducible inputs

| Input                                                                                | Identity                                                                                                                            |
| ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| Packaged host                                                                        | Quirky 2026.1213.0, private ad-hoc Mac arm64 build at `9fe04f939f75991e149074d6109a2fd0e9c0cf66`                                    |
| [Frozen package and CLI](https://github.com/zpyoung/quirky/actions/runs/49219721591) | `frozen-chat-host` archive SHA-256 `7c237c9a936be381581d8f874cd41f4d1236ee92c0438e37c33b3f2570deb253`                               |
| Executable on both hosts                                                             | SHA-256 `915e2037b99bcf99c7aa360b85f2cb66ff15cc1066506a616cf9c1db813cc3da`                                                          |
| SDK and contracts                                                                    | `@quirky/plugin-sdk@2.0.0-alpha.1`, manifest 1, plugin API 2, commands 1, chat.workflows 1                                          |
| [Official 1.0.0](https://github.com/zpyoung/quirky/actions/runs/49215998158)         | `a540071abe846ddb0c808b5686acc6697c7c0a5dde364180d19926ac2945058a`                                                                  |
| [Official 1.1.0](https://github.com/zpyoung/quirky/actions/runs/49222809752)         | `4ed6ddc2d3b89bccb63c09092e618c3b64f4d1217ce3eef2b9b2f5b0779b6227` from `37402396ef1c638bb8b8697c0598c67e6d872cc9`                  |
| Developer rollback revision                                                          | `f02fa7678ca6e2345f71f9db920aa822a27031805e2051dd946da00e6aa888c6`                                                                  |
| Developer release and pinned install                                                 | `f64ad4bb7e4ce12fffeaaec52749b0289fe2f6c943c105fe19afeed5fef23acc` at fixture Git commit `68744de790eab22f946c118c415fb6040723f8d8` |

The author kit builds a copy outside the repo and compares it with the bundled tree. Local links and arbitrary Git sources cannot claim the official publisher. The developer proof uses `lab.review` on both hosts and a temporary Git mirror. Its commit identifies the packed tree in that run. No external repository or public release is created.

## Verification

- [Removal and packaged execution](https://github.com/zpyoung/quirky/actions/runs/49219721591) used `config/scripts/check-workflow-extraction.mjs` on source and assembled output, compiled mobile web, ran `tests/e2e/plugin-demo.spec.ts`, and exercised ordinary chat, Ask, CLI visuals and phone calls through `tests/e2e/plugin-workflow.spec.ts` with plugins on and off.
- [Independent delivery](https://github.com/zpyoung/quirky/actions/runs/49222809803) verified the original archive, then used the same spec plus `tests/e2e/helpers/workflow-delivery.ts` to pack, link, watch, change the plugin with a pending draft, race answers, check new instructions, order and layout, reject a candidate, roll back, resume and unlink. The second host installed the same release from pinned Git and reopened the session after restart. See `packaged-chat-proof` for screenshots and the JSON report.
- The linked session was `claude_a2a53856_bf02_4c60_aa11_e54b0cd4f921`. It kept its workflow instance across the update. The paired plain-folder consumer used `claude_fffc530a_56b9_4142_b73a_109b590ed900`.
- The [bundled integration](https://github.com/zpyoung/quirky/actions/runs/49222809753) includes `appearance-screenshots-plugins` for the new cards. It covers the approved hand-off and a second workflow ending without implementation.
- [Host tests](https://github.com/zpyoung/quirky/actions/runs/49215998292) include `chat-engine.test.ts`, `plugin-chat-registry.test.ts`, `chat-prompt.test.ts`, `workflow-read-only-policy.test.ts` and cross-version journeys. [Mobile checks](https://github.com/zpyoung/quirky/actions/runs/49215998159) include `workflow-changes.test.ts`.

The provider test uses a scripted Claude Code process and the actual CLI and host. Phone coverage uses paired RPC and mobile tests. The standalone transitions also exercise Codex and opencode. These checks use synthetic data.

## Timing

On the Mac run the edit took 697 ms to activate, including 421 ms from the ready marker. The provider's next tool response arrived 2,526 ms after the marker. That interval includes two clients racing, turn delivery and the provider invoking the CLI. The [#1022](https://github.com/zpyoung/quirky/issues/1022) target of two seconds at p95 measures the first successful worker command. The one-second panel budget applies to interactive panels. This inline workflow sample cannot establish either percentile.
