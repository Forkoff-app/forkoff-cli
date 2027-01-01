# Changelog

All notable changes to the forkoff CLI are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com); versions follow [SemVer](https://semver.org).
Each release is tagged `v<version>` in git and published to npm.

## [Unreleased]

### Added
- Replies stream to the phone as Claude writes them (needs the matching app update; older apps keep using transcripts).
- Stop a running turn from the phone and keep the session usable.
- Claude's own questions reach the phone and can be answered there.
- Answer approvals and questions from any Claude terminal or background session on the phone. Turn it on with `forkoff tools --install-hooks`. The terminal prompt still works, and the first answer wins.
- A live list of every session on the machine and whether it needs you.
- Choose the model and permission mode, see slash commands, attach images, start in a separate worktree, and undo the files a message changed.
- A push alert when Claude needs you and the app is closed. It never says what Claude asked.
- Approvals Claude has withdrawn disappear from the phone.
- End-to-end harness: the real CLI, a simulated phone with real encryption, and a scripted or live Claude.

### Changed
- One Claude process per session instead of a restart for every message. Idle sessions close after 10 minutes and resume on the next message.
- Approvals stay open when the phone disconnects and are sent again when it returns. They were denied before.
- Permission requests go through Claude's own protocol instead of hooks and temporary files.

### Fixed
- Sessions started from the phone keep API key, Bedrock, Google Cloud and proxy settings.
- Approvals from different sessions no longer mix when the phone reconnects.
- The machine reconnects to the relay with its current token after pairing.
- Session folders come from Claude's own records, so names with dots or hyphens and worktrees are correct.
- Reopening a phone-started session under its Claude ID no longer starts a second process.
- Messages sent just after the computer reconnects to the relay are no longer lost.
- `forkoff pair` reports success only after the phone has confirmed the whole code.
- When the phone unpairs this computer, the CLI says so and stops, instead of waiting forever.
- `forkoff pair` stops and says so when its code has expired.
- "Don't ask again" works for PowerShell commands that are exactly the same.
- Transcript lines read while Claude was still writing them reach the phone.
- A cut-off terminal approval request no longer stops the CLI.

### Security
- Local mode (`--local`) now requires the pairing code. Before, anyone on the same network could connect and run commands. Phones paired locally with 1.x must pair again.
- Commands are accepted only when encrypted.
- Five wrong pairing codes disable the code.
- Pairing codes now include a secret the relay never sees. Phone and computer use it to prove who they are, so a dishonest relay cannot pose as either. Pairing needs the 2.0 app and relay; phones that are already paired keep working.
- Malformed messages no longer crash the CLI.
- Claude is started only from the `PATH`. A file named `claude` in a project folder could run instead on Windows.
- Encryption keys are no longer saved to disk. After a restart, recorded messages could be replayed. Keys saved by 1.x are deleted.
- A remembered command asks again when Claude wants to run it outside the sandbox, and starting on a plan always asks first.
- `forkoff disconnect`, or unpairing on the phone, also forgets the phone's key.
- Updated dependencies with known vulnerabilities.
- Shell auto-approve patterns no longer match chained commands such as `npm test && rm -rf ~`.
- Tools in sessions nobody took over are no longer approved automatically.

### Removed
- The 1.x hooks, which Claude Code did not accept. Old ones are cleaned up automatically.

## [1.2.0] - 2026-09-10

### Added
- `forkoff remote` command group — route Claude Code through a self-hosted gateway so a laptop can use a Claude account stored on your own server, with the full local terminal experience:
  - `remote login [--url] [--username] [--password]` — authenticate against the gateway, store a revocable device key in the OS keychain
  - `remote signup [--url] [--username] [--password] [--code]` — create a gateway account with an invite code
  - `remote start [--minimal]` — inject `ANTHROPIC_BASE_URL`/`ANTHROPIC_AUTH_TOKEN` into `~/.claude/settings.json` (atomic write, one-time backup, prior values snapshotted) so every new claude session routes through the gateway
  - `remote stop` — restore the exact previous settings
  - `remote status` — state reconciliation plus live gateway health
  - `remote logout` — stop, delete the stored key, clear login state
- `forkoff config --reset` now refuses while remote mode is active so Claude settings can always be restored.

## [1.1.6] - 2026-08-30

### Changed
- SEO: optimized npm description and keywords for discoverability.

## [1.1.5] and earlier
Pre-changelog history; see git log.
