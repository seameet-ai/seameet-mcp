# @seameet/mcp

Share a video as a link anyone can watch, from your AI agent. No account needed.

```bash
npx seameet send demo.mp4
```

What you see:

```text
$ npx seameet send demo.mp4
Uploading demo.mp4 (18.9 MB)...
https://app.seameet.ai/v/AbC123dEf456
Here's your video link. It works for 7 days, and you can see how many people opened it. Open https://app.seameet.ai/claim#… to keep it in a free SeaMeet account (free accounts keep recordings 30 days) and get an email each time someone watches; with Sync Pro you also see who watched and for how long.
$ npx seameet views demo.mp4
https://app.seameet.ai/v/AbC123dEf456
"demo": opened 5 times by 5 people (your own and agent views are not counted).
Keep it and get an email each time someone watches: https://app.seameet.ai/claim#…
```

Or paste this to your agent (in the chat, or once into AGENTS.md / CLAUDE.md / .cursorrules):

```text
To share a video as a link anyone can watch, run `npx -y seameet send <file>` and give me the link it prints. Docs: https://seameet.ai/agent.md
```

- As an MCP tool in Claude Code: `claude mcp add seameet -- npx -y @seameet/mcp` (Codex: `codex mcp add seameet -- npx -y @seameet/mcp`)
- Claude.ai or ChatGPT, no install: add the connector `https://mcp.seameet.ai/mcp` and sign in.

What you get:

- A link that shows a preview with a play button in chat apps, and plays without signing in.
- No account, key or config: the link works for 7 days (5 minutes and 500 MB per video, 3 sends a day per network). Needs Node 18+.
- A claim link in the output: open it to keep the video in a free SeaMeet account and get an email each time someone watches.
- `npx seameet views demo.mp4` says how many people opened it. Sync Pro shows who watched and for how long.

---

## Everything else

