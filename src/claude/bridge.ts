import { claudeSessionDetector } from '../tools';
import { transcriptStreamer } from '../transcript-streamer';
import { UsageTracker } from '../usage-tracker';
import { wsClient } from '../websocket';
import config from '../config';
import { toContent } from './attachments';
import { inbox } from './inbox';
import { claudeManager } from './manager';
import { TerminalPrompts } from './terminal-prompts';
import { PermissionMode, PermissionPrompt } from './types';

const TRANSCRIPT_RETRIES = 5;
const TRANSCRIPT_RETRY_MS = 1_000;
const PERMISSION_MODES: PermissionMode[] = ['default', 'acceptEdits', 'plan'];

let terminalPrompts: TerminalPrompts | null = null;

export function connectClaude(usageTracker: UsageTracker): void {
  forwardToMobile(usageTracker);
  acceptFromMobile(usageTracker);
  void listenToTerminals();
}

export function resendPendingPrompts(): void {
  const pending = [...claudeManager.pendingPrompts(), ...(terminalPrompts?.pendingPrompts() ?? [])];
  pending.forEach(({ id, prompts }) => sendPromptList(id, prompts));
}

export async function sendToSession(id: string, message: string, attachments?: unknown): Promise<void> {
  try {
    if (!await claudeManager.send(id, toContent(message, attachments))) throw new Error('Claude is not accepting input.');
  } catch (error) {
    reportError(id, error);
  }
}

function forwardToMobile(usageTracker: UsageTracker): void {
  claudeManager.on('claude_message', (data: any) => wsClient.sendClaudeMessage(data));
  claudeManager.on('tool_activity', (data: any) => wsClient.sendToolActivity(data));
  claudeManager.on('thinking_content', (data: any) => wsClient.sendThinkingContent(data));
  claudeManager.on('task_progress', (data: any) => wsClient.sendTaskProgress(data));
  claudeManager.on('permission_prompt', announcePrompt);
  claudeManager.on('permissions_changed', (data: any) => sendPromptList(data.terminalSessionId, data.prompts));
  claudeManager.on('session_options', (data: any) => wsClient.sendSecure('claude_session_options', data));
  claudeManager.on('status_changed', () => inbox.publish());

  claudeManager.on('token_usage', (data: any) => {
    usageTracker.recordUsage(data.usage.inputTokens, data.usage.outputTokens);
    wsClient.sendTokenUsage(data);
  });

  claudeManager.on('session_id_captured', (data: any) => followTranscript(data.terminalSessionId, data.sessionId));

  claudeManager.on('session_ended', (data: any) => {
    wsClient.sendToolStatusUpdate('claude_code', 'inactive');
    if (data.error) {
      wsClient.sendClaudeSessionEvent({
        sessionKey: data.terminalSessionId,
        event: { type: 'error', message: data.error },
      });
    }
    for (const sessionKey of new Set([data.claudeSessionId ?? data.terminalSessionId, data.terminalSessionId])) {
      wsClient.sendClaudeSessionUpdate({
        sessionKey,
        directory: data.directory,
        state: 'inactive',
        lastUsedAt: new Date().toISOString(),
      });
    }
  });
}

