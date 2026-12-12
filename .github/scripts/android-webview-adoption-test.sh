#!/usr/bin/env bash
set -euo pipefail

log="$PWD/webview-adoption-gradle.log"
# Gradle runs without errexit so its exit status can be diagnosed below.
set +e
./gradlew :quirky-mobile-web-shell:testDebugUnitTest :quirky-mobile-web-shell:connectedDebugAndroidTest -PreactNativeArchitectures=x86_64 --no-daemon 2>&1 | tee "$log"
status=${PIPESTATUS[0]}
set -e
throttled=0
unit_tests=0
instrumentation=0
if grep -Eqi 'status code 429|HTTP 429|429 Too Many|Too Many Requests' "$log"; then
  throttled=1
fi
if grep -Eq '^> Task :quirky-mobile-web-shell:testDebugUnitTest([[:space:]]|$)' "$log"; then
  unit_tests=1
fi
if grep -Eq '^> Task :quirky-mobile-web-shell:connectedDebugAndroidTest([[:space:]]|$)' "$log"; then
  instrumentation=1
fi
if [ "$status" -eq 0 ]; then
  # A green task that ran no staged-file tests must not read as ownership coverage.
  staged_report=$(find "$PWD/../modules/quirky-mobile-web-shell/android/build" "$PWD" -name 'TEST-expo.modules.quirkymobilewebshell.MobileWebShellStagedFileTest.xml' -print -quit 2>/dev/null | head -n 1 || true)
  staged_tests=$(grep -o 'tests="[0-9]*"' "$staged_report" 2>/dev/null | head -n 1 | cut -d'"' -f2 || true)
  if [ -z "$staged_tests" ] || [ "$staged_tests" -eq 0 ]; then
    message="Gradle passed but no MobileWebShellStagedFileTest coverage was found (unit_tests_started=$unit_tests, instrumentation_started=$instrumentation); staged-file ownership was not validated on this run."
    echo "::error::$message"
    echo "$message" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
    exit 1
  fi
  exit 0
fi
if [ "$throttled" -eq 1 ] && [ "$unit_tests" -eq 0 ] && [ "$instrumentation" -eq 0 ]; then
  message="Blocked before tests: Maven Central returned HTTP 429 while Gradle was resolving plugins/dependencies. No JVM unit test or WebView test ran, so this is dependency throttling rather than a test assertion failure; re-run the job."
  echo "::error::$message"
  echo "$message" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
elif [ "$instrumentation" -eq 0 ]; then
  message="Android tests failed before instrumentation (Gradle exit $status, unit_tests_started=$unit_tests, instrumentation_started=$instrumentation, maven_429_seen=$throttled); see the log above and the uploaded diagnostics."
  echo "::error::$message"
  echo "$message" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
else
  message="Android WebView instrumentation failed (Gradle exit $status, unit_tests_started=$unit_tests, instrumentation_started=$instrumentation, maven_429_seen=$throttled); see the log above and the uploaded diagnostics."
  echo "::error::$message"
  echo "$message" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
fi
exit "$status"
