# Session Plan for Claude Code

A Claude Code mod that shows the chat's task list in a pane beside the chat. Type `/todo` to open or close it. It works wherever Claude Code runs mods: the VS Code chat, the terminal and the desktop app. It makes no model or network calls and adds nothing to what the model sees. It has only been tested on macOS so far.

## Install

In a Claude Code session:

```
/plugin install session-plan --marketplace aristide1997/claude-session-plan
```

The mod needs a recent Claude Code: it was tested on 2.1.332 and 2.1.333, and 2.1.323 is too old to load it.

## What the pane shows

A progress bar, then a table with one row per step: its number, its title, what it does (the task's description, or for `TodoWrite` the "-ing" form Claude wrote), and its status: Queued, **Working**, Done, or `After #2` for a step waiting on unfinished steps. Claude's task tools carry nothing more, such as estimates or free-form notes.

The pane follows the chat live. Opening it rebuilds the plan from the chat's transcript, `/clear` empties it, and task updates made by a subagent count too.

Claude Code decides where the pane sits. In VS Code it docks beside the chat when the chat is wide enough. In a narrow chat, for example with Claude Code's own side panel open next to it, it sits above the prompt instead.

## Task tools

On newer models Claude Code leaves its task tools (`TodoWrite`, `TaskCreate`, `TaskUpdate`) off by default, and without them a chat has no plan. When a chat has none, the pane says so and shows **Enable for this project**. It adds `CLAUDE_CODE_ENABLE_TODO_TOOLS=1` to the `env` block of `<project>/.claude/settings.local.json` and keeps the rest of that file. If the project is in a git repository that would track that file, it first adds it to `.git/info/exclude`. If git already tracks the file, it stops and says so instead. New chats in the project get the tools.

When this project's local settings are what turn the tools on, the pane shows **Turn off for this project**, which removes only that variable.

## Layout

```
core/            checklist, transcript and settings logic (ES modules)
hooks/           the mod (register.tsx) and its tests
.claude-plugin/  mod manifest and marketplace file
types/           mod state types
test/            unit tests for core/
e2e/             live Playwright tests that drive real Claude chats in VS Code
```

## Develop

```sh
npm ci
npm run check
npm test           # unit tests
npm run test:mod   # mod tests, needs a recent claude CLI
npm run e2e        # drives real Claude chats in VS Code on Haiku, needs a Claude login
claude --plugin-dir .
```

The live tests create their workspaces inside `.vscode-test/` in this repository, so Claude Code treats them as trusted and asks nothing. The GitHub workflow runs the checks and unit tests.
