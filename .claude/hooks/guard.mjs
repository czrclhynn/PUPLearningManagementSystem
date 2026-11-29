#!/usr/bin/env node
// PreToolUse guard for project subagents. Usage: node guard.mjs <profile>
// Exit code 2 blocks the tool call and shows stderr to the agent.
import path from "node:path";

const profile = process.argv[2] ?? "readonly";

// Where each profile may WRITE (Edit/Write/NotebookEdit). Empty = read-only.
const WRITE_ALLOW = {
  "migration-writer": [/^apps\/api\/migrations\/\d{3}_[a-z0-9_]+\.sql$/],
  "api-module-builder": [/^apps\/api\/src\/(?!.*\.test\.ts$)[^/]+(\/.*)?\.ts$/],
  "feature-slice-builder": [/^src\/(?!test\/)(?!.*\.test\.tsx?$).+\.(tsx?|css)$/],
  "test-writer": [/^e2e\/.+\.ts$/, /^src\/test\/.+\.ts$/, /\.test\.tsx?$/],
  readonly: [],
};

// Bash allowlists for profiles that must not run arbitrary commands.
const CHECKS = /^corepack pnpm (format:check|lint|typecheck|test)( .*)?$/;
const BASH_ALLOW = {
  "api-module-builder": [CHECKS],
  "feature-slice-builder": [CHECKS],
  "test-writer": [CHECKS, /^git (status|diff)( .*)?$/],
  "gate-runner": [
    /^corepack pnpm (check|format:check|lint|typecheck|test|build|build:api)( .*)?$/,
    /^git (status|diff|log|branch|rev-parse)( .*)?$/,
  ],
  "role-security-reviewer": [/^git (status|diff|log)( .*)?$/, /^corepack pnpm test( .*)?$/],
  "plan-tracker": [/^git (status|diff|log|branch)( .*)?$/],
  "grading-domain-reviewer": [/^git (status|diff|log)( .*)?$/, /^corepack pnpm test( .*)?$/],
};

// Never readable or writable by any agent.
const SECRET = [
  /(^|\/)\.env(\..*)?$/i,
  /\.(pem|key|p12|pfx)$/i,
  /(^|\/)\.git\//,
  /(^|\/)node_modules\//,
  /(^|\/)pnpm-lock\.yaml$|(^|\/)package-lock\.json$/,
];
const SECRET_OK = [/(^|\/)\.env\.example$/];

// Never writable by any agent (still readable).
const PROTECTED_WRITE = [
  /^docs\/IMPLEMENTATION_PLAN\.md$/,
  /^\.gitignore$/,
  /^\.claude\//,
  /^\.github\//,
  /^package\.json$/,
  /^apps\/api\/package\.json$/,
  /^apps\/api\/migrations\/00[12]_/, // applied migrations are immutable
];

// Blocked in every Bash call, whatever the profile.
const BASH_DENY = [
  /\bgit\s+(commit|push|reset|checkout|switch|restore|clean|rebase|merge|stash|add)\b/,
  /\bgit\s+.*--force\b/,
  /\b(rm|del|rmdir|rd|Remove-Item)\b/i,
  /\b(curl|wget|Invoke-WebRequest|Invoke-RestMethod)\b/i,
  /\.env(?!\.example)/,
  /IMPLEMENTATION_PLAN\.md.*(>|tee|sed -i|Set-Content|Out-File)|(>|tee|Set-Content|Out-File).*IMPLEMENTATION_PLAN\.md/,
  /\b(db:migrate|db:bootstrap-admin)\b/, // touches the live Supabase database
];

function block(msg) {
  process.stderr.write(`[guard:${profile}] ${msg}\n`);
  process.exit(2);
}

let raw = "";
for await (const chunk of process.stdin) raw += chunk;
const input = JSON.parse(raw || "{}");
const tool = input.tool_name;
const args = input.tool_input ?? {};
const root = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();

function rel(p) {
  const abs = path.resolve(input.cwd || root, p);
  return path.relative(root, abs).split(path.sep).join("/");
}

if (["Read", "Edit", "Write", "NotebookEdit", "Grep", "Glob"].includes(tool)) {
  const target = args.file_path ?? args.notebook_path ?? args.path;
  if (target) {
    const r = rel(target);
    if (r.startsWith("..")) block(`Path outside the project is not allowed: ${target}`);
    if (SECRET.some((re) => re.test(r)) && !SECRET_OK.some((re) => re.test(r)))
      block(`Reading or writing ${r} is not allowed (secrets, git internals, dependencies, lockfiles).`);
    if (["Edit", "Write", "NotebookEdit"].includes(tool)) {
      if (PROTECTED_WRITE.some((re) => re.test(r))) block(`${r} is protected and cannot be modified by agents.`);
      const allow = WRITE_ALLOW[profile] ?? [];
      if (!allow.some((re) => re.test(r)))
        block(`Profile "${profile}" may not write ${r}. Allowed: ${allow.map(String).join(", ") || "nothing (read-only)"}.`);
    }
  }
}

if (tool === "Bash") {
  const cmd = String(args.command ?? "").trim();
  if (BASH_DENY.some((re) => re.test(cmd))) block(`Command blocked by project guardrails: ${cmd}`);
  const allow = BASH_ALLOW[profile];
  if (allow) {
    // Reject chaining so an allowed prefix cannot smuggle a second command.
    if (/[;&|`]|\$\(|>>?/.test(cmd.replace(/&&/g, ""))) block("Chained or redirected commands are not allowed.");
    const parts = cmd.split("&&").map((s) => s.trim());
    if (!parts.every((p) => allow.some((re) => re.test(p))))
      block(`Command not on the allowlist for "${profile}": ${cmd}`);
  }
}

process.exit(0);
