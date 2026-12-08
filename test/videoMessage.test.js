/**
 * videoMessage.test.js — seameet_send_video_file and seameet_video_message_views
 * (src/videoMessage.js) against a local fake of the video-messages REST API
 * (seameet-app-desktop supabase/functions/video-messages/router.ts).
 *
 * Plain node + assert, no framework. Hermetic: a local HTTP server plays the
 * API and the storage PUTs, every file is a temp file, and ffmpeg/ffprobe are
 * either off or a fake script.
 */

import assert from 'node:assert';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import {
  DEFAULT_VIDEO_MESSAGES_API, NO_ACCOUNT_MAX_SECONDS, SEND_VIDEO_TOOL, VIDEO_VIEWS_TOOL,
  readStore, sendVideoFile, videoMessageViews, videoMessagesApi, videoMessagesStorePath,
} from '../src/videoMessage.js';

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

const KEY = 'smk_' + 'b'.repeat(40);
const MANAGE = 'M'.repeat(43);
const CLAIM = 'C'.repeat(43);
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'seameet-vm-test-'));

/** A fake REST API + storage. `script` overrides a route's answer. */
async function fakeApi(script = {}) {
  const state = { requests: [], puts: {}, nextId: 0 };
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
        res.end(body === null ? '' : JSON.stringify(body));
      };
      const base = `http://127.0.0.1:${server.address().port}`;
      if (req.method === 'PUT') {
        state.puts[u.pathname] = { bytes: raw, headers: req.headers };
        res.writeHead(script.putStatus ?? 200);
        res.end();
        return;
      }
      if (req.method === 'POST' && u.pathname === '/vm') {
        const signedIn = !!req.headers['x-api-key'];
        if (script.create) {
          const r = script.create(entry);
          if (r) return send(r.status, r.body);
        }
        const id = `0b9f5a64-6c55-4f2e-9a43-0f5f0b2c7e1${state.nextId++}`;
        return send(201, {
          id,
          status: 'awaiting_upload',
          // As the API answers: Content-Length signed in (lower-case here, to check the client sends one header).
          upload: { method: 'PUT', url: `${base}/r2/${id}/upload.bin?sig=1`, headers: { 'Content-Type': entry.body.contentType, 'content-length': String(entry.body.sizeBytes) }, expiresAt: 'x' },
          ...(entry.body.frame ? { frameUpload: { method: 'PUT', url: `${base}/r2/${id}/frame-upload.jpg?sig=1`, headers: { 'Content-Type': 'image/jpeg', 'Content-Length': String(entry.body.frameSizeBytes) } } } : {}),
          complete: { method: 'POST', url: `https://elsewhere.example/${id}/complete` },
          shareUrl: `https://app.test/v/tok${id.slice(-1)}`,
          ...(signedIn ? {} : { manageToken: MANAGE, claimUrl: `https://app.test/claim#${CLAIM}` }),
          expiresAt: signedIn ? null : '2026-12-15T00:00:00.000Z',
          limits: { maxSeconds: 300, maxBytes: 524288000 },
          tellTheUser: signedIn ? 'Signed-in tell.' : `Here's your video link. Open https://app.test/claim#${CLAIM} to keep it.`,
        });
      }
      const m = /^\/vm\/([0-9a-f-]{36})(\/complete)?$/.exec(u.pathname);
      if (m && req.method === 'POST' && m[2]) {
        if (script.complete) {
          const r = script.complete(entry);
          if (r) return send(r.status, r.body);
        }
        return send(200, { id: m[1], status: 'ready', shareUrl: `https://app.test/v/tok${m[1].slice(-1)}`, durationMs: 20000, expiresAt: '2026-12-15T00:00:00.000Z' });
      }
      if (m && req.method === 'GET' && !m[2]) {
        return send(200, { id: m[1], status: 'ready', title: 'Demo', shareUrl: 'https://app.test/v/tok', durationMs: 20000, expiresAt: null, claimed: false, agentName: 'AI agent', views: { opened: 2, uniqueViewers: 1 } });
      }
      return send(404, { error: 'not_found', message: 'No such video message.' });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const api = `http://127.0.0.1:${server.address().port}/vm`;
  return { server, state, api, close: () => new Promise((r) => server.close(r)) };
}

