import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const LEGACY_COMMAND = /^node "[^"]*[\\/]dist[\\/]tools[\\/]permission-hook\.js"$/;

const isLegacyHook = (hook: any): boolean => hook === 'forkoff-hook' || LEGACY_COMMAND.test(hook?.command ?? '');

export function removeLegacyHooks(settingsPath = path.join(os.homedir(), '.claude', 'settings.json')): boolean {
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
    if (!entries.some((entry) => entry?.hooks?.some?.(isLegacyHook))) continue;
    removed = true;
    const kept = entries
      .map((entry) => (Array.isArray(entry?.hooks) ? { ...entry, hooks: entry.hooks.filter((hook: any) => !isLegacyHook(hook)) } : entry))
      .filter((entry) => !Array.isArray(entry?.hooks) || entry.hooks.length);
    if (kept.length) settings.hooks[event] = kept;
    else delete settings.hooks[event];
  }
  if (!removed) return false;
  if (!Object.keys(settings.hooks).length) delete settings.hooks;

  const temporary = `${settingsPath}.forkoff-${process.pid}`;
  fs.writeFileSync(temporary, JSON.stringify(settings, null, 2), { mode: 0o600 });
  fs.renameSync(temporary, settingsPath);
  return true;
}
