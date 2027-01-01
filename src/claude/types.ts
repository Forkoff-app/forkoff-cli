export interface SessionOptions {
  id: string;
  directory: string;
  claudeSessionId?: string;
  unrestricted: boolean;
  worktree?: boolean;
}

export type SessionStatus = 'needs_you' | 'working' | 'idle';

export interface SessionSettings {
  model?: string;
  permissionMode: PermissionMode;
}

export type PermissionMode = 'default' | 'acceptEdits' | 'plan';

export interface SessionCatalog extends SessionSettings {
  models: Array<{ value: string; displayName: string; description: string }>;
  commands: Array<{ name: string; description: string; argumentHint: string }>;
}

export interface PermissionPrompt {
  promptId: string;
  terminalSessionId: string;
  sessionKey: string;
  toolName: string;
  toolInput: Record<string, unknown>;
  toolUseId: string;
  timestamp: string;
}

export interface PermissionAnswer {
  decision: 'allow' | 'deny';
  reason?: string;
  answers?: Record<string, string>;
}