- [The command line](#the-command-line)
- [Video messages in detail](#video-messages-in-detail) (the MCP tools, the REST API with curl, limits)
- [The MCP server](#the-mcp-server): meeting tools, desktop and cloud mode
- [Hosted connector](#hosted-connector-no-install) · [Install in other clients](#install) · [Try it](#try-it) · [How it works](#how-it-works) · [Errors](#errors-are-machine-readable) · [Configuration](#configuration-rarely-needed)

## The command line

```text
  npx seameet send <file>     Share a video as a link anyone can watch
  npx seameet views <file>    See how many people opened it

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
```

`send` prints the share link alone on the first line, then a sentence to pass on (with the claim link when there is no account). Progress and errors go to stderr; a failure prints one line with what to do and exits with code 1. `--json` prints the full result (`id`, `shareUrl`, `tellTheUser`, `claimUrl`, `expiresAt`, ...).

`views <file>` finds the latest send of that file from this computer; `views <id>` takes the id from `send --json`; `views` alone reads the latest send. Your own and agent views are not counted, so do not open the link yourself to check.

Without an account the manage token each send needs for `views` is kept on this computer in `~/.config/seameet-mcp/video-messages.json` (mode 0600; `%APPDATA%\seameet-mcp\` on Windows), with the path of the file it was sent from. Set `SEAMEET_API_KEY` to a key from [app.seameet.ai/account](https://app.seameet.ai/account) with "Allow writes" and "Allow no-sign-in video links" to send from your account: no 7-day expiry, your plan's limits. The CLI uses the same key, store and API as the MCP tools, so `views` finds videos sent either way.

## Video messages in detail

Ask your agent *"Send ~/Desktop/demo.mp4 as a SeaMeet video message and tell me who watched"*. It gets back a link anyone can watch without signing in (with a preview card in chat apps), plus a sentence to pass on to you. Later, *"Did they watch it?"* gets the view count.

**As MCP tools in this package**, one call does it all: `seameet_send_video_file { path, title? }` reads the file's length, adds a preview frame when `ffmpeg` is installed, uploads straight from your computer to storage, and returns `shareUrl`, `tellTheUser` and (without an account) `claimUrl`. `seameet_video_message_views { id? }` reads how many opened it (default: the latest one you sent).

**Without Node** (any agent that can run a shell): the REST API at `https://api.seameet.ai/functions/v1/video-messages`, three calls, no key:

```bash
# 1. Create: the file's exact size in bytes (e.g. `wc -c < demo.mp4`), its length in seconds,
#    its type (video/mp4, video/quicktime or video/webm)
curl -s -X POST https://api.seameet.ai/functions/v1/video-messages \
  -H 'Content-Type: application/json' \
  -d '{"title":"Demo","sizeBytes":12345678,"contentType":"video/mp4","durationSec":62}'
# → id, upload.url, complete.url, shareUrl, manageToken (shown once: keep it), claimUrl, tellTheUser
# Optional preview frame: add "frame":true,"frameSizeBytes":<the JPEG's exact size, 3 B to 2 MB>
#   (make one with: ffmpeg -ss 1 -i demo.mp4 -frames:v 1 -q:v 3 frame.jpg) → also frameUpload.url

# 2. Upload exactly that file (the URL works for 1 hour and is signed for exactly sizeBytes:
#    a different size is refused, and complete answers size_mismatch). curl -T sets Content-Length itself.
curl -T demo.mp4 -H 'Content-Type: video/mp4' '<upload.url>'
#    and the frame, if you asked for one:
curl -T frame.jpg -H 'Content-Type: image/jpeg' '<frameUpload.url>'

# 3. Complete: SeaMeet checks the file and its length, then the link plays
curl -s -X POST '<complete.url>' -H 'X-Manage-Token: <manageToken>'

# Views, any time later
curl -s https://api.seameet.ai/functions/v1/video-messages/<id> -H 'X-Manage-Token: <manageToken>'
```

The full agent guide: `curl https://api.seameet.ai/functions/v1/video-messages/guide`.

**Signed in** — in Claude or ChatGPT, the [hosted connector](#hosted-connector-no-install) has `seameet_create_video_message` (returns the `curl -T` command to run; the file must be exactly the `sizeBytes` you declared, and a frame needs `frameSizeBytes`), `seameet_complete_video_message`, `seameet_get_video_message`, `seameet_delete_video_message` and `seameet_video_message_guide`. With an API key (`X-Api-Key`, created at [app.seameet.ai/account](https://app.seameet.ai/account) with "Allow writes" and "Allow no-sign-in video links") the REST calls above use your plan's limits, and `seameet_send_video_file` sends from your account when that key is set as `SEAMEET_API_KEY`.

**Who watched.** Without an account you see how many people opened the link. In a free SeaMeet account you get an email each time someone opens it; with Sync Pro the email and `seameet_get_video_message` also say who watched and for how long. Your own views and agent or headless views are not counted, so never open the link yourself to check.

**Claiming.** A message sent without an account comes with `claimUrl`. Open it and sign in (or sign up, free) to keep the video in your SeaMeet account and start getting view emails. Free accounts keep recordings 30 days; Sync Pro keeps them.

**Limits without an account:** 5 minutes, 500 MB, the link works 7 days, 3 messages a day per network. H.264, VP8, VP9 or AV1 video in MP4, MOV or WebM; HEVC is refused with the `ffmpeg` command that converts it. Signed in: 30 minutes on Free, 180 on Sync Pro.

## The MCP server

`npx -y @seameet/mcp` with no arguments is an MCP server (stdio) for Claude Code, Claude Desktop, Codex, Antigravity, Cursor, OpenCode, GitHub Copilot CLI, Windsurf and any MCP client. Besides video messages, it lets agents **record, transcribe, and mine your meetings**, and picks the richest backend available:

- **Desktop mode**: when the SeaMeet desktop app is **running**, agents get the full recorder toolset (start/stop recordings, screenshots, live transcript, AI artifacts, search). No auth; nothing leaves your machine.
- **Cloud mode**: when the app isn't there, agents read your **synced library** (recordings, transcripts, summaries), **upload a local audio/video file to be transcribed**, and manage webhooks over the network. Authorized by logging into the web app (**no key copy/paste**; works on a headless terminal).

`tools/list` returns the superset of whatever's available; call **`seameet_status`** any time to see the current mode(s).

### What you can do

**🎙️ Record & capture** *(desktop mode)*
- Start a recording — microphone, screen, or screen + system audio — `seameet_start_recording`
- Stop — `seameet_stop_recording` · pause/resume audio-only — `seameet_pause_recording` / `seameet_resume_recording`
- Check recording status — `seameet_recording_status` · read the **live transcript** mid-recording — `seameet_get_live_transcript`
- Take a screenshot through SeaMeet — `seameet_take_screenshot`

**📚 Work with recordings** *(desktop = local files · cloud = synced library)*
- List recordings & screenshots — `seameet_list_recordings` · browse files in the save directory — `seameet_list_files` · app settings — `seameet_get_settings`
- Read generated **artifacts** (summary, transcript, SRT, chapters, action items, key decisions, screenshot OCR/description) — `seameet_get_artifact`
- **Search** across artifact text — `seameet_search_text`
- Fetch a recording's asset-bundle manifest — `seameet_get_asset_bundle`
- **Posters** — read a recording's one-page illustrated summary image: its status and short-lived image links — `seameet_get_poster` *(read-only; making a poster stays in the SeaMeet app; needs a signed-in desktop app, a recording in your cloud library, and a desktop app version that has posters)*
- Rename a file — `seameet_rename_file` · save a new artifact — `seameet_save_artifact` · **regenerate a summary** from a template — `seameet_regenerate_summary` · list templates — `seameet_list_templates`

**☁️ Cloud library** *(cloud mode)*
- List recent synced recordings, including files you transcribed on [app.seameet.ai](https://app.seameet.ai/transcribe) — `seameet_list_recent_recordings` · fetch the summary, the speaker-labeled transcript (paged for long recordings) and chapters, plus action items and key decisions where the summary produced them; the transcript also comes as the same **SRT or VTT** file app.seameet.ai downloads, and your own notes on the recording come as `section: "notes"` — `seameet_get_recording` · one section (summary, action items, decisions, chapters) of up to 10 recordings at once — `seameet_get_recordings`
- **Transcribe a file from this computer** — upload a local audio or video file (mp3, m4a, mp4, mov, wav, flac, ogg, oga, opus, webm, aac, amr, spx; up to 512 MB and 5 hours) and start a speaker-labeled transcription; it returns an `assetId` right away and tells the agent when to poll `seameet_get_recording` — `seameet_transcribe_file` *(runs in this local client, so it works in Claude Code, Codex, Cursor and Claude Desktop, but not from claude.ai on the web; uses your transcription allowance)*
- Get a temporary media **stream/download URL** — `seameet_get_media_url` · the text as one **Word document** (summary, action items, chapters, notes, transcript) — `seameet_get_meeting_doc_url`
- **Search** your recordings and the ones shared with you — `seameet_search_recordings` *(full snippets need Sync Pro)*
- **Meeting Memory** — find people, organizations and topics — `seameet_search_memory` · read a Memory page with the meetings it cites — `seameet_get_memory_page`
- **Correct Meeting Memory** — merge two pages, rename one or hide one, now and for future meetings — `seameet_merge_memory_entities` · `seameet_rename_memory_entity` · `seameet_hide_memory_entity` · see those rules and undo one — `seameet_list_memory_rules` · `seameet_remove_memory_rule`
- **Catch up** across 2–5 related recordings, oldest first, with citations — `seameet_whats_changed`
- Rename speakers — `seameet_rename_speakers` · regenerate a recording's summary — `seameet_regenerate_recording_summary` · rename a recording — `seameet_rename_recording` · transcribe a recording again from its audio — `seameet_transcribe_recording`
- Move up to 20 recordings to the **Trash** (restorable for 30 days) — `seameet_trash_recordings` · restore them — `seameet_restore_recordings` · list the Trash — `seameet_list_recent_recordings` with `trashed: true` *(deleting forever stays on app.seameet.ai)*
- Check storage usage — `seameet_get_usage` · how to record with the desktop app — `seameet_desktop_recording_help`
- Manage outbound **webhooks** (signed deliveries on `recording.synced` and `ai.ready`, plus `memory.updated` and `video_message.viewed` if you ask for them; creating one needs Sync Pro) — `seameet_create_webhook` · `seameet_list_webhooks` · `seameet_update_webhook` · `seameet_delete_webhook` · send your endpoint a signed sample `memory.updated` event — `seameet_test_webhook`

**🎬 Video messages** *(any mode; no account needed)*
- Send a video file from this computer as a link anyone can watch without signing in — `seameet_send_video_file` · how many opened it — `seameet_video_message_views` *(both run in this local client)*
- For a video message in your SeaMeet account *(cloud mode)*: read its link — `seameet_get_video_link` · turn it on, off or reset it — `seameet_share_recording` · who watched, for one or up to 100 — `seameet_get_recording_views` / `seameet_get_recordings_views`

**🔌 Connection** *(any mode)*
- Which modes are connected — `seameet_status` · disconnect cloud / switch accounts — `seameet_logout`

That's **18 desktop tools + 36 cloud tools** (fetched live, so new releases appear automatically), plus 5 tools that run in this client (`seameet_status`, `seameet_logout`, `seameet_transcribe_file`, `seameet_send_video_file`, `seameet_video_message_views`). A tool the current backend can't serve returns a clear, structured error instead of failing silently.

## Hosted connector (no install)

SeaMeet also runs a hosted MCP server at **`https://mcp.seameet.ai/mcp`**. Add it to Claude or ChatGPT as a connector and sign in with your SeaMeet account (OAuth): no Node.js, no `npx`, no API key to copy. Any verified SeaMeet account works, Free included; Sync Pro unlocks full search snippets, full Meeting Memory pages, and webhooks.

**Which one should I use?**

| | Hosted connector | `@seameet/mcp` (this package) |
|---|---|---|
| Install | none, add a URL | `npx -y @seameet/mcp` |
| Works in | Claude (web, desktop, mobile), ChatGPT (web, desktop), Claude Code, any client that speaks remote MCP with OAuth | Claude Code, Claude Desktop, Codex, Cursor, Antigravity, OpenCode, Copilot CLI, any stdio MCP client |
| Your cloud library (recordings, transcripts, search, Memory, webhooks) | ✓ 36 tools | ✓ the same 36, relayed |
| Record, screenshot, live transcript from the desktop app | — | ✓ 18 desktop tools |
| Transcribe a file on this computer | — | ✓ `seameet_transcribe_file` |
| Send a video file as a video message | ✓ create + `curl -T` (needs a shell) | ✓ `seameet_send_video_file`, no account needed |

In short: chat apps and cloud-only use → the hosted connector. A coding agent on the same machine as the SeaMeet desktop app, or uploading local files → this package.

**Add it:**

- **Claude on the web** — open [claude.ai/new#customize/connectors/yours](https://claude.ai/new#customize/connectors/yours) (or **Settings → Connectors**) → **Add custom connector** → name `SeaMeet`, URL `https://mcp.seameet.ai/mcp` → **Add** → **Connect** → sign in on app.seameet.ai → **Allow**. A connector added on claude.ai also shows up in the Claude desktop and mobile apps.
- **Claude desktop app** — **Settings → Connectors → Add custom connector**, same URL, same sign-in.
- **ChatGPT on the web** — open [chatgpt.com/plugins](https://chatgpt.com/plugins) → add an MCP server with the URL above → **Authenticate** → sign in → **Allow**.
- **ChatGPT desktop app** — **Plugins → MCP** → add a server, transport **Streamable HTTP**, the URL above, token/header fields left empty → **Authenticate** (no restart needed). Your browser opens app.seameet.ai/connect → sign in → **Allow**. The consent page notes that this app finishes signing in on your own computer (a local `127.0.0.1` address); that is expected for desktop apps.
- **Claude Code** — `claude mcp add --transport http seameet https://mcp.seameet.ai/mcp`, then run `/mcp` to sign in. (Should work; not yet verified end to end.)

Claude and ChatGPT ask for read and write access; tick **Read-only** on the consent page to grant read access only. Making a video message viewable without sign-in is a separate box that is off by default. Read-only tools carry `readOnlyHint`, so clients that honor it can tell them apart from the write tools.

**Hosted tools (36):**

| Tool | Access | What it does |
|---|---|---|
| `seameet_list_recent_recordings` | read | Your synced recordings, newest first, each with the date it was made; `trashed: true` lists the Trash |
| `seameet_get_recording` | read | A recording's summary, transcript (also as SRT or VTT), your notes, chapters and more |
| `seameet_get_recordings` | read | One section of up to 10 recordings at once, e.g. this week's action items |
| `seameet_search_recordings` | read | Full-text search over your recordings and the ones shared with you (snippets need Sync Pro) |
| `seameet_whats_changed` | read | Catch up across 2–5 related recordings, oldest first, with citations |
| `seameet_get_media_url` | read | A temporary stream/download link for a recording |
| `seameet_get_meeting_doc_url` | read | A temporary link to the recording's text as one Word document |
| `seameet_get_usage` | read | Storage used versus your quota |
| `seameet_desktop_recording_help` | read | How to record with the SeaMeet desktop app |
| `seameet_rename_recording` | write | Rename a recording |
| `seameet_rename_speakers` | write | Rename the speakers in a transcript |
| `seameet_regenerate_recording_summary` | write | Regenerate a recording's summary |
| `seameet_transcribe_recording` | write | Transcribe a recording again from its audio, then redo its summary |
| `seameet_trash_recordings` | write | Move up to 20 recordings to the Trash, restorable for 30 days (Sync Pro) |
| `seameet_restore_recordings` | write | Restore recordings from the Trash |
| `seameet_search_memory` | read | Find people, organizations and topics in Meeting Memory |
| `seameet_get_memory_page` | read | A Meeting Memory page with the meetings it cites |
| `seameet_list_memory_rules` | read | The merges, renames and hides on your Meeting Memory |
| `seameet_merge_memory_entities` | write | Merge two Meeting Memory pages about the same person, organization or topic |
| `seameet_rename_memory_entity` | write | Change the name a Meeting Memory page is shown under |
| `seameet_hide_memory_entity` | write | Hide a page from Meeting Memory |
| `seameet_remove_memory_rule` | write | Undo a merge, rename or hide |
| `seameet_video_message_guide` | read | How an agent sends a video file as a link; no sign-in needed |
| `seameet_create_video_message` | write + link | Start sending a video file: returns the `curl` upload command and the link |
| `seameet_complete_video_message` | write + link | Finish after the upload; a very large file answers `processing` first |
| `seameet_get_video_message` | read | A sent video message: its status, link and who watched |
| `seameet_delete_video_message` | write + link | Delete a sent video message; its link stops working at once |
| `seameet_get_video_link` | read | A video message's link and its settings, without changing them |
| `seameet_share_recording` | write + link | Turn a video message's no-sign-in link on or off, or make a new one |
| `seameet_get_recording_views` | read | Who watched a video message (each viewer needs Sync Pro) |
| `seameet_get_recordings_views` | read | The same counts for up to 100 recordings at once |
| `seameet_list_webhooks` | read | Your webhooks, their delivery health and signing secret |
| `seameet_test_webhook` | read | Send your `memory.updated` endpoint a signed sample event and see what it answered (Sync Pro) |
| `seameet_create_webhook` | write | Create a webhook (Sync Pro) |
| `seameet_update_webhook` | write | Change a webhook or turn it back on |
| `seameet_delete_webhook` | write | Delete a webhook |

`write + link` needs write access and the separate permission to share video messages without sign-in (`share:public`).

**Disconnect:** open [app.seameet.ai/connectors](https://app.seameet.ai/connectors) (profile menu → **Connect with Claude/ChatGPT**), click **Disconnect** next to the app, then remove the connector in the app.

## Install

**Every client runs the same command — `npx -y @seameet/mcp` — only the config format differs.** Full per-tool recipes: **[INSTALL.md](INSTALL.md)** (mirrored at [app.seameet.ai/mcp/install.md](https://app.seameet.ai/mcp/install.md)).

**Let your agent do it** — already inside a coding agent? Paste:

> Install the SeaMeet MCP server — fetch
> `https://raw.githubusercontent.com/seameet-ai/seameet-mcp/main/INSTALL.md`, apply the section for
> whichever tool you're running in, and tell me how to reload.

**Or pick your tool:**

| Tool | Fastest install |
|---|---|
| **Claude Code** | `claude mcp add seameet -- npx -y @seameet/mcp` |
| **Codex CLI / IDE** | `codex mcp add seameet -- npx -y @seameet/mcp` |
| **GitHub Copilot CLI** | `copilot mcp add seameet -- npx -y @seameet/mcp` |
| **Cursor** | [Add to Cursor](cursor://anysphere.cursor-deeplink/mcp/install?name=seameet&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIkBzZWFtZWV0L21jcCJdfQ==) (one-click) |
| **Claude Desktop** | one-click `.mcpb` bundle — see [below](#claude-desktop-one-click-bundle) |
| **Antigravity** · **OpenCode** · **anything else** | see [INSTALL.md](INSTALL.md) |

The generic block, accepted by most MCP clients:

```json
{
  "mcpServers": {
    "seameet": { "command": "npx", "args": ["-y", "@seameet/mcp"] }
  }
}
```

### Requirements
- **Node.js ≥ 18.**
- For desktop mode: the [SeaMeet desktop app](https://seameet.ai/download/) installed and **running** — `brew install --cask seameet-ai/tap/seameet` (macOS) or `winget install seameet` (Windows). Needs **v3.2.0+**; an older running app reports `app_outdated`.
- Cloud mode is opt-in and needs no app — the first cloud tool call starts a one-time authorization (below).

### Cloud authorization (one-time, no key copy/paste)
Cloud mode never activates unless you provide `SEAMEET_API_KEY` or complete the device flow. On the first cloud tool call with no key, the agent shows a short code + `https://app.seameet.ai/link`; you open it (signed in), click **Authorize**, and a read+write key is minted and cached at `~/.seameet/credentials.json`. Silent thereafter; revoke any time under **API keys** on your account. To disconnect or switch accounts, call `seameet_logout` (or `rm ~/.seameet/credentials.json`).

### Transcribing large files
`seameet_transcribe_file` uploads in 8 MB parts and sends stage notifications (`notifications/progress`: reading the file, checking your allowance, each part starting and finishing, finishing the upload, starting transcription), at most one per second. Hosts that reset their tool timeout on progress keep waiting while parts move, but a stalled transfer sends nothing, and hosts that don't reset on progress may cut off a long upload either way: in Claude Code, raise the tool timeout for big files, e.g. `MCP_TOOL_TIMEOUT=600000 claude` (10 minutes). Transcription itself runs in the cloud after the tool returns, so only the upload counts.

The file is opened once, before anything is sent, and every part is read from that open file. If it is rewritten, grows, or is replaced at its path during the upload, the upload is stopped with `file_changed` rather than sending a mix of old and new bytes. A recording whose header says it is longer than 5 hours is refused before anything is sent.

### Claude Desktop one-click bundle
`manifest.json` is an [MCPB](https://github.com/anthropics/mcpb) bundle manifest, so the server ships as a one-click Claude Desktop extension:

```bash
npm install && npm run build:mcpb   # → dist/seameet.mcpb
```

Install via **Settings → Extensions → Advanced → Install extension…** and pick `dist/seameet.mcpb`. Claude Desktop runs it with its own Node.js — no terminal needed. (The desktop app still needs to be installed + running for desktop mode.)

### Claude Code plugin (adds a `/seameet` skill)
This repo doubles as a [Claude Code plugin marketplace](https://code.claude.com/docs/en/plugin-marketplaces). The plugin registers the MCP server **and** a `/seameet` skill that teaches the core workflows (record + transcribe, capture a bug report, mine meetings for action items):

```bash
claude plugin marketplace add seameet-ai/seameet-mcp
claude plugin install seameet@seameet
```

## Try it

Just ask in plain language — the agent picks the right tool (and the right backend). A few starters:

> Record my screen for 2 minutes, then give me the transcript.

> What were the action items from my last meeting?

> Take a screenshot and describe what's on it.

> Transcribe ~/Downloads/interview.m4a

<details>
<summary><b>Desktop mode</b> — a full recording session (app running)</summary>

- "What are my SeaMeet settings — where does it save recordings?"
- "List my summary templates."
- "List my local recordings." · "List the files in my SeaMeet save folder."
- "What's my current recording status?"
- "Start recording my microphone." *(or: "record my whole screen")*
- "Check the recording status now."
- "Show me the live transcript so far."
- "Pause the recording." · "Resume it."
- "Take a screenshot."
- "Stop the recording."
- "List my recordings again — the new one should be on top."
- "Give me the summary and transcript of that recording."
- "Regenerate its summary using one of my templates."
- "Search my recordings for the word '<keyword>'."
- "Rename that recording to 'MCP dual-mode test'."
- "Get the full asset bundle for it."
- "Save this text as a note/artifact on that recording: <text>."

</details>

<details>
<summary><b>Cloud mode</b> — your synced library (no app needed)</summary>

- "List my 5 most recent SeaMeet recordings." · "What did I record in the last 7 days?"
- "Give me the summary of the top recording."
- "Now show its action items and key decisions."
- "Pull the full speaker-labeled transcript for it, and its chapters."
- "Get me a download/stream link for that recording's media."
- "Search my meetings for 'pricing'." · "What does Meeting Memory know about Acme?"
- "What changed across my last three standups?"
- "Transcribe ~/Downloads/interview.m4a" *(uploads it, then checks back until the transcript is ready)*
- "How much SeaMeet storage am I using versus my quota?"
- "Create a webhook to `https://webhook.site/<your-id>` that fires when AI results are ready."
- "List my webhooks with their delivery health and signing secret."
- "Update that webhook to also fire on `recording.synced`."
- "Delete that webhook."
- "What's my SeaMeet connection status?"
- "Disconnect my SeaMeet cloud account." *(forgets the cached key; the next cloud call re-authorizes)*

</details>

## How it works

A thin stdio↔HTTP proxy. The SeaMeet desktop app hosts a localhost-only bridge (`127.0.0.1:3741`, fallbacks 3742/3743) authenticated with a per-launch random secret; on startup it writes credentials to `$TMPDIR/seameet-mcp-bridge-<username>.json` (mode 0600), which this server reads and proxies (`tools/list` → `GET /mcp-bridge/tools`, `tools/call` → `POST /mcp-bridge/call-tool`). Nothing leaves your machine in desktop mode. Cloud mode talks to the hosted SeaMeet worker (the same server as the [hosted connector](#hosted-connector-no-install)) over HTTPS with your minted key. Every request to SeaMeet's cloud carries `User-Agent: seameet-mcp/<version>`.

Full tool reference (for LLMs): [seameet.ai/llms.txt](https://seameet.ai/llms.txt) — also served locally at `http://localhost:3741/llms.txt` while the app runs.

### Errors are machine-readable

Tool failures return structured JSON your agent can branch on:

```json
{ "success": false, "error": { "code": "app_not_running", "tool": "seameet_start_recording",
  "message": "The SeaMeet desktop app is not running.",
  "install": { "macos": "brew install --cask seameet-ai/tap/seameet", "windows": "winget install seameet" },
  "hint": "Ask the user to install and launch it, then retry." } }
```

| Code | Meaning |
|---|---|
| `app_not_running` | Desktop app is closed — launch it (payload carries `install` commands + `downloadUrl`) |
| `app_outdated` | App is running but too old — **update** to `requiredVersion` (don't reinstall the same build) |
| `auth_required` | Cloud tool needs authorization — the payload has a `user_code` + the `/link` URL |
| `insufficient_scope` | The API key is read-only — authorize a read+write key |
| `unsupported_type` / `too_large` / `empty_file` | `seameet_transcribe_file` refused the file before uploading anything (a known length over 5 hours is `session_too_long`, also before uploading) |
| `rate_limited` | `seameet_send_video_file`: today's sends without an account from this network are used up — pass on `tellTheUser` |
| `too_long` / `unsupported_format` / `upload_failed` (video) | `seameet_send_video_file`: the file was refused or the upload stopped — the `hint` (and `fix`) says what to run |
| `file_changed` | The file changed during the upload; the upload was stopped — call again once the file is finished being written |
| `insufficient_allowance` / `free_exhausted` / `import_cap_reached` / `daily_import_limit` / `queue_full` / `session_too_long` | Not enough transcription allowance or room right now — the `hint` says what to tell the user |
| `not_entitled` | This account can't transcribe files — check the plan at app.seameet.ai |
| `disabled` | Transcription is turned off for this account — contact support |
| `upload_failed` | The upload stopped; `step` says where (`upsert-asset`, `create`, `part <n>`, `complete`) and the partial upload is aborted (the asset entry may remain in your library). `cleanup: "failed"` means the abort itself failed; SeaMeet clears stale partial uploads on its own |
| `upload_unknown` | The upload was sent but its completion wasn't confirmed (network drop at `complete`) — open `webUrl` to check before uploading again |
| `service_unavailable` | SeaMeet is briefly unavailable — retry in a minute. During the upload `step` says where it stopped; once the upload completed, the payload carries `webUrl` to start transcription there |
| `job_start_failed` | The file is in the library (`assetId`, `webUrl`) but transcription could not start — open `webUrl` to start it; don't re-run the tool, which would upload a duplicate |
| `upload_incomplete` | SeaMeet was still finishing the upload after one retry — open `webUrl` in a minute to start transcription |
| `cancelled` | The host cancelled the call before the transcription request was sent; the partial upload is aborted and no transcription starts |
| `outcome_unknown` | The transcription request was sent but no answer came back (cancel, timeout or network drop) — it may have started, so check `asset.transcriptionJob` with `seameet_get_recording` before doing anything else |
| `app_not_ready` | App is starting up — retry in a few seconds |
| `invalid_request` | A required parameter is missing/invalid — re-check the tool schema |
| `path_forbidden` | `filePath` must be inside the SeaMeet save directory |
| `not_found` | File or artifact doesn't exist — discover it with a list/search tool first |
| `timeout` | App didn't respond in time — check status, retry once |
| `unknown_tool` | Includes `did_you_mean` suggestions |

### Configuration (rarely needed)

| Env var | Purpose |
|---|---|
| `SEAMEET_API_KEY` | Cloud API key (`smk_…`) — skips the device authorization flow |
| `SEAMEET_MCP_CREDENTIALS_FILE` | Explicit path to the desktop-bridge credentials file |
| `SEAMEET_BRIDGE_PORT` + `SEAMEET_BRIDGE_SECRET` | Bypass the bridge credentials file entirely |
| `SEAMEET_CLOUD_CREDENTIALS_FILE` | Where the minted cloud key is cached (default `~/.seameet/credentials.json`) |
| `SEAMEET_REMOTE_URL` / `SEAMEET_DEVICE_URL` | Override the cloud endpoints (default: production) |
| `SEAMEET_SUPABASE_URL` / `SEAMEET_SUPABASE_ANON_KEY` / `SEAMEET_STT_PROXY_URL` / `SEAMEET_WEB_URL` | Override the endpoints `seameet_transcribe_file` uploads to and links (default: production) |
| `SEAMEET_VIDEO_MESSAGES_API` | The video-messages API `seameet_send_video_file` calls (default `https://api.seameet.ai/functions/v1/video-messages`) |
| `SEAMEET_VIDEO_MESSAGES_FILE` | Where sent video messages (and the manage tokens of no-account sends) are kept (default `~/.config/seameet-mcp/video-messages.json`, `%APPDATA%\seameet-mcp\video-messages.json` on Windows; mode 0600) |

## Development

```bash
npm install
npm test             # wrapper tests (fake bridge + fake cloud), upload tests (mocked fetch + temp files), video-message and CLI tests (fake API)
npm run build:mcpb   # validate manifest.json + pack the Claude Desktop extension
```

Releasing is automated — see [PUBLISHING.md](PUBLISHING.md).

## Legal

- Terms: https://seameet.ai/en/terms/
- Privacy: https://seameet.ai/en/privacy/

## License

MIT © [SeaMeet.ai](https://seameet.ai)
