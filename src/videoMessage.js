/**
 * seameet_send_video_file + seameet_video_message_views — send a local video
 * file as a SeaMeet video message (a link anyone can watch without signing
 * in) and read who opened it. Epic seameet-app-desktop#1442, C2 + A7.
 *
 * The REST API (default https://api.seameet.ai/functions/v1/video-messages,
 * env SEAMEET_VIDEO_MESSAGES_API):
 *
 *   1. open the file once; probe its length with music-metadata (src/upload.js),
 *      else ffprobe when it is on PATH                              — no network
 *   2. optional preview frame: ffmpeg, only when it is on PATH       — no network
 *   3. POST /                    create (X-Api-Key when the user connected the
 *                                cloud, else no credential: the no-account path)
 *   4. PUT  upload.url           the file, streamed from the same fd, with
 *                                Content-Length (presigned; no SeaMeet credential)
 *   5. PUT  frameUpload.url      the JPEG, when there is one
 *   6. POST /:id/complete        X-Manage-Token (no account) or X-Api-Key
 *
 * A no-account send gets a manage token (shown once) and a claim link; both
 * are kept in ~/.config/seameet-mcp/video-messages.json (mode 0600;
 * %APPDATA%\seameet-mcp\ on Windows) so seameet_video_message_views can read
 * the view counts later. Signed-in sends are recorded there too, without any
 * secret, so "the latest" means the latest either way.
 */

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';

import { expandHome, handleReadStream, probeMedia, cutCodePoints } from './upload.js';
import { USER_AGENT } from './version.js';

export const SEND_VIDEO_TOOL_NAME = 'seameet_send_video_file';
export const VIDEO_VIEWS_TOOL_NAME = 'seameet_video_message_views';
export const DEFAULT_VIDEO_MESSAGES_API = 'https://api.seameet.ai/functions/v1/video-messages';

/** Extension → the contentType the API accepts. */
export const VIDEO_CONTENT_TYPES = Object.freeze({ mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm' });
/** One presigned PUT carries at most this much (R2 single-PUT limit); the plan's own cap comes from the server. */
export const SINGLE_PUT_MAX_BYTES = 5 * 1024 ** 3;
/** The no-account length cap; declared when the length cannot be read locally (the server measures it). */
export const NO_ACCOUNT_MAX_SECONDS = 300;
export const FRAME_MAX_BYTES = 2 * 1024 * 1024;
export const API_TIMEOUT_MS = 30000;
/** The upload fails when no byte moves for this long. */
export const PUT_IDLE_TIMEOUT_MS = 120000;
export const FFMPEG_TIMEOUT_MS = 20000;
export const COMPLETE_RETRY_DELAY_MS = 2000;
export const STORE_MAX_ENTRIES = 200;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const SEND_VIDEO_TOOL = {
  name: SEND_VIDEO_TOOL_NAME,
  description:
    'Send a local video file as a SeaMeet video message: returns shareUrl, a link anyone can watch without ' +
    'signing in, and tellTheUser, the text to give the user. No account needed for the first send (up to 5 ' +
    'minutes and 500 MB, link works 7 days, 3 a day per network; the answer has a claimUrl that keeps it in a ' +
    'free SeaMeet account). When the user has connected SeaMeet cloud with a key allowed to make no-sign-in ' +
    'links, it is sent from their account with their plan\'s limits. H.264, VP8, VP9 or AV1 video in .mp4, .mov ' +
    'or .webm; HEVC is refused with the ffmpeg command that converts it. Uploads directly from this machine; a ' +
    'preview frame is added when ffmpeg is installed. Who opened it: seameet_video_message_views (never open ' +
    'the link yourself to check: agent views are not counted).',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Absolute or ~ path to the video file on this machine (.mp4, .mov or .webm).' },
      title: { type: 'string', description: 'What the video is, shown to the viewer (default: the file name without extension; at most 120 characters).' },
    },
    required: ['path'],
  },
};

export const VIDEO_VIEWS_TOOL = {
  name: VIDEO_VIEWS_TOOL_NAME,
  description:
    'Who opened a video message sent with seameet_send_video_file: status, shareUrl, claimed, and views ' +
    '{opened, uniqueViewers}; for a Sync Pro account also viewers (who watched and how much). Without id, the ' +
    'latest message sent from this computer.',
  inputSchema: {
    type: 'object',
    properties: { id: { type: 'string', description: 'The id seameet_send_video_file returned (default: the latest).' } },
  },
};

