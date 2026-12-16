#!/usr/bin/env bash
# The staging regression suite (tests/e2e/PLAN.md), run as `npm run test:e2e`.
#
# 1. Deploys the working tree's backend to staging, so the suite always tests this code. Meanwhile the
#    site is built in the background (scripts/e2e-site.ts: skipped when its inputs are unchanged).
# 2. Runs the suite against it. The setup and teardown projects run around it, also with a filter:
#    `npx playwright test --project=staging -g "R + E" --list` lists global.setup.ts and
#    global.teardown.ts too. A background flusher sends the staging history and event-log buffers on
#    every 60 s (scripts/e2e-flush.ts).
# 3. Always, pass or fail: stops the flusher and the build, writes the timing summary
#    (scripts/e2e-timings.mjs) and keeps a timestamped copy of it and its data in .e2e-timings/.
#    Every step, Playwright's phases (scripts/e2e-stamps.ts), the web server's steps and the flusher
#    append wall-clock stamps to .e2e-timings/stamps.tsv, which the summary prints as a timeline.
# 4. On a full pass of a clean tree, records the commit's tree hash in .git/e2e-passed. The pre-push
#    hook and `deploy.py` (production) both require that record. Exits with Playwright's code.
# Extra arguments go to Playwright (e.g. -g "R + E"); a filtered run is never recorded.
set -euo pipefail
script_t0="$(date +%s.%N)"
cd "$(dirname "$0")/.."

clean=1
[ -z "$(git status --porcelain --untracked-files=normal -- . ':!.claude')" ] || clean=0

# One run id, run date and start time for Playwright, its workers and the flusher (tests/e2e/lib/env.ts).
export E2E_RUN_ID="${E2E_RUN_ID:-$(node -e 'process.stdout.write(Date.now().toString(36).slice(-6).toUpperCase())')}"
export E2E_RUN_DATE="${E2E_RUN_DATE:-$(TZ=Asia/Jerusalem date +%F)}"
E2E_RUN_STARTED="$(date -u +%FT%TZ)"
export E2E_RUN_STARTED
export E2E_TIMINGS=1
mkdir -p .e2e-timings
rm -f .e2e-timings/last.json .e2e-timings/records.jsonl .e2e-timings/ring.jsonl .e2e-timings/flush.jsonl \
  .e2e-timings/counts.json .e2e-timings/flush.pause .e2e-timings/build.log .e2e-timings/stamps.tsv

# Measurement only: "<epoch seconds>\t<label>" lines, also written by the processes started below.
export E2E_STAMPS="$PWD/.e2e-timings/stamps.tsv"
stamp() { printf '%s\t%s\n' "$(date +%s.%N)" "$*" >> "$E2E_STAMPS"; }
printf '%s\t%s\n' "$script_t0" 'e2e.sh: starts' >> "$E2E_STAMPS"
stamp 'e2e.sh: tree checked, run id set'

build_pid=''
flusher_pid=''
deploy_s=''
build_s=''
code=''
t0=$SECONDS

# On every exit (pass, failure, a failed deploy or Ctrl-C): stop the helpers, write the summary, keep
# the run's timing files under one timestamped name, and exit with the kept code.
finish() {
  local rc=$?
  [ -n "$code" ] || code=$rc
  stamp "trap: entered (exit $rc, kept $code)"
  if [ -n "$flusher_pid" ]; then kill "$flusher_pid" 2>/dev/null || true; fi
  if [ -n "$build_pid" ]; then kill "$build_pid" 2>/dev/null || true; fi
  stamp 'trap: flusher and build signalled'
  wait 2>/dev/null || true
  stamp 'trap: children waited for'
  echo "[timing] whole run $((SECONDS - t0)) s"
  if [ -f .e2e-timings/last.json ]; then
    local name f ts
    name=".e2e-timings/$(date +%Y%m%d-%H%M%S)-$(git rev-parse --short HEAD)-$E2E_RUN_ID"
    cp .e2e-timings/last.json "$name.json"
    for f in records.jsonl ring.jsonl flush.jsonl counts.json build.log; do
      if [ -f ".e2e-timings/$f" ]; then cp ".e2e-timings/$f" "$name.$f"; fi
    done
    stamp 'trap: files copied; summary starts'
    # The summary's own time cannot be in it: it is printed after it, and the stamps file is copied last.
    ts=$SECONDS
    node scripts/e2e-timings.mjs .e2e-timings/last.json --dir=.e2e-timings --deploy="$deploy_s" --build="$build_s" --whole="$((SECONDS - t0))" > "$name.txt" 2>&1 || true
    cat "$name.txt"
    echo "[timing] the summary took $((SECONDS - ts)) s"
    stamp 'trap: summary done'
    cp "$E2E_STAMPS" "$name.stamps.tsv"
    echo "Timings: $name.txt"
  fi
  exit "$code"
}
trap finish EXIT

# The site build runs while the backend deploys.
tb=$SECONDS
stamp 'e2e.sh: background site build starts'
E2E_SITE_CALLER=background node --import tsx scripts/e2e-site.ts build > .e2e-timings/build.log 2>&1 &
build_pid=$!

td=$SECONDS
stamp 'e2e.sh: staging deploy starts'
python3 apps-script/deploy.py --env staging --allow-dirty "e2e run"
deploy_s=$((SECONDS - td))
stamp 'e2e.sh: staging deploy done'
echo "[timing] staging deploy ${deploy_s} s"

set +e
wait "$build_pid"
build_code=$?
set -e
build_pid=''
stamp "e2e.sh: background site build waited for (exit $build_code)"
build_s=$((SECONDS - tb))
if [ "$build_code" -ne 0 ]; then
  cat .e2e-timings/build.log
  echo "The site build failed (exit $build_code): see .e2e-timings/build.log"
  code=$build_code
  exit "$code"
fi
echo "[timing] site build, in the background since the deploy started: ${build_s} s ($(tail -n 1 .e2e-timings/build.log))"

node --import tsx scripts/e2e-flush.ts 60 &
flusher_pid=$!
stamp 'e2e.sh: flusher started'

set +e
stamp 'e2e.sh: playwright starts'
npx playwright test --project=staging "$@"
code=$?
stamp "e2e.sh: playwright exited ($code)"
set -e

if [ "$code" -ne 0 ]; then
  echo "Staging suite failed (exit $code): not recorded."
elif [ "$clean" = 1 ] && [ "$#" -eq 0 ]; then
  git rev-parse 'HEAD^{tree}' >> "$(git rev-parse --git-dir)/e2e-passed"
  echo "Staging suite passed on $(git rev-parse --short HEAD): recorded, so it can be pushed and deployed to production."
else
  echo "Staging suite passed, but not recorded: uncommitted changes or a filtered run. Commit and run it in full before pushing."
fi
