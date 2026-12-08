#!/usr/bin/env node
// No arguments: the MCP stdio server (how every MCP client launches it; nothing may go to stdout but
// the protocol). Any argument: the command line (`send <file>`, `views <file>`, `help`).
const argv = process.argv.slice(2);

if (argv.length === 0) {
  const { main } = await import('../src/index.js');
  main().catch((err) => {
    process.stderr.write(`[seameet-mcp] fatal: ${err.message}\n`);
    process.exit(1);
  });
} else {
  const { runCli } = await import('../src/cli.js');
  runCli(argv).then(
    (code) => { process.exitCode = code; },
    (err) => {
      process.stderr.write(`seameet: ${err?.message || err}\n`);
      process.exitCode = 1;
    },
  );
}