export function videoMessagesApi(env = process.env) {
  return String(env.SEAMEET_VIDEO_MESSAGES_API || DEFAULT_VIDEO_MESSAGES_API).replace(/\/+$/, '');
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export function vmError(tool, code, message, hint, extras = {}) {
  return { success: false, error: { code, message, tool, ...(hint ? { hint } : {}) }, ...extras };
}

const HINTS = {
  rate_limited: "Today's limit for sending without an account is reached. Sign up at https://app.seameet.ai to send more.",
  too_long: 'Trim it, e.g. `ffmpeg -i in.mp4 -t 300 -c copy out.mp4`, and send the shorter file.',
  too_large: 'Compress it, e.g. `ffmpeg -i in.mp4 -c:v libx264 -crf 28 -c:a aac -movflags +faststart out.mp4`, and send that.',
  unsupported_format: 'Convert it: `ffmpeg -i in.mov -c:v libx264 -c:a aac -movflags +faststart out.mp4`, then send out.mp4.',
  agent_video_messages_off: 'Sending video messages from an agent is not available right now.',
  budget_unavailable: 'The service is briefly unavailable; try again in a few minutes.',
  auth_unavailable: 'The service is briefly unavailable; try again in a few minutes.',
  link_not_allowed: "The user's team does not allow links anyone can watch.",
  agent_blocked: "The user's organization has not approved this assistant for SeaMeet.",
  size_mismatch: 'The file changed while it was being sent; wait until it is finished being written, then call seameet_send_video_file again.',
  storage_unavailable: 'Storage could not be read just now; call seameet_send_video_file again in a minute.',
};

/** The API's { error, message, fix?, tellTheUser? } as this tool's error. */
function apiError(tool, status, body, extras = {}) {
  const code = typeof body?.error === 'string' ? body.error : status === 429 ? 'rate_limited' : `http_${status}`;
  const fix = typeof body?.fix === 'string' ? body.fix : undefined;
  const hint = fix ? `Run \`${fix}\` and send the new file.` : (typeof body?.tellTheUser === 'string' ? body.tellTheUser : HINTS[code]);
  const keep = {};
  for (const k of ['maxSeconds', 'maxBytes', 'fix', 'tellTheUser', 'reason', 'detail', 'declaredBytes', 'uploadedBytes']) if (body?.[k] != null) keep[k] = body[k];
  return vmError(tool, code, typeof body?.message === 'string' ? body.message : `SeaMeet answered HTTP ${status}.`, hint, { status, ...keep, ...extras });
}

// ---------------------------------------------------------------------------
// The local record of sent messages (A7)
// ---------------------------------------------------------------------------

export function videoMessagesStorePath(env = process.env, platform = process.platform, home = os.homedir()) {
  if (env.SEAMEET_VIDEO_MESSAGES_FILE) return env.SEAMEET_VIDEO_MESSAGES_FILE;
  if (platform === 'win32') {
    return path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'seameet-mcp', 'video-messages.json');
  }
  return path.join(home, '.config', 'seameet-mcp', 'video-messages.json');
}

export function readStore(env = process.env) {
  try {
    const parsed = JSON.parse(fs.readFileSync(videoMessagesStorePath(env), 'utf8'));
    return Array.isArray(parsed?.messages) ? parsed.messages.filter((m) => m && typeof m.id === 'string') : [];
  } catch {
    return [];
  }
}

/** Insert or update one message (by id), newest last; the file is written 0600 and replaced atomically. */
export function saveToStore(env, entry) {
  const file = videoMessagesStorePath(env);
  const messages = readStore(env).filter((m) => m.id !== entry.id);
  const prev = readStore(env).find((m) => m.id === entry.id);
  messages.push({ ...(prev || {}), ...entry });
  const kept = messages.slice(-STORE_MAX_ENTRIES);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ messages: kept }, null, 2), { mode: 0o600 });
  try { fs.chmodSync(tmp, 0o600); } catch { /* best effort where chmod is not supported */ }
  fs.renameSync(tmp, file);
}

/**
 * The latest message sent from the file at `rawPath` (resolved like the send resolves it), or null.
 * Matched on the path; on a case-insensitive file system (Windows, macOS) the case is ignored.
 */
export function findSentFile(env, rawPath, platform = process.platform) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) return null;
  const want = path.resolve(expandHome(rawPath));
  const fold = platform === 'win32' || platform === 'darwin' ? (p) => p.toLowerCase() : (p) => p;
  const messages = readStore(env);
  for (let i = messages.length - 1; i >= 0; i--) {
    if (typeof messages[i].sourcePath === 'string' && fold(messages[i].sourcePath) === fold(want)) return messages[i];
  }
  return null;
}

