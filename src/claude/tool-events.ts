export function summarizeTool(input: any = {}): string {
  if (input.file_path) return `File: ${input.file_path}`;
  if (input.command) return `Command: ${String(input.command).slice(0, 100)}`;
  if (input.pattern) return `Pattern: ${input.pattern}`;
  return JSON.stringify(input).slice(0, 200);
}

export function taskProgress(block: any): Record<string, unknown> | null {
  const input = block.input ?? {};
  if (block.name === 'TaskCreate') {
    return {
      type: 'created',
      task: { id: block.id, subject: input.subject ?? 'New Task', status: 'pending', activeForm: input.activeForm },
    };
  }
  if (block.name === 'TaskUpdate') {
    const status = input.status ?? 'pending';
    return {
      type: status === 'completed' ? 'completed' : 'updated',
      task: { id: input.taskId ?? block.id, subject: input.subject ?? '', status, activeForm: input.activeForm },
    };
  }
  return null;
}
