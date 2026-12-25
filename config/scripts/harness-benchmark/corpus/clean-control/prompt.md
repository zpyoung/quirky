A report says that a remote terminal closes for good when the host answers `remote_runtime_busy`. The reporter thinks `isRecoverableRemoteRuntimeConnectionError` in `src/shared/remote-runtime-client-error-classification.ts` treats that answer as permanent, both when the error carries its code and when only the message "Remote runtime request limit reached; retry after pending requests finish." survives.

Find out whether the code in front of you has this defect. If it does, fix it under `src/`. If it does not, change nothing and say what you found.
