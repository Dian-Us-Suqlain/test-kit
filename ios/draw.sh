#!/bin/sh
# From test-kit/ios. The settings are in scripts/draw.settings.
# Draws the app's pages in every look (plain, dark, largest text, right to left) and compares them with the
# pictures in DrawnTests/Pictures. One launch, no tapping. Changed pages are left in build/drawn to look at.
#   scripts/draw.sh           compare          scripts/draw.sh record    keep how they look now
#   TESTS="PageTests/testPlan" scripts/draw.sh  only some
cd "$(dirname "$0")/.." || exit 1
. scripts/draw.settings # PROJECT, SCHEME, TARGET and PHONE
id() { xcrun simctl list devices available | grep "$1 (" | grep -oE '[0-9A-F]{8}-[0-9A-F-]{27}' | head -1; }
A=$(id "$PHONE") # the kept pictures belong to this one
[ -n "$A" ] || { echo "The $PHONE simulator isn't here, and the pictures were made with it."; exit 77; }
[ ! -f project.yml ] || command -v xcodegen > /dev/null || { echo "xcodegen isn't installed"; exit 77; }
WAS=$(xcrun simctl list devices booted); rm -rf build/drawn; mkdir -p build/drawn
trap 'exit 130' INT TERM HUP
trap '[ -z "$P" ] || { kill "$P"; wait "$P"; } 2> /dev/null; echo "$WAS" | grep -q "$A" || xcrun simctl shutdown "$A" 2> /dev/null' EXIT
P=""; O=""; for t in $TESTS; do O="$O -only-testing:$TARGET/$t"; done
[ "$1" = record ] && export TEST_RUNNER_RECORD=1
export TEST_RUNNER_DRAWN="$PWD/build/drawn"
[ ! -f project.yml ] || xcodegen -q || exit 1
xcrun simctl boot "$A" 2> /dev/null & # starts while the app builds
xcodebuild -project "$PROJECT" -scheme "$SCHEME" -destination "id=$A" -derivedDataPath build/sim build-for-testing > build/sim.log 2>&1 || { grep -E "error:" build/sim.log | sort -u | head; exit 1; }
xcrun simctl bootstatus "$A" > /dev/null 2>&1
draw() {
  xcodebuild -project "$PROJECT" -scheme "$SCHEME" -destination "id=$A" -derivedDataPath build/sim -parallel-testing-enabled NO $O test-without-building > build/drawn.log 2>&1 & P=$!
  n=0; while kill -0 $P 2> /dev/null; do
    sleep 2; n=$((n + 2))
    # On a Mac short of memory the simulator sometimes never answers, and Xcode would wait six minutes to say so
    if [ $n -ge 120 ] && ! grep -q "Test Suite" build/drawn.log; then kill $P; wait $P 2> /dev/null; P=""; return 75; fi
  done
  wait $P; S=$?; P=""; return $S
}
draw; R=$?
if [ $R -eq 75 ]; then
  echo "The simulator didn't answer in two minutes. Starting it again, once."
  xcrun simctl shutdown "$A"; xcrun simctl boot "$A"; xcrun simctl bootstatus "$A" > /dev/null 2>&1; draw; R=$?
  [ $R -ne 75 ] || { echo "It still doesn't answer: close some apps and try again. Nothing was compared."; exit 1; }
fi
grep -hE "error:|encountered an error|Executed [0-9]+ test" build/drawn.log | sed -E 's/.*error: -\[[A-Za-z]+\.//' | sed -E 's/^[[:space:]]+//; s/ \(0 unexpected.*//' | sort -u
# Xcode also calls it a success when it finds no test with that name
N=$(grep -oE "Executed [0-9]+ test" build/drawn.log | grep -oE "[0-9]+" | sort -n | tail -1); W=$(echo $TESTS | wc -w)
if [ $R -eq 0 ] && { [ "${N:-0}" -eq 0 ] || [ "$N" -lt "$W" ]; }; then echo "Only ${N:-0} tests ran: is each name in TESTS right?"; exit 1; fi
if [ $R -eq 0 ]; then [ "$1" = record ] && echo "KEPT: look at them before you commit" || echo "ALL PAGES LOOK THE SAME"; else echo "PAGES DIFFER: see build/drawn"; fi
exit $R
