export interface PermissionRule {
  tool: string;
  action: 'allow' | 'ask';
  patterns?: string[];
}

const MAX_PATTERN_LENGTH = 200;
const SHELL_CONTROL = /[;&|<>`\r\n]|\$\(/;

const DEFAULT_RULES: PermissionRule[] = [
  'Read', 'Glob', 'Grep', 'WebSearch', 'WebFetch',
  'TaskCreate', 'TaskUpdate', 'TaskGet', 'TaskList', 'TaskOutput', 'TaskStop',
  'Skill', 'EnterPlanMode',
].map((tool) => ({ tool, action: 'allow' }));

function isValidRule(rule: any): rule is PermissionRule {
  return typeof rule?.tool === 'string'
    && (rule.action === 'allow' || rule.action === 'ask')
    && (rule.patterns === undefined || (Array.isArray(rule.patterns) && rule.patterns.every((pattern: unknown) => typeof pattern === 'string')));
}

export class PermissionRules {
  private rules = DEFAULT_RULES;

  update(rules: unknown): void {
    if (!Array.isArray(rules)) return;
    this.rules = rules.filter(isValidRule);
  }

  allows(toolName: string, toolInput: Record<string, unknown>): boolean {
    if (toolName === 'AskUserQuestion') return false;
    const rule = this.rules.find((candidate) => candidate.tool === toolName);
    if (rule?.action !== 'allow') return false;
    if (!rule.patterns?.length) return true;
    if (toolInput.dangerouslyDisableSandbox) return false;
    const command = String(toolInput.command ?? '');
    if (SHELL_CONTROL.test(command)) return false;
    if (toolName === 'PowerShell') return rule.patterns.includes(command.trim());
    return toolName === 'Bash' && rule.patterns.some((pattern) => matchesGlob(command, pattern));
  }
}

export function matchesGlob(text: string, pattern: string): boolean {
  if (pattern.length > MAX_PATTERN_LENGTH) return false;
  let textIndex = 0;
  let patternIndex = 0;
  let starPattern = -1;
  let starText = -1;
  while (textIndex < text.length) {
    if (pattern[patternIndex] === '*') {
      starPattern = patternIndex++;
      starText = textIndex;
    } else if (pattern[patternIndex] === text[textIndex] || pattern[patternIndex] === '?') {
      textIndex++;
      patternIndex++;
    } else if (starPattern !== -1) {
      patternIndex = starPattern + 1;
      textIndex = ++starText;
    } else {
      return false;
    }
  }
  while (pattern[patternIndex] === '*') patternIndex++;
  return patternIndex === pattern.length;
}
