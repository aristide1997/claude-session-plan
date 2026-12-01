// VS Code launched from inside VS Code or a Claude session must not inherit their variables,
// and git must not see the user's global ignores, or the exclude logic goes untested.
function cleanEnv(extra = {}) {
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', ...extra };
  for (const key of Object.keys(env)) {
    if (key === 'ELECTRON_RUN_AS_NODE' || key.startsWith('VSCODE_') || key.startsWith('CLAUDE_')) delete env[key];
  }
  return env;
}

module.exports = { cleanEnv };
