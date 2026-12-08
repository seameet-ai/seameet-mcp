/**
 * The command line: `npx -y @seameet/mcp send <file>` and `npx -y @seameet/mcp views <file>`.
 *
 * bin/seameet-mcp.js runs this only when it gets arguments; with none it is the MCP stdio server,
 * as every MCP client launches it. Same API base, key and token store as the MCP tools
 * (SEAMEET_VIDEO_MESSAGES_API, SEAMEET_API_KEY or the cached cloud key, video-messages.json), so a
 * `views` after a `send` finds it, whichever of the two sent it.
 *
 * Output: the result on stdout (the share link on its own first line), progress and errors on
 * stderr, exit code 1 on failure.
 */

import fs from 'node:fs';
import path from 'node:path';

import { forgetCachedKeyIf, loadCloudKey } from './index.js';
import { findSentFile, sendVideoFile, videoMessageViews } from './videoMessage.js';
import { PACKAGE_VERSION } from './version.js';

export const CLI_AGENT_NAME = 'SeaMeet CLI';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const HELP_TEXT = `  npx -y @seameet/mcp send <file>     Share a video as a link anyone can watch
  npx -y @seameet/mcp views <file>    See how many people opened it

Options:
  send <file> --title "..."   What the video is, shown to the viewer (default: the file name)
  views                       The latest video sent from this computer
  views <id>                  A video by the id that send --json printed
  --json                      Print the full result as JSON
  --version                   Print the version
  help, --help                Print this help

No account needed: the link works for 7 days (5 minutes, 500 MB per video, 3 sends a day per
network), and the output has a link to keep the video in a free SeaMeet account. MP4, MOV or
WebM (H.264, VP8, VP9 or AV1). With SEAMEET_API_KEY set (a key from
https://app.seameet.ai/account with "Allow writes" and "Allow no-sign-in video links"), videos
are sent from your account.

With no arguments, @seameet/mcp runs as an MCP server (stdio) for AI agents.
Docs: https://seameet.ai/agent.md
`;

/** The tool-call wording of a hint, as a command-line user reads it. */
function cliHint(text) {
  if (typeof text !== 'string') return '';
  return text
    .replace(/[Cc]all seameet_send_video_file again/g, (m) => (m[0] === 'C' ? 'Send it again' : 'send it again'))
    .replace(/[Cc]all seameet_video_message_views/g, (m) => `${m[0] === 'C' ? 'Run' : 'run'} \`npx -y @seameet/mcp views\``)
    .replace(/[Cc]all the tool again/g, (m) => (m[0] === 'C' ? 'Try again' : 'try again'))
    .replace(/seameet_send_video_file/g, '`npx -y @seameet/mcp send`')
    .replace(/seameet_video_message_views/g, '`npx -y @seameet/mcp views`');
}

function parseArgs(argv) {
  const out = { positional: [], json: false, title: undefined, help: false, version: false, unknown: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') out.json = true;
    else if (a === '--help' || a === '-h') out.help = true;
    else if (a === '--version' || a === '-v') out.version = true;
    else if (a === '--title' || a === '-t') {
      if (i + 1 >= argv.length) out.unknown.push(`${a} needs a value`);
      else out.title = argv[++i];
    } else if (a.startsWith('--title=')) out.title = a.slice('--title='.length);
    else if (a.startsWith('-') && a !== '-') out.unknown.push(`unknown option ${a}`);
    else out.positional.push(a);
  }
  return out;
}

