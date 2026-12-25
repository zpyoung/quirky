import { expect, it } from 'vitest'
import { logCommand } from '../../../plugins/pi-bolt/src/extension/log-command'

it.each([
  'npm test',
  'cd app && CI=1 pnpm run build:web 2>&1',
  'cd app; npm run lint && npm test;',
  'timeout 60 ./node_modules/.bin/vitest run',
  'cargo build --release',
  './gradlew assemble :app:testDebugUnitTest --info',
  'make -C web -j 8 build CC=clang',
  'mvn -q -DskipTests clean package',
  'npx playwright test',
  'cmake --build out'
])('knows that `%s` prints a log and says whether it succeeded', (command) => {
  expect(logCommand(command)).toEqual({ tellsSuccess: true })
})

it.each([
  'npm run build 2>&1 | tail -n 200',
  'npx tsc --noEmit | head -300',
  'npm test |& tee test.log',
  'npm test || true',
  'make; echo done',
  'npm run build\nnpm test',
  'npm test &',
  'npx tsc --noEmit > /dev/null; echo done'
])('knows that `%s` prints a log but can hide a failure', (command) => {
  expect(logCommand(command)).toEqual({ tellsSuccess: false })
})

it.each([
  'cat build.log',
  'npm test && cat coverage.txt',
  'npm test | grep failed',
  'npm test > out.txt; cat out.txt',
  'npm run build; head -n 200 src/app.ts',
  'make && tail -n 300 src/foo.c',
  'npm test | tail -n 300 src/foo.c',
  'npm test | head -n 300 < src/foo.c',
  'npx eslint --print-config src/a.ts',
  'npx tsc --showConfig',
  'npx tsc --listFiles',
  'pytest --collect-only',
  'npx vitest list',
  'npx eslint --format=json src',
  'npx esbuild src/app.ts',
  'cargo test -- --list',
  'make print-config',
  'make -n build',
  'mvn dependency:tree',
  'npm run lint:print-config',
  'git diff',
  'npm run print-config',
  'npm view react',
  'echo $(npm test)',
  'constructor test',
  'cd app'
])('doesn’t take what `%s` prints for a log', (command) => {
  expect(logCommand(command)).toBeNull()
})