function acceptFromMobile(usageTracker: UsageTracker): void {
  wsClient.on('claude_start_session', (data: any) => {
    try {
      const session = claudeManager.open({
        id: data.terminalSessionId,
        directory: data.directory,
        unrestricted: !!data.dangerouslySkipPermissions,
      });
      claudeManager.prepare(data.terminalSessionId);
      usageTracker.recordSessionStart();
      announceReady(data.terminalSessionId, session.directory);
    } catch (error) {
      reportError(data.terminalSessionId, error);
    }
  });

  wsClient.on('claude_resume_session', (data: any) => {
    const known = claudeSessionDetector.getSessions().find((session) => session.sessionKey === data.sessionKey);
    const isNew = !known && !claudeManager.has(data.terminalSessionId);
    try {
      const session = claudeManager.open({
        id: data.terminalSessionId,
        directory: known?.directory || data.directory,
        claudeSessionId: known?.sessionKey,
        unrestricted: !!data.dangerouslySkipPermissions,
        worktree: !!data.worktree,
      });
      claudeManager.prepare(data.terminalSessionId);
      if (isNew) usageTracker.recordSessionStart();
      announceReady(data.terminalSessionId, session.directory);
      resendPendingPrompts();
    } catch (error) {
      reportError(data.terminalSessionId, error);
    }
  });

  wsClient.on('user_message', (data: any) => {
    const id = data.sessionKey;
    if (!id) return;
    try {
      if (!claudeManager.isControlled(id)) {
        if (!data.directory) throw new Error('You must take over this session before sending messages.');
        claudeManager.open({
          id,
          directory: data.directory,
          unrestricted: data.mode?.permissionMode === 'bypassPermissions',
          worktree: !!data.worktree,
        });
        usageTracker.recordSessionStart();
        sendActive(id, data.directory);
      }
      void sendToSession(id, data.message, data.attachments);
    } catch (error) {
      reportError(id, error);
    }
  });

  wsClient.on('permission_response', (data: any) => {
    const answer = { decision: data.decision === 'allow' ? 'allow' as const : 'deny' as const, reason: data.reason, answers: data.answers };
    if (claudeManager.respond(data.promptId, answer) || terminalPrompts?.respond(data.promptId, answer)) return;
    if (!data.sessionKey) return;
    const open = claudeManager.pendingPrompts().find(({ id }) => id === data.sessionKey)?.prompts;
    sendPromptList(data.sessionKey, open ?? terminalPrompts?.promptsFor(data.sessionKey) ?? []);
    reportError(data.sessionKey, new Error('Claude is no longer waiting for this approval.'));
  });
  wsClient.on('permission_rules_sync', (data: any) => claudeManager.updateRules(data.rules));
  wsClient.on('claude_abort', (data: any) => attempt(data.sessionKey, () => claudeManager.interrupt(data.sessionKey)));
  wsClient.on('session_settings_update', (data: any) => attempt(data.sessionKey, () => claudeManager.configure(data.sessionKey, {
    model: typeof data.model === 'string' ? data.model : undefined,
    permissionMode: PERMISSION_MODES.find((mode) => mode === data.permissionMode),
  })));
  wsClient.on('claude_rewind', (data: any) => attempt(data.sessionKey, async () => {
    await claudeManager.rewind(data.sessionKey, data.messageId);
    wsClient.sendClaudeSessionEvent({ sessionKey: data.sessionKey, event: { type: 'rewound' } });
  }));
  wsClient.on('session_release', (data: any) => claudeManager.release(data.sessionKey));
  wsClient.on('e2ee_established', () => {
    resendPendingPrompts();
    inbox.start();
  });
  wsClient.on('disconnected', () => inbox.stop());
}

async function listenToTerminals(): Promise<void> {
  if (!config.hookToken) return;
  const prompts = new TerminalPrompts(config.hookToken, (id) => claudeManager.has(id));
  prompts.on('prompt', (prompt: PermissionPrompt) => {
    announcePrompt(prompt);
    void inbox.refresh();
  });
  prompts.on('withdrawn', (sessionKey: string) => {
    sendPromptList(sessionKey, prompts.promptsFor(sessionKey));
    void inbox.refresh();
  });
  try {
    await prompts.start(config.hookPort);
    terminalPrompts = prompts;
  } catch (error) {
    console.error(`[Claude] Terminal approvals are unavailable: ${(error as Error).message}`);
  }
}

function announcePrompt(prompt: PermissionPrompt): void {
  wsClient.sendPermissionPrompt(prompt);
  wsClient.sendAttention();
}

function sendPromptList(id: string, prompts: PermissionPrompt[]): void {
  wsClient.sendPendingPermissionsSync({ terminalSessionId: id, sessionKey: id, prompts });
}

function attempt(sessionKey: string, action: () => Promise<void>): void {
  action().catch((error) => reportError(sessionKey, error));
}

function announceReady(id: string, directory: string): void {
  wsClient.sendToolStatusUpdate('claude_code', 'active');
  sendActive(id, directory);
  wsClient.sendTerminalCwd({ terminalSessionId: id, cwd: directory });
  wsClient.sendClaudeSessionEvent({ sessionKey: id, event: { type: 'ready' } });
}

function sendActive(sessionKey: string, directory: string): void {
  wsClient.sendClaudeSessionUpdate({ sessionKey, directory, state: 'active', lastUsedAt: new Date().toISOString() });
}

function reportError(sessionKey: string, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[Claude] ${message}`);
  wsClient.sendClaudeSessionEvent({ sessionKey, event: { type: 'error', message } });
}

function followTranscript(id: string, sessionId: string, attempt = 0): void {
  const transcriptPath = claudeSessionDetector.scanSessions().find((session) => session.sessionKey === sessionId)?.transcriptPath;
  if (transcriptPath) transcriptStreamer.subscribeToUpdates(id, transcriptPath);
  else if (attempt < TRANSCRIPT_RETRIES) setTimeout(() => followTranscript(id, sessionId, attempt + 1), TRANSCRIPT_RETRY_MS);
}