// ---------------------------------------------------------------------------
// File, length, frame
// ---------------------------------------------------------------------------

/** Open the video once; the probe and the upload read the same fd. The caller closes `handle`. */
export async function openVideo(rawPath) {
  const tool = SEND_VIDEO_TOOL_NAME;
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    return { ok: false, payload: vmError(tool, 'invalid_request', 'path is required.', 'Pass the absolute or ~ path of a video file on this machine.') };
  }
  const filePath = path.resolve(expandHome(rawPath));
  const base = path.basename(filePath);
  const dot = base.lastIndexOf('.');
  const ext = dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
  const contentType = VIDEO_CONTENT_TYPES[ext];
  const missing = (err) => vmError(tool, 'invalid_request',
    err?.code === 'ENOENT' || err?.code === 'ENOTDIR' ? `No file at ${filePath}.` : `Cannot read ${filePath}: ${err?.message || err}.`,
    'Check the path (it must be on this machine) and try again.');
  let pre;
  try { pre = await fs.promises.stat(filePath); } catch (err) { return { ok: false, payload: missing(err) }; }
  if (!pre.isFile()) return { ok: false, payload: vmError(tool, 'invalid_request', `${filePath} is not a regular file.`, 'Pass the path of one video file.') };
  if (!contentType) {
    return {
      ok: false,
      payload: vmError(tool, 'unsupported_type', `.${ext || '(none)'} files cannot be sent as a video message.`,
        'Send an .mp4, .mov or .webm file; convert others with `ffmpeg -i in.mkv -c:v libx264 -c:a aac -movflags +faststart out.mp4`.'),
    };
  }
  let handle;
  try { handle = await fs.promises.open(filePath, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0)); } catch (err) { return { ok: false, payload: missing(err) }; }
  try {
    const st = await handle.stat();
    let problem = null;
    if (!st.isFile()) problem = vmError(tool, 'invalid_request', `${filePath} is not a regular file.`, 'Pass the path of one video file.');
    else if (st.size <= 0) problem = vmError(tool, 'empty_file', 'The file is empty.', 'Check that the recording finished saving, then try again.');
    else if (st.size > SINGLE_PUT_MAX_BYTES) problem = vmError(tool, 'too_large', `The file is ${Math.ceil(st.size / 1048576)} MB; one upload can be at most 5 GB.`, HINTS.too_large);
    if (problem) { await handle.close(); return { ok: false, payload: problem }; }
    const baseName = (dot > 0 ? base.slice(0, dot) : base).trim() || base;
    return { ok: true, handle, filePath, ext, contentType, sizeBytes: st.size, baseName };
  } catch (err) {
    try { await handle.close(); } catch { /* ignore */ }
    return { ok: false, payload: missing(err) };
  }
}

/** Whether `cmd -version` runs: ffmpeg/ffprobe are optional. */
export function onPath(cmd) {
  try {
    return spawnSync(cmd, ['-version'], { stdio: 'ignore', timeout: 5000, windowsHide: true }).status === 0;
  } catch {
    return false;
  }
}

function run(cmd, args, timeoutMs) {
  return new Promise((resolve) => {
    let out = '';
    let child;
    try {
      child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    } catch {
      resolve(null);
      return;
    }
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', (d) => { out += d; });
    child.on('error', () => { clearTimeout(timer); resolve(null); });
    child.on('close', (code) => { clearTimeout(timer); resolve(code === 0 ? out : null); });
  });
}

