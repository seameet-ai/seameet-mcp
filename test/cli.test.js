/**
 * cli.test.js — the command line (src/cli.js, bin/seameet-mcp.js with arguments):
 * `send <file>`, `views [file|id]`, `help`, `--version`, and that no arguments still
 * starts the MCP stdio server.
 *
 * Plain node + assert, no framework. Hermetic: a local HTTP server plays the
 * video-messages API and storage, every file and store is a temp file, ffmpeg/ffprobe
 * are off, and no cached cloud key is read. Nothing reaches api.seameet.ai.
 */

import assert from 'node:assert';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { HELP_TEXT, runCli } from '../src/cli.js';
import { readStore } from '../src/videoMessage.js';
import { PACKAGE_VERSION } from '../src/version.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BIN = path.join(__dirname, '..', 'bin', 'seameet-mcp.js');

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    console.log(`  ✓ ${name}`);
    passed++;
  } catch (err) {
    console.error(`  ✗ ${name}`);
    console.error(`    ${err.message}`);
    if (process.env.DEBUG) console.error(err.stack);
    failed++;
  }
}

const KEY = 'smk_' + 'c'.repeat(40);
const MANAGE = 'M'.repeat(43);
const CLAIM = 'C'.repeat(43);
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'seameet-cli-test-'));

/** A fake video-messages API + storage (the subset the CLI drives). */
async function fakeApi(script = {}) {
  const state = { requests: [], nextId: 0 };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks);
      const u = new URL(req.url, 'http://x');
      const entry = { method: req.method, path: u.pathname, headers: req.headers, body: null };
      if (req.headers['content-type'] === 'application/json') entry.body = JSON.parse(raw.toString('utf8') || 'null');
      state.requests.push(entry);
      const send = (status, body) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      const base = `http://127.0.0.1:${server.address().port}`;
      if (req.method === 'PUT') { res.writeHead(200); res.end(); return; }
      if (req.method === 'POST' && u.pathname === '/vm') {
        if (script.create) return send(script.create.status, script.create.body);
        const signedIn = !!req.headers['x-api-key'];
        const id = `0b9f5a64-6c55-4f2e-9a43-0f5f0b2c7e1${state.nextId++}`;
        return send(201, {
          id,
          upload: { method: 'PUT', url: `${base}/r2/${id}/upload.bin`, headers: { 'Content-Type': entry.body.contentType } },
          shareUrl: `https://app.test/v/tok${id.slice(-1)}`,
          ...(signedIn ? {} : { manageToken: MANAGE, claimUrl: `https://app.test/claim#${CLAIM}` }),
          tellTheUser: signedIn ? 'Sent from your SeaMeet account.' : `Here's your video link. Open https://app.test/claim#${CLAIM} to keep it.`,
        });
      }
      const m = /^\/vm\/([0-9a-f-]{36})(\/complete)?$/.exec(u.pathname);
      if (m && req.method === 'POST' && m[2]) {
        return send(200, { id: m[1], status: 'ready', shareUrl: `https://app.test/v/tok${m[1].slice(-1)}`, durationMs: 20000, expiresAt: '2026-12-15T00:00:00.000Z' });
      }
      if (m && req.method === 'GET') {
        return send(200, { id: m[1], status: 'ready', title: 'Demo', shareUrl: `https://app.test/v/tok${m[1].slice(-1)}`, claimed: false, views: { opened: 3, uniqueViewers: 2 } });
      }
      return send(404, { error: 'not_found', message: 'No such video message.' });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { state, api: `http://127.0.0.1:${server.address().port}/vm`, close: () => new Promise((r) => server.close(r)) };
}

function videoFile(name = 'demo.mp4', size = 50_000) {
  const p = path.join(tmpDir, name);
  fs.writeFileSync(p, crypto.randomBytes(size));
  return p;
}
function envFor(api, storeName, extra = {}) {
  return {
    SEAMEET_VIDEO_MESSAGES_API: api,
    SEAMEET_VIDEO_MESSAGES_FILE: path.join(tmpDir, storeName, 'video-messages.json'),
    SEAMEET_CLOUD_CREDENTIALS_FILE: path.join(tmpDir, storeName, 'no-credentials.json'),
    ...extra,
  };
}
function sink() {
  const s = { text: '', write(chunk) { s.text += chunk; return true; } };
  return s;
}
const probe = async (stream) => { stream.resume(); return { format: { duration: 20, hasVideo: true } }; };
async function cli(argv, env) {
  const stdout = sink();
  const stderr = sink();
  const code = await runCli(argv, { env, stdout, stderr, ffmpeg: null, ffprobe: null, parseStream: probe, sleep: async () => {} });
  return { code, stdout: stdout.text, stderr: stderr.text };
}

