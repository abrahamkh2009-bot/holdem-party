#!/bin/sh
# Start wrangler pages dev, wait for it, run the given command, then stop the server.
set -e
cd /workspace/work/holdem-party
export PATH=/workspace/.local/node/bin:$PATH
export LD_LIBRARY_PATH=/workspace/tools/chromedeps/root/usr/lib/x86_64-linux-gnu:$LD_LIBRARY_PATH
PORT="${PORT:-8791}"
LOG=/workspace/work/holdem-party/.dev.log
node node_modules/wrangler/bin/wrangler.js pages dev public --port "$PORT" --ip 127.0.0.1 >"$LOG" 2>&1 &
WR_PID=$!
trap 'kill $WR_PID 2>/dev/null || true' EXIT INT TERM
i=0
while [ $i -lt 90 ]; do
  if curl -sf "http://127.0.0.1:$PORT/" -o /dev/null 2>/dev/null; then break; fi
  if ! kill -0 $WR_PID 2>/dev/null; then echo "wrangler exited"; tail -40 "$LOG"; exit 1; fi
  i=$((i+1)); sleep 1
done
if [ $i -ge 90 ]; then echo "server did not start"; tail -40 "$LOG"; exit 1; fi
echo "server up after ${i}s"
BASE="http://127.0.0.1:$PORT" sh -c "$1"
