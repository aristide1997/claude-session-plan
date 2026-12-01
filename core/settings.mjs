const taskToolsVariable = 'CLAUDE_CODE_ENABLE_TODO_TOOLS';
const localSettingsPath = '.claude/settings.local.json';

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function enablesTaskTools(text) {
  if (!text) return false;
  return String(JSON.parse(text)?.env?.[taskToolsVariable]) === '1';
}

function parseSettings(text) {
  const settings = text?.trim() ? JSON.parse(text) : {};
  if (!isObject(settings)) throw new Error(localSettingsPath + ' is not a JSON object');
  if (settings.env !== undefined && !isObject(settings.env)) throw new Error('"env" in ' + localSettingsPath + ' is not a JSON object');
  return settings;
}

const formatSettings = settings => JSON.stringify(settings, null, 2) + '\n';

export function withTaskTools(text) {
  const settings = parseSettings(text);
  return formatSettings({ ...settings, env: { ...settings.env, [taskToolsVariable]: '1' } });
}

export function withoutTaskTools(text) {
  const { env, ...rest } = parseSettings(text);
  const { [taskToolsVariable]: _, ...remaining } = env ?? {};
  return formatSettings(Object.keys(remaining).length ? { ...rest, env: remaining } : rest);
}

function joinPath(base, relative) {
  return /^([\\/]|[A-Za-z]:)/.test(relative) ? relative : base.replace(/[\\/]+$/, '') + '/' + relative;
}

async function insideGitRepository(project, io) {
  for (let dir = project.replace(/[\\/]+$/, ''); ;) {
    if (await io.exists(dir + '/.git')) return true;
    const cut = Math.max(dir.lastIndexOf('/'), dir.lastIndexOf('\\'));
    if (cut < 0) return false;
    dir = dir.slice(0, cut);
  }
}

async function git(project, io, args, accepted = [0]) {
  const result = await io.run(['git', ...args], project);
  if (!accepted.includes(result.exitCode)) throw new Error('git ' + args[0] + ' failed: ' + result.stderr.trim());
  return result;
}

async function isIgnored(project, io) {
  return (await git(project, io, ['check-ignore', '-q', '--', localSettingsPath], [0, 1])).exitCode === 0;
}

// Claude Code keeps settings.local.json out of git only when it creates the file itself.
async function keepOutOfGit(project, io) {
  if (!(await insideGitRepository(project, io))) return;
  const tracked = await git(project, io, ['ls-files', '--error-unmatch', '--', localSettingsPath], [0, 1]);
  if (tracked.exitCode === 0) {
    throw new Error(localSettingsPath + ' is tracked by git, so this change would be committed. Stop tracking it first (git rm --cached ' + localSettingsPath + ').');
  }
  if (await isIgnored(project, io)) return;
  const [excludePath, prefix = ''] = (await git(project, io, ['rev-parse', '--git-path', 'info/exclude', '--show-prefix'])).stdout.split('\n');
  const exclude = joinPath(project, excludePath);
  const current = (await io.read(exclude)) ?? '';
  const separator = current && !current.endsWith('\n') ? '\n' : '';
  await io.write(exclude, current + separator + '/' + (prefix + localSettingsPath).replace(/[\\*?[]/g, '\\$&') + '\n');
  if (!(await isIgnored(project, io))) throw new Error('git still does not ignore ' + localSettingsPath + ' after adding it to ' + exclude);
}

export const localSettingsFile = project => joinPath(project, localSettingsPath);

export async function enableTaskToolsForProject(project, io) {
  const file = localSettingsFile(project);
  const next = withTaskTools(await io.read(file));
  await keepOutOfGit(project, io);
  await io.write(file, next);
  return file;
}

export async function disableTaskToolsForProject(project, io) {
  const file = localSettingsFile(project);
  const text = await io.read(file);
  if (!enablesTaskTools(text)) return false;
  await io.write(file, withoutTaskTools(text));
  return true;
}
