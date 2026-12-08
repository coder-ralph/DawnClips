#!/usr/bin/env node
// PreToolUse hook (registered in .claude/settings.json) that keeps the `reviewer` subagent read-only.
// Claude Code sends every Bash call here. The hook input names the calling subagent (`agent_type`); only calls from
// `reviewer` are checked, so the main session and other agents are unaffected. (A `hooks:` block in the agent's own
// frontmatter did not fire in Claude Code 2.1.339 when tested, which is why the hook lives in settings.json.)
// For the reviewer it lets only read-only shell commands through, so a reviewer that has the Bash tool still cannot change files.
//
// This is a guard, not a sandbox: it allows a short list of read-only commands, rejects shell features that can write or
// hide a command (redirects, command substitution, background jobs), and rejects options known to write or run programs.
// It fails closed: anything it cannot parse is refused with an explanation on stderr (exit code 2 blocks the call).
//
// It reads the hook event as JSON on stdin and writes nothing to disk.
// Self-test: node .claude/hooks/readonly-bash.mjs --self-test
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const SAFE_REDIRECTS = new Set(["2>&1", "2>/dev/null", ">/dev/null", "&>/dev/null"]);
const SIMPLE = new Set(["cat", "head", "tail", "wc", "ls", "grep", "rg", "sort", "cut", "tr", "nl", "diff", "stat", "file", "pwd", "echo", "basename", "dirname", "realpath", "tree", "true"]);
const GIT_READ = new Set(["status", "diff", "log", "show", "ls-files", "ls-remote", "ls-tree", "blame", "rev-parse", "rev-list", "describe", "shortlog", "cat-file", "merge-base", "diff-tree", "name-rev", "grep", "remote", "config"]);
const GIT_BRANCH_FLAGS = new Set(["--list", "-l", "-a", "-r", "--all", "--remotes", "--show-current", "-v", "-vv", "--verbose", "--contains", "--no-contains", "--merged", "--no-merged"]);
// Options that write a file or run another program.
const BAD_OPTIONS = [/^--output(=|$)/, /^--ext-diff$/, /^--textconv$/, /^-O/, /^--open-files-in-pager/, /^--pre(=|$)/, /^--pre-glob/, /^--fix/, /^--write/, /^--in-place/, /^-exec/, /^-delete$/, /^-fprint/, /^-ok/];
const SECRET_FILE = /(^|\/)\.env(\.(?!example$)[\w.-]*)?$/;

/** Splits on | || && ; & and newlines that are outside quotes. Returns null when it sees something it will not allow. */
function split(command) {
  const parts = [];
  let current = "";
  let quote = null;
  for (let i = 0; i < command.length; i += 1) {
    const c = command[i];
    if (quote) {
      if (c === quote) quote = null;
      else if (quote === '"' && (c === "`" || (c === "$" && command[i + 1] === "("))) return null;
      else if (quote === '"' && c === "\\") { current += c + (command[i + 1] ?? ""); i += 1; continue; }
      current += c;
      continue;
    }
    if (c === "'" || c === '"') { quote = c; current += c; continue; }
    if (c === "`" || (c === "$" && command[i + 1] === "(") || (c === "<" && command[i + 1] === "(") || (c === ">" && command[i + 1] === "(")) return null;
    if (c === "\\") { current += c + (command[i + 1] ?? ""); i += 1; continue; }
    if (c === "|" || c === ";" || c === "\n" || c === "&") {
      // "2>&1" and "&>/dev/null" keep their ampersand.
      if (c === "&" && (command[i - 1] === ">" || command[i + 1] === ">")) { current += c; continue; }
      if ((c === "|" || c === "&") && command[i + 1] === c) i += 1;
      parts.push(current);
      current = "";
      continue;
    }
    current += c;
  }
  if (quote) return null;
  parts.push(current);
  return parts.map((part) => part.trim()).filter(Boolean);
}

/** Minimal shell words: honours quotes, drops them. Redirect tokens must be one of SAFE_REDIRECTS. */
function words(segment) {
  const out = [];
  let current = "";
  let quote = null;
  let has = false;
  for (let i = 0; i < segment.length; i += 1) {
    const c = segment[i];
    if (quote) {
      if (c === quote) quote = null;
      else current += c;
      continue;
    }
    if (c === "'" || c === '"') { quote = c; has = true; continue; }
    if (c === "\\") { current += segment[i + 1] ?? ""; i += 1; has = true; continue; }
    if (/\s/.test(c)) { if (has) out.push({ text: current, quoted: false }); current = ""; has = false; continue; }
    current += c;
    has = true;
  }
  if (has) out.push({ text: current, quoted: false });
  // A bare redirect operator outside quotes is only allowed in its safe forms. Quoted text may contain > or <.
  const raw = segment.replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, "''");
  for (const token of raw.split(/\s+/)) {
    if (/[<>]/.test(token) && !SAFE_REDIRECTS.has(token)) return null;
  }
  return out.map((w) => w.text).filter((text) => !SAFE_REDIRECTS.has(text));
}

