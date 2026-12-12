#!/usr/bin/env bash
set -euo pipefail

log="$PWD/webview-adoption-gradle.log"
# Gradle runs without errexit so its exit status can be diagnosed below.
set +e
./gradlew :quirky-mobile-web-shell:connectedDebugAndroidTest -PreactNativeArchitectures=x86_64 --no-daemon 2>&1 | tee "$log"
status=${PIPESTATUS[0]}
set -e
if [ "$status" -eq 0 ]; then
  exit 0
fi
throttled=0
instrumentation=0
if grep -Eqi 'status code 429|HTTP 429|429 Too Many|Too Many Requests' "$log"; then
  throttled=1
fi
if grep -Eq '^> Task :quirky-mobile-web-shell:connectedDebugAndroidTest([[:space:]]|$)' "$log"; then
  instrumentation=1
fi
if [ "$throttled" -eq 1 ] && [ "$instrumentation" -eq 0 ]; then
  message="Blocked before instrumentation: Maven Central returned HTTP 429 while Gradle was resolving plugins/dependencies. No WebView test ran, so this is dependency throttling rather than a WebView assertion failure; re-run the job."
  echo "::error::$message"
  echo "$message" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
else
  message="Android WebView instrumentation failed (Gradle exit $status, instrumentation_started=$instrumentation, maven_429_seen=$throttled); see the log above and the uploaded diagnostics."
  echo "::error::$message"
  echo "$message" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
fi
exit "$status"
