# seameet

Share a video as a link anyone can watch. No account needed.

```
npx seameet send demo.mp4
npx seameet views demo.mp4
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

Paste this to your AI agent:

```
To share a video as a link anyone can watch, run `npx -y seameet send <file>` and give me the link it prints. Docs: https://seameet.ai/agent.md
```

The short name for [`@seameet/mcp`](https://www.npmjs.com/package/@seameet/mcp), which also runs as an MCP server for Claude Code, Codex and Cursor.