function videoFile(name = 'demo.mp4', size = 200_000) {
  const p = path.join(tmpDir, name);
  fs.writeFileSync(p, crypto.randomBytes(size));
  return p;
}
const probe = (duration) => async (stream) => {
  stream.resume();
  return { format: { duration, hasVideo: true } };
};
function envFor(api, storeName) {
  return { SEAMEET_VIDEO_MESSAGES_API: api, SEAMEET_VIDEO_MESSAGES_FILE: path.join(tmpDir, storeName, 'video-messages.json') };
}
const base = { ffmpeg: null, ffprobe: null, sleep: async () => {} };

async function main() {
  console.log('Video messages (seameet_send_video_file / seameet_video_message_views):');

  // protects=the API base is configurable and defaults to PROD; fails_when=the env override is ignored
  // or the default changes; no_claim=that api.seameet.ai routes to the function (a deploy concern).
  await test('API base: SEAMEET_VIDEO_MESSAGES_API overrides the PROD default', () => {
    assert.strictEqual(videoMessagesApi({}), DEFAULT_VIDEO_MESSAGES_API);
    assert.strictEqual(DEFAULT_VIDEO_MESSAGES_API, 'https://api.seameet.ai/functions/v1/video-messages');
    assert.strictEqual(videoMessagesApi({ SEAMEET_VIDEO_MESSAGES_API: 'https://dev.test/vm/' }), 'https://dev.test/vm');
    assert.deepStrictEqual(SEND_VIDEO_TOOL.inputSchema.required, ['path']);
    assert.strictEqual(VIDEO_VIEWS_TOOL.inputSchema.required, undefined);
  });

  // protects=A7's token store location; fails_when=the path moves off ~/.config/seameet-mcp (POSIX) or
  // %APPDATA%\seameet-mcp (Windows); no_claim=anything about other platforms' permission models.
  await test('store path: ~/.config/seameet-mcp on POSIX, %APPDATA%\\seameet-mcp on Windows', () => {
    assert.strictEqual(videoMessagesStorePath({}, 'linux', '/home/u'), path.join('/home/u', '.config', 'seameet-mcp', 'video-messages.json'));
    assert.strictEqual(videoMessagesStorePath({}, 'darwin', '/Users/u'), path.join('/Users/u', '.config', 'seameet-mcp', 'video-messages.json'));
    assert.strictEqual(videoMessagesStorePath({ APPDATA: 'C:\\Users\\u\\AppData\\Roaming' }, 'win32', 'C:\\Users\\u'), path.join('C:\\Users\\u\\AppData\\Roaming', 'seameet-mcp', 'video-messages.json'));
  });

  // protects=AC 16 no-account path: create without a credential, the bytes streamed with an exact
  // Content-Length and the signed Content-Type, complete with X-Manage-Token, shareUrl + tellTheUser +
  // claimUrl returned, and the manage token kept 0600; fails_when=a credential is sent on a no-account
  // create, the PUT is chunked or altered, complete goes to a URL from the answer instead of the API, or
  // the token is not stored; no_claim=that the real API accepts this file (the live DEV run covers that).
  await test('no account: create → streamed PUT → complete, token stored 0600', async () => {
    const f = await fakeApi();
    try {
      const file = videoFile('demo.mp4', 300_000);
      const env = envFor(f.api, 'noacct');
      const out = await sendVideoFile({ ...base, env, key: null, args: { path: file }, parseStream: probe(20.5), agentName: 'claude-code' });
      assert.strictEqual(out.success, true, JSON.stringify(out));
      const create = f.state.requests.find((r) => r.method === 'POST' && r.path === '/vm');
      assert.strictEqual(create.headers['x-api-key'], undefined);
      assert.strictEqual(create.headers.authorization, undefined);
      assert.deepStrictEqual(create.body, { title: 'demo', sizeBytes: 300_000, contentType: 'video/mp4', durationSec: 20.5, agentName: 'claude-code' });
      assert.match(create.headers['user-agent'], /^seameet-mcp\//);
      const put = f.state.puts[`/r2/${out.id}/upload.bin`];
      assert.ok(put.bytes.equals(fs.readFileSync(file)), 'the uploaded bytes are the file');
      assert.strictEqual(put.headers['content-length'], '300000');
      assert.strictEqual(put.headers['transfer-encoding'], undefined);
      assert.strictEqual(put.headers['content-type'], 'video/mp4');
      const complete = f.state.requests.find((r) => r.path === `/vm/${out.id}/complete`);
      assert.ok(complete, 'complete went to the configured API, not the URL in the answer');
      assert.strictEqual(complete.headers['x-manage-token'], MANAGE);
      assert.strictEqual(out.account, 'none');
      assert.strictEqual(out.shareUrl, `https://app.test/v/tok${out.id.slice(-1)}`);
      assert.match(out.tellTheUser, /claim/);
      assert.strictEqual(out.claimUrl, `https://app.test/claim#${CLAIM}`);
      assert.strictEqual(out.previewFrame, false);
      const stored = readStore(env).find((m) => m.id === out.id);
      assert.strictEqual(stored.manageToken, MANAGE);
      assert.strictEqual(stored.claimUrl, out.claimUrl);
      assert.strictEqual(stored.shareUrl, out.shareUrl);
      assert.strictEqual(stored.status, 'ready');
      if (process.platform !== 'win32') {
        assert.strictEqual(fs.statSync(videoMessagesStorePath(env)).mode & 0o777, 0o600);
      }
    } finally {
      await f.close();
    }
  });

  // protects=signed-in sends use the connected key on create and complete and keep no secret;
  // fails_when=the key is dropped, a manage token is expected, or a secret is written to the store;
  // no_claim=that the key has the scopes the API needs (next test).
  await test('signed in: X-Api-Key on create and complete; the record holds no secret', async () => {
    const f = await fakeApi();
    try {
      const env = envFor(f.api, 'signedin');
      const out = await sendVideoFile({ ...base, env, key: KEY, args: { path: videoFile('talk.webm'), title: '  Weekly update ' }, parseStream: probe(61) });
      assert.strictEqual(out.success, true, JSON.stringify(out));
      const create = f.state.requests.find((r) => r.path === '/vm');
      assert.strictEqual(create.headers['x-api-key'], KEY);
      assert.strictEqual(create.body.title, 'Weekly update');
      assert.strictEqual(create.body.contentType, 'video/webm');
      const complete = f.state.requests.find((r) => r.path.endsWith('/complete'));
      assert.strictEqual(complete.headers['x-api-key'], KEY);
      assert.strictEqual(complete.headers['x-manage-token'], undefined);
      assert.strictEqual(out.account, 'signed_in');
      assert.strictEqual(out.claimUrl, undefined);
      assert.strictEqual(out.tellTheUser, 'Signed-in tell.');
      const stored = readStore(env).find((m) => m.id === out.id);
      assert.strictEqual(stored.manageToken, undefined);
      assert.strictEqual(stored.account, 'signed_in');
    } finally {
      await f.close();
    }
  });

  // protects=a connected key without share:public (every key the device flow mints) or a revoked key still
  // sends, without an account, and says why; a revoked key is forgotten; fails_when=the send fails outright,
  // falls back silently, or keeps a revoked key; no_claim=that falling back is what every user wants.
  await test('a key without share:public (403) or a revoked key (401) → no-account send with a note', async () => {
    for (const status of [403, 401]) {
      const f = await fakeApi({
        create: (r) => (r.headers['x-api-key'] ? { status, body: status === 403 ? { error: 'insufficient_scope', message: 'm' } : { error: 'unauthorized', message: 'm' } } : null),
      });
      try {
        let forgot = false;
        const env = envFor(f.api, `fallback${status}`);
        const out = await sendVideoFile({ ...base, env, key: KEY, args: { path: videoFile() }, parseStream: probe(10), onUnauthorized: () => { forgot = true; } });
        assert.strictEqual(out.success, true, JSON.stringify(out));
        assert.strictEqual(out.account, 'none');
        assert.match(out.note, status === 403 ? /not allowed to make no-sign-in links/ : /rejected/);
        assert.strictEqual(forgot, status === 401);
        const creates = f.state.requests.filter((r) => r.path === '/vm');
        assert.strictEqual(creates.length, 2);
        assert.strictEqual(creates[1].headers['x-api-key'], undefined);
      } finally {
        await f.close();
      }
    }
  });

  // protects=refusals reach the agent with the API's code, message and the text/fix to pass on, and a
  // refused create uploads nothing; fails_when=429 loses tellTheUser, a refusal still PUTs, or a team-policy
  // refusal (link_not_allowed) falls back to a no-account send; no_claim=every API code has a local hint.
  await test('429 rate_limited / 403 link_not_allowed at create: the API\'s answer, nothing uploaded', async () => {
    const tell = "You've reached today's limit for sending video messages without an account. Sign up at https://app.seameet.ai to send more.";
    let f = await fakeApi({ create: () => ({ status: 429, body: { error: 'rate_limited', message: 'No more than 3 a day.', tellTheUser: tell } }) });
    try {
      const out = await sendVideoFile({ ...base, env: envFor(f.api, 'rl'), key: null, args: { path: videoFile() }, parseStream: probe(10) });
      assert.strictEqual(out.success, false);
      assert.strictEqual(out.error.code, 'rate_limited');
      assert.strictEqual(out.error.hint, tell);
      assert.strictEqual(out.tellTheUser, tell);
      assert.deepStrictEqual(Object.keys(f.state.puts), []);
    } finally {
      await f.close();
    }
    f = await fakeApi({ create: () => ({ status: 403, body: { error: 'link_not_allowed', message: 'm', reason: 'team_policy' } }) });
    try {
      const out = await sendVideoFile({ ...base, env: envFor(f.api, 'team'), key: KEY, args: { path: videoFile() }, parseStream: probe(10) });
      assert.strictEqual(out.error.code, 'link_not_allowed');
      assert.strictEqual(out.reason, 'team_policy');
      assert.strictEqual(f.state.requests.filter((r) => r.path === '/vm').length, 1, 'no fallback around a team policy');
    } finally {
      await f.close();
    }
  });

  // protects=a file refused at complete comes back with the fix to run, and a late upload is retried once;
  // fails_when=the fix is lost, or not_uploaded is not retried; no_claim=the server's probe verdicts.
  await test('complete: unsupported_format → fix in the hint; not_uploaded → one retry', async () => {
    const fix = 'ffmpeg -i in.mov -c:v libx264 -c:a aac -movflags +faststart out.mp4';
    let f = await fakeApi({ complete: () => ({ status: 422, body: { error: 'unsupported_format', message: 'HEVC is not supported.', fix } }) });
    try {
      const out = await sendVideoFile({ ...base, env: envFor(f.api, 'hevc'), key: null, args: { path: videoFile('clip.mov') }, parseStream: probe(10) });
      assert.strictEqual(out.error.code, 'unsupported_format');
      assert.strictEqual(out.error.message, 'HEVC is not supported.');
      assert.strictEqual(out.fix, fix);
      assert.ok(out.error.hint.includes(fix));
      assert.ok(out.id);
    } finally {
      await f.close();
    }
    let n = 0;
    f = await fakeApi({ complete: () => (n++ === 0 ? { status: 409, body: { error: 'not_uploaded', message: 'm' } } : null) });
    try {
      const out = await sendVideoFile({ ...base, env: envFor(f.api, 'late'), key: null, args: { path: videoFile() }, parseStream: probe(10) });
      assert.strictEqual(out.success, true, JSON.stringify(out));
      assert.strictEqual(f.state.requests.filter((r) => r.path.endsWith('/complete')).length, 2);
    } finally {
      await f.close();
    }
  });

  // protects=only .mp4/.mov/.webm are sent and nothing leaves the machine for a bad path;
  // fails_when=an audio or unknown file reaches the API; no_claim=codec checks (the server does those).
  await test('unsupported extension / missing file → refused locally, no request', async () => {
    const f = await fakeApi();
    try {
      const mp3 = path.join(tmpDir, 'a.mp3');
      fs.writeFileSync(mp3, 'x');
      let out = await sendVideoFile({ ...base, env: envFor(f.api, 'ext'), key: null, args: { path: mp3 } });
      assert.strictEqual(out.error.code, 'unsupported_type');
      out = await sendVideoFile({ ...base, env: envFor(f.api, 'ext'), key: null, args: { path: path.join(tmpDir, 'nope.mp4') } });
      assert.strictEqual(out.error.code, 'invalid_request');
      assert.strictEqual(f.state.requests.length, 0);
    } finally {
      await f.close();
    }
  });

  // protects=a file whose header has no length (fragmented MP4, WebM without Duration) is still sent, declaring
  // the no-account cap and leaving the measurement to the server; fails_when=such a file is refused locally or
  // declared as 0; no_claim=that the server can measure it (A4's probe tests).
  await test('no length in the header and no ffprobe → declares the 300 s cap', async () => {
    const f = await fakeApi();
    try {
      const out = await sendVideoFile({ ...base, env: envFor(f.api, 'nolen'), key: null, args: { path: videoFile() }, parseStream: probe(undefined) });
      assert.strictEqual(out.success, true, JSON.stringify(out));
      assert.strictEqual(f.state.requests.find((r) => r.path === '/vm').body.durationSec, NO_ACCOUNT_MAX_SECONDS);
      assert.strictEqual(out.lengthMeasuredBySeaMeet, true);
    } finally {
      await f.close();
    }
  });

  // protects=with ffmpeg on PATH a JPEG preview frame is made and PUT to frameUpload with frameSizeBytes = its exact
  // size; fails_when=frame:true or frameSizeBytes is not sent, the JPEG is not uploaded, its Content-Length differs,
  // or a non-JPEG is sent; no_claim=real ffmpeg's output (a fake
  // ffmpeg script writes the JPEG; POSIX only, it is a shell script).
  if (process.platform !== 'win32') {
    await test('ffmpeg on PATH → frame:true and the JPEG uploaded', async () => {
      const fake = path.join(tmpDir, 'fake-ffmpeg');
      fs.writeFileSync(fake, '#!/bin/sh\nfor a; do last="$a"; done\nprintf \'\\377\\330\\377\\340JFIF\' > "$last"\n', { mode: 0o755 });
      const f = await fakeApi();
      try {
        const out = await sendVideoFile({ ...base, ffmpeg: fake, env: envFor(f.api, 'frame'), key: null, args: { path: videoFile() }, parseStream: probe(10) });
        assert.strictEqual(out.success, true, JSON.stringify(out));
        const createBody = f.state.requests.find((r) => r.path === '/vm').body;
        assert.strictEqual(createBody.frame, true);
        const put = f.state.puts[`/r2/${out.id}/frame-upload.jpg`];
        assert.strictEqual(createBody.frameSizeBytes, put.bytes.length, 'frameSizeBytes is the JPEG\'s exact size');
        assert.strictEqual(put.headers['content-length'], String(put.bytes.length));
        assert.ok(put, 'frame uploaded');
        assert.deepStrictEqual([...put.bytes.subarray(0, 3)], [0xff, 0xd8, 0xff]);
        assert.strictEqual(put.headers['content-type'], 'image/jpeg');
        assert.strictEqual(out.previewFrame, true);
      } finally {
        await f.close();
      }
    });
  }

  // protects=views reads the latest (or a named) message with the stored manage token, or with the cloud key for
  // a signed-in send; fails_when=the wrong credential is sent, the claim link is not offered while unclaimed, or
  // an unknown message is looked up with no credential; no_claim=the counts themselves (server side).
  await test('views: latest with X-Manage-Token; signed-in entry with X-Api-Key; nothing sent → not_found', async () => {
    const f = await fakeApi();
    try {
      const env = envFor(f.api, 'views');
      const empty = await videoMessageViews({ env, key: null, args: {} });
      assert.strictEqual(empty.error.code, 'not_found');
      const a = await sendVideoFile({ ...base, env, key: null, args: { path: videoFile() }, parseStream: probe(10) });
      const b = await sendVideoFile({ ...base, env, key: KEY, args: { path: videoFile() }, parseStream: probe(10) });
      f.state.requests.length = 0;
      let v = await videoMessageViews({ env, key: KEY, args: {} });
      assert.strictEqual(v.success, true, JSON.stringify(v));
      assert.strictEqual(f.state.requests[0].path, `/vm/${b.id}`);
      assert.strictEqual(f.state.requests[0].headers['x-api-key'], KEY);
      f.state.requests.length = 0;
      v = await videoMessageViews({ env, key: KEY, args: { id: a.id } });
      assert.strictEqual(f.state.requests[0].headers['x-manage-token'], MANAGE);
      assert.strictEqual(f.state.requests[0].headers['x-api-key'], undefined);
      assert.deepStrictEqual(v.views, { opened: 2, uniqueViewers: 1 });
      assert.strictEqual(v.claimUrl, `https://app.test/claim#${CLAIM}`);
      const other = await videoMessageViews({ env, key: null, args: { id: '11111111-2222-3333-4444-555555555555' } });
      assert.strictEqual(other.error.code, 'not_found');
      const bad = await videoMessageViews({ env, key: null, args: { id: 'nope' } });
      assert.strictEqual(bad.error.code, 'invalid_request');
    } finally {
      await f.close();
    }
  });

  fs.rmSync(tmpDir, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
