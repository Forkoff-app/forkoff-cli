# Messages between the CLI and the app

Everything here travels inside `encrypted_message` as `{ "_event": name, "_data": payload }`, except `attention`, which is plain and empty.

`sessionKey` is the ID the phone opened the session with. `claudeSessionId` is Claude's own ID. Terminal and background sessions use Claude's ID for both.

## Pairing

The QR code holds `forkoff://pair/<code>?secret=<secret>`, plus `&relay=<url>` in local mode. The code for typing is `<code>-<secret>`, with the secret in groups of four, for example `A1B2C3D4-ABCD-EFGH-IJKL-MNOP`. Remove the dashes from the secret and use upper case.

The phone sends only the 8-character code in `pair_device`. **The secret must never leave the phone.** The relay could read messages if it knew it.

`encrypted_key_exchange_init` and `encrypted_key_exchange_ack` carry `pairingProof` while pairing:

```
base64(HMAC-SHA256(secret, JSON.stringify(["forkoff-pair-v1", senderDeviceId, recipientDeviceId, identityPublicKey, ephemeralPublicKey])))
```

All values belong to the sender, except `recipientDeviceId`. The HMAC key is the secret as UTF-8 text.

Example: secret `ABCDEFGHIJKLMNOP` with `computer`, `phone`, `identity`, `ephemeral` gives `EMKZ47ChoAvi83PtnDSGsMfnXsQDpUZ7AOREmBw2Mwg=`.

Each side accepts the other only if its identity key is already saved, or the proof is valid. A valid proof saves the key and replaces an older one. Otherwise the exchange is refused. The phone keeps the secret until it pairs again, because its first reply can get lost.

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
