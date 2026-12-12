#!/usr/bin/env bash
set -euo pipefail

log="$PWD/webview-adoption-gradle.log"
first_attempt_log="$PWD/webview-adoption-gradle-attempt1.log"
retry_delay_seconds=60
status=0
throttled=0
unit_tests=0
instrumentation=0
attempts=0

run_gradle() {
  local attempt_log="$1"
  attempts=$((attempts + 1))
  # Gradle runs without errexit so its exit status can be diagnosed below.
  set +e
  ./gradlew :quirky-mobile-web-shell:testDebugUnitTest :quirky-mobile-web-shell:connectedDebugAndroidTest -PreactNativeArchitectures=x86_64 --no-daemon 2>&1 | tee "$attempt_log"
  status=${PIPESTATUS[0]}
  set -e
}

classify_attempt() {
  local attempt_log="$1"
  throttled=0
  unit_tests=0
  instrumentation=0
  if grep -Eq "Could not GET 'https://repo1?\.maven\.apache\.org/maven2/[^']*'\. Received status code 429 from server:" "$attempt_log"; then
    throttled=1
  fi
  if grep -Eq '^> Task :quirky-mobile-web-shell:testDebugUnitTest([[:space:]]|$)' "$attempt_log"; then
    unit_tests=1
  fi
  if grep -Eq '^> Task :quirky-mobile-web-shell:connectedDebugAndroidTest([[:space:]]|$)' "$attempt_log"; then
    instrumentation=1
  fi
}

run_gradle "$log"
classify_attempt "$log"
# One delayed retry only for a demonstrable Maven Central 429 during dependency
# resolution before any JVM test or instrumentation ran; failed tests never retry.
if [ "$status" -ne 0 ] && [ "$throttled" -eq 1 ] && [ "$unit_tests" -eq 0 ] && [ "$instrumentation" -eq 0 ]; then
  cp "$log" "$first_attempt_log"
  echo "::warning::Maven Central returned HTTP 429 while Gradle was resolving dependencies and no JVM unit test or instrumentation ran; waiting ${retry_delay_seconds}s and retrying Gradle once. No completed test work is rerun."
  sleep "$retry_delay_seconds"
  run_gradle "$log"
  classify_attempt "$log"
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
  message="Blocked before tests after one delayed retry (gradle_attempts=$attempts): Maven Central returned HTTP 429 while Gradle was resolving plugins/dependencies. No JVM unit test or WebView test ran, so this is dependency throttling rather than a test assertion failure; see the uploaded diagnostics from both attempts."
  echo "::error::$message"
  echo "$message" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
elif [ "$instrumentation" -eq 0 ]; then
  message="Android tests failed before instrumentation (Gradle exit $status, gradle_attempts=$attempts, unit_tests_started=$unit_tests, instrumentation_started=$instrumentation, maven_429_seen=$throttled); see the log above and the uploaded diagnostics."
  echo "::error::$message"
  echo "$message" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
else
  message="Android WebView instrumentation failed (Gradle exit $status, gradle_attempts=$attempts, unit_tests_started=$unit_tests, instrumentation_started=$instrumentation, maven_429_seen=$throttled); see the log above and the uploaded diagnostics."
  echo "::error::$message"
  echo "$message" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
fi
exit "$status"
