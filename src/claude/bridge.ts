import { claudeSessionDetector } from '../tools';
import { transcriptStreamer } from '../transcript-streamer';
import { UsageTracker } from '../usage-tracker';
import { wsClient } from '../websocket';
import { claudeManager } from './manager';
import { PermissionPrompt } from './session';

const TRANSCRIPT_RETRIES = 5;
const TRANSCRIPT_RETRY_MS = 1_000;

export function connectClaude(usageTracker: UsageTracker): void {
  forwardToMobile(usageTracker);
  acceptFromMobile(usageTracker);
}

export function resendPendingPrompts(): void {
  for (const { id, prompts } of claudeManager.pendingPrompts()) {
    wsClient.sendPendingPermissionsSync({ terminalSessionId: id, sessionKey: id, prompts });
  }
}

export async function sendToSession(id: string, message: string): Promise<void> {
  try {
    if (!await claudeManager.send(id, message)) throw new Error('Claude is not accepting input.');
  } catch (error) {
    reportError(id, error);
  }
}

function forwardToMobile(usageTracker: UsageTracker): void {
  claudeManager.on('claude_message', (data: any) => wsClient.sendClaudeMessage(data));
  claudeManager.on('tool_activity', (data: any) => wsClient.sendToolActivity(data));
  claudeManager.on('thinking_content', (data: any) => wsClient.sendThinkingContent(data));
  claudeManager.on('task_progress', (data: any) => wsClient.sendTaskProgress(data));
  claudeManager.on('permission_prompt', (prompt: PermissionPrompt) => {
    wsClient.sendPermissionPrompt(prompt);
    wsClient.sendAttention();
  });
  claudeManager.on('permission_resolved', (data: any) => wsClient.sendPermissionResolved(data));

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
      usageTracker.recordSessionStart();
      announceReady(data.terminalSessionId, session.directory);
    } catch (error) {
      reportError(data.terminalSessionId, error);
    }
  });

  wsClient.on('claude_resume_session', (data: any) => {
    const known = claudeSessionDetector.getSessions().find((session) => session.sessionKey === data.sessionKey);
    try {
      const session = claudeManager.open({
        id: data.terminalSessionId,
        directory: known?.directory || data.directory,
        claudeSessionId: known?.sessionKey,
        unrestricted: !!data.dangerouslySkipPermissions,
      });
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
        });
        sendActive(id, data.directory);
      }
      void sendToSession(id, data.message);
    } catch (error) {
      reportError(id, error);
    }
  });

  wsClient.on('permission_response', (data: any) => {
    const answered = claudeManager.respond(data.promptId, {
      decision: data.decision === 'allow' ? 'allow' : 'deny',
      reason: data.reason,
      answers: data.answers,
    });
    if (answered) return;
    wsClient.sendPermissionResolved({ promptIds: [data.promptId] });
    if (data.sessionKey) reportError(data.sessionKey, new Error('Claude is no longer waiting for this approval.'));
  });
  wsClient.on('permission_rules_sync', (data: any) => claudeManager.updateRules(data.rules));
  wsClient.on('claude_abort', (data: any) => {
    claudeManager.interrupt(data.sessionKey).catch((error) => reportError(data.sessionKey, error));
  });
  wsClient.on('session_release', (data: any) => claudeManager.release(data.sessionKey));
  wsClient.on('e2ee_established', resendPendingPrompts);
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