/** Run the bin; resolves with its output once it exits (or is killed after `killAfterMs`). */
function runBin(args, { env = {}, killAfterMs } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    let timer;
    if (killAfterMs) timer = setTimeout(() => child.kill(), killAfterMs);
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });
}

async function main() {
  console.log('CLI (npx -y @seameet/mcp send|views):');

  // protects=the shape an agent copies from: link alone on line 1, then tellTheUser (with the claim link);
  // progress only on stderr; fails_when=stdout gains progress or the link is not first; no_claim=real API wording.
  await test('send: share link on its own first line, then tellTheUser; progress on stderr only', async () => {
    const f = await fakeApi();
    try {
      const file = videoFile('demo.mp4');
      const r = await cli(['send', file], envFor(f.api, 'send'));
      assert.strictEqual(r.code, 0, r.stderr);
      const lines = r.stdout.trimEnd().split('\n');
      assert.strictEqual(lines[0], 'https://app.test/v/tok0');
      assert.match(lines[1], /claim#C{43}/);
      assert.strictEqual(lines.length, 2);
      assert.match(r.stderr, /Uploading demo\.mp4/);
      const create = f.state.requests.find((q) => q.method === 'POST' && q.path === '/vm');
      assert.strictEqual(create.body.agentName, 'SeaMeet CLI');
      assert.strictEqual(create.body.title, 'demo');
      assert.strictEqual(create.headers['x-api-key'], undefined);
    } finally { await f.close(); }
  });

  // protects=--json is the tool's result object and --title reaches the API; fails_when=JSON is not parseable
  // or progress leaks into it; no_claim=every field the API may add.
  await test('send --json --title: stdout is exactly the result object', async () => {
    const f = await fakeApi();
    try {
      const r = await cli(['send', videoFile('clip.mov'), '--json', '--title', 'Bug repro'], envFor(f.api, 'json'));
      assert.strictEqual(r.code, 0, r.stderr);
      const j = JSON.parse(r.stdout);
      assert.strictEqual(j.success, true);
      assert.strictEqual(j.shareUrl, 'https://app.test/v/tok0');
      assert.strictEqual(j.account, 'none');
      assert.strictEqual(j.title, 'Bug repro');
      assert.match(j.claimUrl, /claim#/);
      assert.strictEqual(typeof j.id, 'string');
    } finally { await f.close(); }
  });

  // protects=SEAMEET_API_KEY sends from the account, as the MCP tool does; fails_when=the CLI ignores the key.
  await test('send with SEAMEET_API_KEY: sent from the account (X-Api-Key), no claim link', async () => {
    const f = await fakeApi();
    try {
      const r = await cli(['send', videoFile('acct.webm')], envFor(f.api, 'acct', { SEAMEET_API_KEY: KEY }));
      assert.strictEqual(r.code, 0, r.stderr);
      assert.deepStrictEqual(r.stdout.trimEnd().split('\n'), ['https://app.test/v/tok0', 'Sent from your SeaMeet account.']);
      assert.strictEqual(f.state.requests[0].headers['x-api-key'], KEY);
    } finally { await f.close(); }
  });

  // protects=failure is one stderr line with message + fix and exit 1; fails_when=errors go to stdout or exit 0.
  await test('send failure: exit 1, one stderr line with the message and the fix, nothing on stdout', async () => {
    const f = await fakeApi({ create: { status: 415, body: { error: 'unsupported_format', message: 'HEVC video cannot be played in every browser.', fix: 'ffmpeg -i in.mp4 -c:v libx264 out.mp4' } } });
    try {
      const r = await cli(['send', videoFile('hevc.mp4')], envFor(f.api, 'fail'));
      assert.strictEqual(r.code, 1);
      assert.strictEqual(r.stdout, '');
      const errLines = r.stderr.trimEnd().split('\n').filter((l) => !l.startsWith('Uploading'));
      assert.strictEqual(errLines.length, 1);
      assert.match(errLines[0], /HEVC video cannot be played/);
      assert.match(errLines[0], /ffmpeg -i in\.mp4 -c:v libx264 out\.mp4/);
    } finally { await f.close(); }
  });

  // protects=the symmetric `views <file>` (owner's email-signature shape); fails_when=send stops recording the
  // source path, views picks an older send of the file, or an unsent file is not named with the send command.
  await test('views <file>: the latest send of that file; views (no arg) the latest; never-sent file says so', async () => {
    const f = await fakeApi();
    try {
      const env = envFor(f.api, 'views');
      const a = videoFile('a.mp4');
      const b = videoFile('b.mp4');
      await cli(['send', a], env); // id ...e10
      await cli(['send', a], env); // id ...e11 (latest send of a.mp4)
      await cli(['send', b], env); // id ...e12 (latest overall)
      assert.strictEqual(readStore(env).find((m) => m.id.endsWith('e10')).sourcePath, path.resolve(a));

      let r = await cli(['views', a], env);
      assert.strictEqual(r.code, 0, r.stderr);
      const lines = r.stdout.trimEnd().split('\n');
      assert.strictEqual(lines[0], 'https://app.test/v/tok1');
      assert.match(lines[1], /opened 3 times by 2 people/);
      assert.match(r.stdout, /claim#C{43}/);
      assert.ok(f.state.requests.at(-1).path.endsWith('e11'));
      assert.strictEqual(f.state.requests.at(-1).headers['x-manage-token'], MANAGE);

      r = await cli(['views'], env);
      assert.strictEqual(r.code, 0);
      assert.ok(f.state.requests.at(-1).path.endsWith('e12'));

      r = await cli(['views', '0b9f5a64-6c55-4f2e-9a43-0f5f0b2c7e10', '--json'], env);
      assert.strictEqual(r.code, 0);
      assert.deepStrictEqual(JSON.parse(r.stdout).views, { opened: 3, uniqueViewers: 2 });

      const before = f.state.requests.length;
      r = await cli(['views', path.join(tmpDir, 'never.mp4')], env);
      assert.strictEqual(r.code, 1);
      assert.strictEqual(r.stdout, '');
      assert.strictEqual(r.stderr.trim(), `seameet: never.mp4 hasn't been sent from this computer; run: npx -y @seameet/mcp send ${path.join(tmpDir, 'never.mp4')}`);
      assert.strictEqual(f.state.requests.length, before, 'no request for an unsent file');
    } finally { await f.close(); }
  });

  // protects=views with nothing sent fails clearly; fails_when=it exits 0 or names the MCP tool.
  await test('views with nothing sent: exit 1, points at send', async () => {
    const r = await cli(['views'], envFor('http://127.0.0.1:9/vm', 'empty'));
    assert.strictEqual(r.code, 1);
    assert.match(r.stderr, /No video message has been sent from this computer yet/);
    assert.match(r.stderr, /npx -y @seameet\/mcp send/);
  });

  // protects=help leads with the two usage lines; usage errors exit 1.
  await test('help: two usage lines first; --version; unknown command and missing file exit 1', async () => {
    const r = await cli(['help'], {});
    assert.strictEqual(r.code, 0);
    assert.deepStrictEqual(r.stdout.split('\n').slice(0, 2), [
      '  npx -y @seameet/mcp send <file>     Share a video as a link anyone can watch',
      '  npx -y @seameet/mcp views <file>    See how many people opened it',
    ]);
    assert.strictEqual((await cli(['--help'], {})).stdout, HELP_TEXT.trimEnd() + '\n');
    assert.strictEqual((await cli(['--version'], {})).stdout, `${PACKAGE_VERSION}\n`);
    assert.strictEqual((await cli(['sned', 'x.mp4'], {})).code, 1);
    const noFile = await cli(['send'], {});
    assert.strictEqual(noFile.code, 1);
    assert.match(noFile.stderr, /Usage: npx -y @seameet\/mcp send <file>/);
  });

  // protects=the bin wires argv to the CLI with real exit codes; fails_when=a failure exits 0.
  await test('bin: --help exits 0 on stdout; send of a missing file exits 1 with one stderr line', async () => {
    const h = await runBin(['--help']);
    assert.strictEqual(h.code, 0);
    assert.match(h.stdout, /^ {2}npx -y @seameet\/mcp send <file>/);
    const m = await runBin(['send', path.join(tmpDir, 'missing.mp4')], { env: envFor('http://127.0.0.1:9/vm', 'bin') });
    assert.strictEqual(m.code, 1);
    assert.strictEqual(m.stdout, '');
    assert.match(m.stderr, /^seameet: No file at .*missing\.mp4\./);
  });

  // protects=MCP clients launch with no arguments: that must stay the stdio server with a clean stdout;
  // fails_when=no-arg takes the CLI path (prints help to stdout) or the server writes to stdout.
  await test('bin with no arguments: the MCP stdio server (stderr banner, nothing on stdout)', async () => {
    const r = await runBin([], { env: envFor('http://127.0.0.1:9/vm', 'server'), killAfterMs: 2500 });
    assert.strictEqual(r.stdout, '');
    assert.match(r.stderr, /\[seameet-mcp\] connected \(stdio\)/);
  });

  fs.rmSync(tmpDir, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
