tests/e2e.js drives the REAL app (Electron windows, the real backend and file host) with a FAKE SA-MP server and FAKE game processes.
It is a Linux/CI test (Xvfb + /tmp paths) kept so the checks can be audited and re-run:
  npm i electron discord-rpc   (in a scratch folder)  then run the backend and tools/dev-host.js, then
  BLAST_TEST=1 xvfb-run -a electron --no-sandbox tests/e2e.js
It does NOT start a real GTA / SA-MP and does NOT talk to Discord.