function allowedSegment(argv) {
  const [cmd, ...args] = argv;
  if (!cmd) return "empty command";
  if (args.some((arg) => BAD_OPTIONS.some((re) => re.test(arg)))) return `option not allowed for ${cmd}`;
  if ((cmd === "sort" || cmd === "tree") && args.some((arg) => arg === "-o" || arg.startsWith("--output"))) return `${cmd} -o writes a file`;
  if (args.some((arg) => SECRET_FILE.test(arg))) return "environment files (.env*) hold secrets and are not readable by the reviewer";
  if (SIMPLE.has(cmd)) return null;
  if (cmd === "find") return null; // -delete, -exec, -fprint* and -ok are rejected above
  if (cmd === "git") {
    const [sub, ...rest] = args;
    if (!sub || sub.startsWith("-")) return "git: put the subcommand first (no global options)";
    if (sub === "branch") {
      const flags = rest.filter((arg) => arg.startsWith("-"));
      const lists = rest.some((arg) => ["--list", "-l", "--contains", "--no-contains", "--merged", "--no-merged"].includes(arg));
      // A bare name creates a branch, so names are only allowed together with a listing flag.
      return flags.every((arg) => GIT_BRANCH_FLAGS.has(arg)) && (lists || rest.length === flags.length) ? null : "git branch: read-only listing only";
    }
    if (sub === "remote") return rest.length === 0 || rest.every((arg) => arg === "-v" || arg === "--verbose") ? null : "git remote: -v only";
    if (sub === "config") return rest[0] === "--get" || rest[0] === "--get-all" || rest[0] === "--list" || rest[0] === "-l" ? null : "git config: read-only (--get, --list)";
    return GIT_READ.has(sub) ? null : `git ${sub} is not a read-only command`;
  }
  if (cmd === "gh") {
    const [area, action] = args;
    return (area === "pr" || area === "issue") && ["view", "diff", "checks", "list", "status"].includes(action) ? null : "gh: only `pr|issue view|diff|checks|list|status`";
  }
  if (cmd === "npm") {
    const [a, b] = args;
    if (a === "test" || (a === "run" && ["test", "typecheck", "lint"].includes(b))) return null;
    if (a === "ls" || a === "view") return null;
    return "npm: only test, run test|typecheck|lint, ls, view";
  }
  if (cmd === "npx") {
    const [a, b] = args;
    if (a === "tsc" && args.includes("--noEmit")) return null;
    if (a === "tsx" && b === "--test") return null;
    return "npx: only `tsc --noEmit` and `tsx --test <file>`";
  }
  if (cmd === "node") return args[0]?.endsWith("check-phases.mjs") ? null : "node: only the db-migration check-phases.mjs script";
  return `${cmd} is not on the read-only allowlist`;
}

export function check(command) {
  if (typeof command !== "string" || !command.trim()) return "no command";
  const segments = split(command);
  if (!segments) return "command substitution, backticks or unbalanced quotes are not allowed";
  for (const segment of segments) {
    const argv = words(segment);
    if (!argv) return "redirects are not allowed (only 2>&1 and /dev/null)";
    const problem = allowedSegment(argv);
    if (problem) return problem;
  }
  return null;
}

function selfTest() {
  const ok = [
    "git status --short", "git diff HEAD", "git diff origin/main...HEAD -- app/api", "git log --oneline -5 | head -3", "git branch --show-current",
    "git ls-remote --heads origin", "git show HEAD:AGENTS.md", 'grep -rn "a|b;c" app lib', "rg -n 'useEffect' components", "cat package.json && git status",
    "npm run typecheck 2>&1 | tail -5", "npm test", "npx tsx --test tests/mention-privacy.test.ts", "gh pr diff 12", "find lib -name '*.ts' | wc -l", "git branch --list 'feat/*'",
    "node .claude/skills/db-migration/scripts/check-phases.mjs", "grep -rin 'mute' components | head", "cat .env.example", "git log --format=%an -3",
  ];
  const bad = [
    "rm -rf .next", "git commit -am x", "git push", "git checkout main", "git stash", "git reset --hard", "git branch -D x", "git branch newname", "git config user.name x",
    "echo hi > file.txt", "cat a >> b", "git diff --output=out.patch", "sed -i s/a/b/ x", "tee x", "curl https://example.com", "cat $(ls)", "echo `id`", "ls; rm x",
    "ls && rm x", "ls | xargs rm", "find . -delete", "find . -exec rm {} ;", "npm install", "npm run build", "npx eslint --fix .", "git -c core.pager=sh log", "rg --pre sh x",
    "sort -o out x", "gh pr merge 1", "gh pr create", "mv a b", "cp a b", "touch x", "python3 -c 1", "node -e 1", "bash -c ls", "git log --ext-diff", "echo 'unterminated", "cat .env.local", "cat config/../.env", "sort -o out x", "git branch -m old new", "ls & rm x",
  ];
  let failed = 0;
  for (const command of ok) if (check(command) !== null) { failed += 1; console.error(`SHOULD ALLOW: ${command} -> ${check(command)}`); }
  for (const command of bad) if (check(command) === null) { failed += 1; console.error(`SHOULD BLOCK: ${command}`); }
  console.log(failed === 0 ? `self-test passed (${ok.length} allowed, ${bad.length} blocked)` : `self-test FAILED (${failed})`);
  process.exit(failed === 0 ? 0 : 1);
}

if (process.argv.includes("--self-test")) selfTest();
else if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  let event = {};
  try {
    event = JSON.parse(readFileSync(0, "utf8"));
  } catch {
    // Unreadable input: nothing identifies the caller, so do not interfere with the main session.
    process.exit(0);
  }
  if (event?.agent_type !== "reviewer") process.exit(0);
  const problem = check(event?.tool_input?.command);
  if (problem) {
    console.error(`Blocked by the reviewer's read-only guard: ${problem}. The reviewer may only inspect (git status/diff/log/show, grep, cat, ls, typecheck, lint, tests).`);
    process.exit(2);
  }
  process.exit(0);
}