function sizeLabel(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/**
 * Run one command. Returns the exit code; never calls process.exit (the bin does).
 * @param {string[]} argv          the arguments after the script
 * @param {object} [io]            { env, stdout, stderr, ...sendVideoFile overrides (fetchImpl, ffmpeg, ffprobe, parseStream) }
 */
export async function runCli(argv, io = {}) {
  const env = io.env || process.env;
  const stdout = io.stdout || process.stdout;
  const stderr = io.stderr || process.stderr;
  const out = (s) => stdout.write(`${s}\n`);
  const err = (s) => stderr.write(`${s}\n`);
  const overrides = {};
  for (const k of ['fetchImpl', 'ffmpeg', 'ffprobe', 'parseStream', 'sleep']) if (io[k] !== undefined) overrides[k] = io[k];

  const args = parseArgs(argv);
  const [command, ...rest] = args.positional;
  if (args.version || command === 'version') { out(PACKAGE_VERSION); return 0; }
  if (args.help || command === 'help' || !command) { out(HELP_TEXT.trimEnd()); return 0; }
  if (args.unknown.length) { err(`seameet: ${args.unknown[0]}. See: npx -y @seameet/mcp help`); return 1; }

  const fail = (payload) => {
    if (args.json) out(JSON.stringify(payload, null, 2));
    const e = payload?.error || {};
    const fix = typeof payload?.fix === 'string' && !String(e.hint || '').includes(payload.fix) ? ` Fix: ${payload.fix}` : '';
    const hint = cliHint(e.hint);
    err(`seameet: ${e.message || 'Something went wrong.'}${hint ? ` ${hint}` : ''}${fix}`);
    return 1;
  };

  if (command === 'send') {
    if (rest.length !== 1) {
      err(rest.length ? 'seameet: send takes one file. Usage: npx -y @seameet/mcp send <file>' : 'seameet: which file? Usage: npx -y @seameet/mcp send <file>');
      return 1;
    }
    const file = rest[0];
    let size = null;
    try { size = fs.statSync(path.resolve(file)).size; } catch { /* sendVideoFile reports it */ }
    if (size) err(`Uploading ${path.basename(file)} (${sizeLabel(size)})...`);
    const key = loadCloudKey(env);
    const result = await sendVideoFile({
      env,
      key,
      args: { path: file, ...(args.title !== undefined ? { title: args.title } : {}) },
      agentName: CLI_AGENT_NAME,
      onUnauthorized: () => { forgetCachedKeyIf(env, key); },
      ...overrides,
    });
    if (result?.success !== true) return fail(result);
    if (args.json) { out(JSON.stringify(result, null, 2)); return 0; }
    out(result.shareUrl);
    if (result.tellTheUser) out(result.tellTheUser);
    else if (result.claimUrl) out(`Open ${result.claimUrl} to keep it in a free SeaMeet account.`);
    if (result.note) err(result.note);
    return 0;
  }

  if (command === 'views') {
    if (rest.length > 1) { err('seameet: views takes one file or id. Usage: npx -y @seameet/mcp views <file>'); return 1; }
    const target = rest[0];
    let id;
    if (target !== undefined) {
      const sent = findSentFile(env, target);
      if (sent) id = sent.id;
      else if (UUID_RE.test(target)) id = target;
      else {
        const name = path.basename(target) || target;
        const payload = {
          success: false,
          error: {
            code: 'not_sent',
            message: `${name} hasn't been sent from this computer;`,
            hint: `run: npx -y @seameet/mcp send ${target}`,
          },
        };
        return fail(payload);
      }
    }
    const result = await videoMessageViews({ env, key: loadCloudKey(env), args: id ? { id } : {}, ...(overrides.fetchImpl ? { fetchImpl: overrides.fetchImpl } : {}) });
    if (result?.success !== true) return fail(result);
    if (args.json) { out(JSON.stringify(result, null, 2)); return 0; }
    const opened = result.views?.opened ?? 0;
    const people = result.views?.uniqueViewers ?? 0;
    if (result.shareUrl) out(result.shareUrl);
    out(`${result.title ? `"${result.title}": ` : ''}opened ${opened} ${opened === 1 ? 'time' : 'times'} by ${people} ${people === 1 ? 'person' : 'people'} (your own and agent views are not counted).`);
    if (Array.isArray(result.viewers)) {
      for (const v of result.viewers) {
        const who = v?.name || v?.email || (Number.isInteger(v?.anonIndex) ? `Viewer ${v.anonIndex}` : 'Someone');
        const watched = typeof v?.watchedMs === 'number' && v.watchedMs > 0 ? `, watched ${Math.round(v.watchedMs / 1000)} s` : (v?.played === false ? ', did not play' : '');
        out(`  ${who}${watched}`);
      }
    }
    if (result.claimUrl) out(`Keep it and get an email each time someone watches: ${result.claimUrl}`);
    return 0;
  }

  err(`seameet: unknown command "${command}".`);
  err(HELP_TEXT.split('\n').slice(0, 2).join('\n'));
  return 1;
}
