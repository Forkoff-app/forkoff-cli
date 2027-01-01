import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const isForkoffHook = (entry: any): boolean =>
  (entry?.hooks ?? []).some((hook: any) =>
    hook === 'forkoff-hook' || /forkoff.*hook/i.test(hook?.command ?? ''));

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
    const kept = settings.hooks[event].filter((entry: any) => !isForkoffHook(entry));
    if (kept.length === settings.hooks[event].length) continue;
    removed = true;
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
