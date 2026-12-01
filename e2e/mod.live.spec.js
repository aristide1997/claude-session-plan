const { test, expect, _electron } = require('@playwright/test');
const { downloadAndUnzipVSCode, resolveCliPathFromVSCodeExecutablePath } = require('@vscode/test-electron');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { cleanEnv } = require('./env');

const repo = path.join(__dirname, '..');
const claudeExtensions = path.join(repo, '.vscode-test', 'claude-extensions');

test.setTimeout(300_000);

async function launch({ taskTools }) {
  const executablePath = await downloadAndUnzipVSCode('stable');
  if (!fs.existsSync(claudeExtensions) || !fs.readdirSync(claudeExtensions).some(name => name.startsWith('anthropic.claude-code-'))) {
    execFileSync(resolveCliPathFromVSCodeExecutablePath(executablePath),
      ['--extensions-dir', claudeExtensions, '--install-extension', 'anthropic.claude-code'], { stdio: 'inherit', env: cleanEnv() });
  }
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sp-')));
  // Claude Code trusts a folder whose git repo root is trusted, so a workspace inside this repo asks no trust question.
  const ws = fs.mkdtempSync(path.join(repo, '.vscode-test', 'ws-'));
  fs.mkdirSync(path.join(root, 'ud', 'User'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'README.md'), '# test\n');
  const variables = [
    { name: 'ANTHROPIC_MODEL', value: 'claude-haiku-5-5' },
    { name: 'CLAUDE_CODE_PLUGIN_DIRS', value: repo },
    ...taskTools ? [{ name: 'CLAUDE_CODE_ENABLE_TODO_TOOLS', value: '1' }] : [],
  ];
  fs.writeFileSync(path.join(root, 'ud', 'User', 'settings.json'), JSON.stringify({
    'claudeCode.environmentVariables': variables,
    'claudeCode.preferredLocation': 'panel',
    'chat.disableAIFeatures': true,
    'workbench.startupEditor': 'none',
    'workbench.secondarySideBar.defaultVisibility': 'hidden',
    'git.openRepositoryInParentFolders': 'never',
    'security.workspace.trust.enabled': false,
    'update.mode': 'none',
    'telemetry.telemetryLevel': 'off',
  }));

  const app = await _electron.launch({
    executablePath,
    args: [ws, '--user-data-dir=' + path.join(root, 'ud'), '--extensions-dir=' + claudeExtensions,
      '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes'],
    env: cleanEnv(),
  });
  const page = await app.firstWindow();
  await page.locator('.monaco-workbench').waitFor({ timeout: 60_000 });
  await app.evaluate(({ BrowserWindow, screen }) => BrowserWindow.getAllWindows()[0].setBounds(screen.getPrimaryDisplay().workArea));

  async function frameWith(selector) {
    for (const frame of page.frames()) {
      if (await frame.locator(selector).count().catch(() => 0)) return frame;
    }
    return undefined;
  }

  return {
    ws,
    page,
    async openChat() {
      await page.keyboard.press('F1');
      await page.keyboard.type('Claude Code: Open in New Tab');
      await page.keyboard.press('Enter');
      await expect.poll(() => frameWith('[contenteditable]'), { timeout: 60_000 }).toBeTruthy();
    },
    async say(text) {
      const frame = await frameWith('[contenteditable]');
      const input = frame.locator('[contenteditable]').first();
      await input.click();
      await input.fill(text);
      await input.press('Enter');
    },
    async chatText() {
      const texts = await Promise.all(page.frames().map(frame => frame.locator('body').innerText({ timeout: 500 }).catch(() => '')));
      return texts.join('\n');
    },
    async press(name) {
      const frame = await frameWith('text=' + name);
      await frame.getByText(name, { exact: true }).click();
    },
    async close() {
      await app.close();
      const encoded = ws.replace(/[^a-zA-Z0-9]/g, '-');
      fs.rmSync(path.join(os.homedir(), '.claude', 'projects', encoded), { recursive: true, force: true });
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(ws, { recursive: true, force: true });
    },
  };
}

test('the /todo pane shows a real chat\'s plan and follows it live', async ({}, testInfo) => {
  const vscode = await launch({ taskTools: true });
  try {
    await vscode.openChat();
    await vscode.say('Using only the TodoWrite tool and no other tools: create todos titled Alpha, Beta and Gamma, then set Alpha to in_progress. Reply ok and stop.');
    await expect.poll(() => vscode.chatText(), { timeout: 120_000 }).toContain('Update Todos');

    await vscode.say('/todo');
    await expect.poll(() => vscode.chatText(), { timeout: 60_000 }).toMatch(/0\/3 done[\s\S]*Alpha[^\n]*Working[\s\S]*Beta[^\n]*Queued/);

    await vscode.say('Using only the TodoWrite tool: set Alpha to completed and Beta to in_progress. Reply ok and stop.');
    await expect.poll(() => vscode.chatText(), { timeout: 120_000 }).toMatch(/1\/3 done[\s\S]*Alpha[^\n]*Done[\s\S]*Beta[^\n]*Working/);
    await vscode.page.screenshot({ path: testInfo.outputPath('todo-pane.png') });

    await vscode.say('/clear');
    await expect.poll(() => vscode.chatText(), { timeout: 60_000 }).toContain('No plan in this chat yet.');
  } finally {
    await vscode.close();
  }
});

test('with task tools off, the pane says so and Enable turns them on for this project', async () => {
  const userSettings = path.join(os.homedir(), '.claude', 'settings.json');
  const env = fs.existsSync(userSettings) ? JSON.parse(fs.readFileSync(userSettings, 'utf8')).env ?? {} : {};
  if (env.CLAUDE_CODE_ENABLE_TODO_TOOLS === '1') throw new Error(userSettings + ' turns task tools on for every chat, so this test cannot see them off.');
  const vscode = await launch({ taskTools: false });
  try {
    await vscode.openChat();
    await vscode.say('/todo');
    await expect.poll(() => vscode.chatText(), { timeout: 120_000 }).toContain('task tools are off for this model');

    await vscode.press('Enable for this project');
    await expect.poll(() => vscode.chatText(), { timeout: 30_000 }).toContain('Enabled for this project.');
    const settings = JSON.parse(fs.readFileSync(path.join(vscode.ws, '.claude', 'settings.local.json'), 'utf8'));
    expect(settings.env.CLAUDE_CODE_ENABLE_TODO_TOOLS).toBe('1');
  } finally {
    await vscode.close();
  }
});
