# Messages between the CLI and the app

Everything here travels inside `encrypted_message` as `{ "_event": name, "_data": payload }`, except `attention`, which is plain and empty.

`sessionKey` is the ID the phone opened the session with. `claudeSessionId` is Claude's own ID. Terminal and background sessions use Claude's ID for both.

## Phone to CLI

| Event | Payload |
|---|---|
| `claude_resume_session` | `sessionKey`, `terminalSessionId`, `directory`, `dangerouslySkipPermissions?`, `worktree?` |
| `user_message` | `sessionKey`, `message`, `directory?` (starts a new session), `worktree?`, `attachments?: [{ mediaType, data }]` |
| `permission_response` | `promptId`, `sessionKey`, `decision: allow \| deny`, `reason?`, `answers?: { question: label }` |
| `permission_rules_sync` | `rules: [{ tool, action: allow \| ask, patterns? }]` |
| `session_settings_update` | `sessionKey`, `model?`, `permissionMode?: default \| acceptEdits \| plan` |
| `claude_abort` | `sessionKey` |
| `claude_rewind` | `sessionKey`, `messageId` (ID of a user transcript entry) |
| `session_release` | `sessionKey` |

Images: up to 4, 3 MB in total, JPEG, PNG, WebP or GIF, base64.

## CLI to phone

| Event | Payload |
|---|---|
| `claude_agents` | `agents: [{ sessionKey, claudeSessionId?, directory, name?, kind: phone \| terminal \| background, status: needs_you \| working \| idle \| done }]`. The full list for this machine, sent on change. |
| `claude_session_options` | `sessionKey`, `models`, `commands`, `model?`, `permissionMode` |
| `permission_prompt` | `promptId`, `sessionKey`, `toolName`, `toolInput`, `timestamp` |
| `pending_permissions_sync` | `sessionKey`, `prompts`. The full list for that session; an empty list clears it. |
| `claude_message` | `message: { id, content, partial }`. `content` is the whole text so far. `id` matches `messageId` on the transcript entry that replaces it. |
| `thinking_content` | `thinkingId`, `content`, `partial`. Partials are chunks to append. |
| `token_usage` | `usage`. Marks the end of a turn. |
| `claude_session_event` | `event: { type: ready \| rewound \| error, message? }` |
| `attention` | Empty. The relay turns it into a push that says only "Claude needs you". |