/** Length in seconds from ffprobe, or undefined. */
export async function ffprobeSeconds(ffprobe, filePath) {
  const out = await run(ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', filePath], FFMPEG_TIMEOUT_MS);
  const s = out == null ? NaN : Number.parseFloat(out.trim());
  return Number.isFinite(s) && s > 0 ? s : undefined;
}

/** A JPEG preview frame (≤ 2 MB) from ffmpeg, or null. */
export async function extractFrame(ffmpeg, filePath, durationSec, dir) {
  const out = path.join(dir, 'frame.jpg');
  const at = Number.isFinite(durationSec) && durationSec < 2 ? 0 : 1;
  const ok = await run(ffmpeg, ['-nostdin', '-v', 'error', '-ss', String(at), '-i', filePath, '-frames:v', '1', '-q:v', '3', '-y', out], FFMPEG_TIMEOUT_MS);
  if (ok == null) return null;
  try {
    const bytes = fs.readFileSync(out);
    return bytes.length >= 3 && bytes.length <= FRAME_MAX_BYTES && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff ? bytes : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

async function apiJson(fetchImpl, url, { method = 'GET', headers = {}, body } = {}, timeoutMs = API_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method,
      redirect: 'error',
      signal: controller.signal,
      headers: { 'User-Agent': USER_AGENT, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
    return { status: res.status, body: parsed };
  } catch (err) {
    return { status: 0, body: null, error: controller.signal.aborted ? `timed out after ${timeoutMs} ms` : (err?.message || String(err)) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * PUT a body to a presigned URL with an exact Content-Length (storage refuses
 * chunked uploads). `source` is a Buffer or a () => Readable. Resolves to the
 * HTTP status, or rejects on a network error or `idleMs` without progress.
 */
export function putBody(url, headers, source, length, idleMs = PUT_IDLE_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch { reject(new Error('the upload URL is malformed')); return; }
    const lib = u.protocol === 'https:' ? https : u.protocol === 'http:' ? http : null;
    if (!lib) { reject(new Error(`the upload URL uses ${u.protocol}`)); return; }
    // The length is ours (the stat size the create declared): any Content-Length in `headers` is dropped,
    // whatever its case, so exactly one header goes out and it matches the bytes sent.
    const clean = Object.fromEntries(Object.entries(headers || {}).filter(([k]) => k.toLowerCase() !== 'content-length'));
    const req = lib.request(u, { method: 'PUT', headers: { ...clean, 'Content-Length': String(length) } }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
      res.on('error', reject);
    });
    req.setTimeout(idleMs, () => req.destroy(new Error(`the upload stalled for ${Math.round(idleMs / 1000)} s`)));
    req.on('error', reject);
    if (Buffer.isBuffer(source)) {
      req.end(source);
    } else {
      const stream = source();
      stream.on('error', (err) => req.destroy(err));
      stream.pipe(req);
    }
  });
}

// ---------------------------------------------------------------------------
// seameet_send_video_file
// ---------------------------------------------------------------------------

function cleanTitle(raw, fallback) {
  const t = typeof raw === 'string' ? raw.trim() : '';
  return cutCodePoints(t || fallback, 120).trim() || 'Video message';
}

/**
 * @param {object} o
 * @param {object} o.env
 * @param {string|null} o.key            the cloud API key when the user connected the cloud, else null
 * @param {object} o.args                { path, title? }
 * @param {string} [o.agentName]         the MCP client's name ("Sent by ...")
 * @param {typeof fetch} [o.fetchImpl]
 * @param {Function} [o.parseStream]     music-metadata override (tests)
 * @param {string|null} [o.ffmpeg]       ffmpeg command, null = none (default: 'ffmpeg' when on PATH)
 * @param {string|null} [o.ffprobe]      ffprobe command, null = none
 * @param {()=>void} [o.onUnauthorized]  the key was rejected: forget it
 * @param {(ms:number)=>Promise<void>} [o.sleep]
 */
export async function sendVideoFile(o = {}) {
  const tool = SEND_VIDEO_TOOL_NAME;
  const env = o.env || process.env;
  if (o.args?.title !== undefined && typeof o.args.title !== 'string') {
    return vmError(tool, 'invalid_request', 'title must be a string.', 'Fix that argument and call the tool again.');
  }
  const opened = await openVideo(o.args?.path);
  if (!opened.ok) return opened.payload;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'seameet-vm-'));
  try {
    return await sendOpened({ ...o, env }, opened, tmp);
  } finally {
    try { await opened.handle.close(); } catch { /* ignore */ }
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

async function sendOpened(o, file, tmp) {
  const tool = SEND_VIDEO_TOOL_NAME;
  const { env } = o;
  const fetchImpl = o.fetchImpl || fetch;
  const sleep = o.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const api = videoMessagesApi(env);
  const ffmpeg = o.ffmpeg !== undefined ? o.ffmpeg : (onPath('ffmpeg') ? 'ffmpeg' : null);
  const ffprobe = o.ffprobe !== undefined ? o.ffprobe : (onPath('ffprobe') ? 'ffprobe' : null);

  // 1. Length: the container header, else ffprobe, else the no-account cap (the server measures the file anyway).
  const probe = await probeMedia(file.handle, { ext: file.ext, sizeBytes: file.sizeBytes, name: path.basename(file.filePath), parseStream: o.parseStream });
  let durationSec = probe.estimatedDurationMs ? probe.estimatedDurationMs / 1000 : undefined;
  if (!durationSec && ffprobe) durationSec = await ffprobeSeconds(ffprobe, file.filePath);
  const durationKnown = !!durationSec;
  if (!durationSec) durationSec = NO_ACCOUNT_MAX_SECONDS;

  // 2. A preview frame when ffmpeg is installed.
  const frame = ffmpeg ? await extractFrame(ffmpeg, file.filePath, durationSec, tmp) : null;

  // 3. Create: from the user's account when connected, else without one.
  const title = cleanTitle(o.args?.title, file.baseName);
  const createBody = {
    title,
    sizeBytes: file.sizeBytes,
    contentType: file.contentType,
    durationSec: Math.round(durationSec * 1000) / 1000,
    ...(frame ? { frame: true, frameSizeBytes: frame.length } : {}),
    ...(o.agentName ? { agentName: String(o.agentName).slice(0, 40) } : {}),
  };
  let key = o.key || null;
  let signedInNote;
  let created = key ? await apiJson(fetchImpl, api, { method: 'POST', headers: { 'X-Api-Key': key }, body: createBody }) : null;
  if (created && (created.status === 401 || (created.status === 403 && created.body?.error === 'insufficient_scope'))) {
    // The connected key cannot send video messages (keys made by sign-in from this tool are read+write
    // only, without share:public) or was revoked: send without an account instead, and say so.
    if (created.status === 401) o.onUnauthorized?.();
    signedInNote = created.status === 401
      ? 'The connected SeaMeet key was rejected, so this was sent without an account.'
      : 'The connected SeaMeet key is not allowed to make no-sign-in links, so this was sent without an account. ' +
        'To send from the account, create a key at https://app.seameet.ai/account with "Allow writes" and "Allow ' +
        'no-sign-in video links" and set it as SEAMEET_API_KEY.';
    key = null;
    created = null;
  }
  if (!created) created = await apiJson(fetchImpl, api, { method: 'POST', body: createBody });
  if (created.status === 0) return vmError(tool, 'network_error', `Could not reach SeaMeet: ${created.error}.`, 'Check the network connection and try again.');
  if (created.status !== 201 || !created.body) return apiError(tool, created.status, created.body);
  const c = created.body;
  if (typeof c.id !== 'string' || !UUID_RE.test(c.id) || typeof c.upload?.url !== 'string') {
    return vmError(tool, 'bad_response', 'SeaMeet answered without an upload URL.', 'Try again in a minute.');
  }
  const id = c.id.toLowerCase();
  const account = key ? 'signed_in' : 'none';
  const manageToken = account === 'none' && typeof c.manageToken === 'string' ? c.manageToken : null;
  if (account === 'none' && !manageToken) return vmError(tool, 'bad_response', 'SeaMeet answered without a manage token.', 'Try again in a minute.');
  // Kept before the upload, so the token is not lost if anything below fails.
  try {
    saveToStore(env, {
      id, title, account, shareUrl: c.shareUrl ?? null, createdAt: new Date().toISOString(), status: 'awaiting_upload', api,
      // The file it was sent from, so `views <file>` (the CLI) finds it again. Stays on this machine.
      sourcePath: file.filePath, sourceSizeBytes: file.sizeBytes,
      ...(manageToken ? { manageToken, claimUrl: c.claimUrl ?? null } : {}),
    });
  } catch (err) {
    process.stderr?.write?.(`[seameet-mcp] could not save the video message record: ${err?.message || err}\n`);
  }

  // 4. The file, streamed from the fd that was probed: exactly the stat size the create declared (the URL is
  // signed for that length; handleReadStream stops there even if the file grows).
  const uploadHeaders = c.upload.headers && typeof c.upload.headers === 'object' ? c.upload.headers : { 'Content-Type': file.contentType };
  try {
    const status = await putBody(c.upload.url, uploadHeaders, () => handleReadStream(file.handle, file.sizeBytes, 1024 * 1024), file.sizeBytes, o.putIdleMs);
    if (status < 200 || status >= 300) {
      return vmError(tool, 'upload_failed', `The upload was refused (HTTP ${status}).`, 'Call seameet_send_video_file again.', { id });
    }
  } catch (err) {
    return vmError(tool, 'upload_failed', `The upload failed: ${err?.message || err}.`, 'Check the network connection and call seameet_send_video_file again.', { id });
  }

  // 5. The frame (best effort: the link falls back to the plain SeaMeet card).
  let frameSent = false;
  if (frame && typeof c.frameUpload?.url === 'string') {
    try {
      const st = await putBody(c.frameUpload.url, c.frameUpload.headers || { 'Content-Type': 'image/jpeg' }, frame, frame.length, o.putIdleMs);
      frameSent = st >= 200 && st < 300;
    } catch { /* the card without a frame */ }
  }

  // 6. Complete. The URL is built here, never taken from the answer: the manage token only goes to the API.
  const auth = manageToken ? { 'X-Manage-Token': manageToken } : { 'X-Api-Key': key };
  const completeUrl = `${api}/${id}/complete`;
  let done = await apiJson(fetchImpl, completeUrl, { method: 'POST', headers: auth });
  if (done.status === 409 && done.body?.error === 'not_uploaded') {
    await sleep(COMPLETE_RETRY_DELAY_MS);
    done = await apiJson(fetchImpl, completeUrl, { method: 'POST', headers: auth });
  }
  if (done.status === 0) {
    return vmError(tool, 'network_error', `Could not reach SeaMeet to finish: ${done.error}.`, 'Call seameet_video_message_views in a minute to see whether it finished.', { id });
  }
  if (done.status !== 200 || !done.body) return apiError(tool, done.status, done.body, { id });
  const shareUrl = done.body.shareUrl ?? c.shareUrl ?? null;
  try { saveToStore(env, { id, status: 'ready', shareUrl }); } catch { /* the record stays awaiting_upload */ }

  return {
    success: true,
    id,
    shareUrl,
    tellTheUser: c.tellTheUser ?? null,
    ...(account === 'none' ? { claimUrl: c.claimUrl ?? null } : {}),
    account,
    ...(signedInNote ? { note: signedInNote } : {}),
    title,
    durationMs: done.body.durationMs ?? null,
    expiresAt: done.body.expiresAt ?? c.expiresAt ?? null,
    previewFrame: frameSent,
    ...(durationKnown ? {} : { lengthMeasuredBySeaMeet: true }),
    nextStep:
      'Send shareUrl to the people who should watch, and give the user tellTheUser. Later, ' +
      'seameet_video_message_views says how many opened it (do not open the link yourself: agent views are not counted).',
  };
}

// ---------------------------------------------------------------------------
// seameet_video_message_views
// ---------------------------------------------------------------------------

export async function videoMessageViews(o = {}) {
  const tool = VIDEO_VIEWS_TOOL_NAME;
  const env = o.env || process.env;
  const fetchImpl = o.fetchImpl || fetch;
  const wanted = o.args?.id;
  if (wanted !== undefined && (typeof wanted !== 'string' || !UUID_RE.test(wanted))) {
    return vmError(tool, 'invalid_request', 'id must be the id seameet_send_video_file returned.', 'Omit id for the latest message.');
  }
  const messages = readStore(env);
  const entry = wanted ? messages.find((m) => m.id === wanted.toLowerCase()) : messages[messages.length - 1];
  const id = (wanted || entry?.id || '').toLowerCase();
  let headers;
  if (entry?.manageToken) headers = { 'X-Manage-Token': entry.manageToken };
  else if (o.key) headers = { 'X-Api-Key': o.key };
  if (!id || !headers) {
    return vmError(tool, 'not_found',
      wanted ? 'That video message was not sent from this computer.' : 'No video message has been sent from this computer yet.',
      wanted ? 'Connect SeaMeet cloud to read messages sent from the account, or pass the id of a message sent here.' : 'Send one with seameet_send_video_file.');
  }
  const api = entry?.api && entry.manageToken ? entry.api : videoMessagesApi(env);
  const r = await apiJson(fetchImpl, `${api}/${id}`, { headers });
  if (r.status === 0) return vmError(tool, 'network_error', `Could not reach SeaMeet: ${r.error}.`, 'Check the network connection and try again.');
  if (r.status !== 200 || !r.body) return apiError(tool, r.status, r.body, { id });
  return {
    success: true,
    ...r.body,
    ...(entry?.claimUrl && r.body.claimed === false ? { claimUrl: entry.claimUrl } : {}),
    note: 'Counts only people who opened the link; your own and agent views are not counted.' +
      (entry?.manageToken && r.body.claimed === false ? ' Claim it (claimUrl) to get an email each time someone watches.' : ''),
  };
}
