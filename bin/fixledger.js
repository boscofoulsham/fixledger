#!/usr/bin/env node
// NO_COLOR wins over FORCE_COLOR in fixledger, but Node prints a warning when both are set and one of
// its own modules (node:util) is loaded. Drop FORCE_COLOR before anything is imported, hence the
// dynamic import below.
if (process.env.NO_COLOR && process.env.FORCE_COLOR !== undefined) delete process.env.FORCE_COLOR;
const { main } = await import('../src/cli.js');

// A closed pipe (`fixledger list | head`) is not an error: stop quietly instead of a stack trace.
for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', (e) => {
    if (e && e.code === 'EPIPE') process.exit(process.exitCode ?? 0);
    throw e;
  });
}

process.exitCode = await main(process.argv.slice(2));
