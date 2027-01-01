import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export const HOOK_PATH = '/forkoff/permission';
const HOOK_TIMEOUT_SECONDS = 3_600;
const LEGACY_COMMAND = /^node "[^"]*[\\/]dist[\\/]tools[\\/]permission-hook\.js"$/;

const isForkoffHook = (hook: any): boolean =>
  hook === 'forkoff-hook' || LEGACY_COMMAND.test(hook?.command ?? '') || (hook?.url ?? '').endsWith(HOOK_PATH);

export function removeHooks(settingsPath = userSettings()): boolean {
  let settings: any;
  try {
    settings = JSON.parse(fs.readFileSync(settingsPath, 'utf-8'));
  } catch {
    return false;
  }
  if (!settings.hooks) return false;

  let removed = false;
  for (const event of Object.keys(settings.hooks)) {
    if (!Array.isArray(settings.hooks[event])) continue;
    const entries: any[] = settings.hooks[event];
    if (!entries.some((entry) => entry?.hooks?.some?.(isForkoffHook))) continue;
    removed = true;
    const kept = entries
      .map((entry) => (Array.isArray(entry?.hooks) ? { ...entry, hooks: entry.hooks.filter((hook: any) => !isForkoffHook(hook)) } : entry))
      .filter((entry) => !Array.isArray(entry?.hooks) || entry.hooks.length);
    if (kept.length) settings.hooks[event] = kept;
    else delete settings.hooks[event];
  }
  if (!removed) return false;
  if (!Object.keys(settings.hooks).length) delete settings.hooks;

  save(settingsPath, settings);
  return true;
}

export function installHook(port: number, token: string, settingsPath = userSettings()): void {
  removeHooks(settingsPath);
  const settings = fs.existsSync(settingsPath) ? JSON.parse(fs.readFileSync(settingsPath, 'utf-8')) : {};
  settings.hooks ??= {};
  settings.hooks.PermissionRequest = [
    ...(settings.hooks.PermissionRequest ?? []),
    {
      hooks: [{
        type: 'http',
        url: `http://127.0.0.1:${port}${HOOK_PATH}`,
        headers: { Authorization: `Bearer ${token}` },
        timeout: HOOK_TIMEOUT_SECONDS,
      }],
    },
  ];
  save(settingsPath, settings);
}

function userSettings(): string {
  return path.join(os.homedir(), '.claude', 'settings.json');
}

function save(settingsPath: string, settings: unknown): void {
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
  const temporary = `${settingsPath}.forkoff-${process.pid}`;
  fs.writeFileSync(temporary, JSON.stringify(settings, null, 2), { mode: 0o600 });
  fs.renameSync(temporary, settingsPath);
}
