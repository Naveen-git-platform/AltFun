// Secret + privacy scan. Run:  npm run check:secrets
//
// The repository is public, so before anything is committed or pushed this looks through every file that
// git would track for (1) things shaped like API keys, (2) the REAL values in your local .env, and (3) your
// Windows user name (it would leak in file paths). It prints only the file name and the rule that matched,
// never the matching text. Exit code 1 means "do not commit".
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Shapes of keys this project (and common tooling) uses. */
export const KEY_PATTERNS = [
  { rule: "Google API key shape", regex: /AIza[0-9A-Za-z_-]{35}/ },
  { rule: "OpenRouter key shape", regex: /sk-or-v1-[0-9a-f]{20,}/ },
  { rule: "generic secret key shape (sk-...)", regex: /\bsk-[A-Za-z0-9]{32,}\b/ },
  { rule: "GitHub token shape", regex: /\bgh[pousr]_[A-Za-z0-9]{30,}\b/ },
];

/** Values worth hunting for in a .env file: anything whose name says it is secret. */
export function secretValuesFromDotenv(text) {
  const values = [];
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*([A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD)[A-Z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (!match) continue;
    const value = match[2].replace(/^["']|["']$/g, "").trim();
    if (value.length >= 8) values.push(value);
  }
  return values;
}

/** Pure: which rules match this text. `literals` are exact strings (real keys, the user name). */
export function findingsForText(text, literals = []) {
  const rules = [];
  for (const { rule, regex } of KEY_PATTERNS) if (regex.test(text)) rules.push(rule);
  for (const literal of literals) if (text.includes(literal.value)) rules.push(literal.rule);
  return rules;
}

function listCandidateFiles(root) {
  const output = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return output.split("\0").filter(Boolean);
}

function main() {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
  const literals = [];

  const envPath = path.join(root, ".env");
  if (fs.existsSync(envPath)) {
    for (const value of secretValuesFromDotenv(fs.readFileSync(envPath, "utf8"))) {
      literals.push({ value, rule: "a real value from your local .env" });
    }
  }
  const userName = os.userInfo().username;
  if (userName && userName.length >= 4 && !/^(runner|runneradmin|administrator|user)$/i.test(userName)) {
    literals.push({ value: userName, rule: "your Windows user name (leaks through file paths)" });
  }

  let files;
  try {
    files = listCandidateFiles(root);
  } catch (error) {
    console.error(`check:secrets needs git to know which files count: ${String(error)}`);
    process.exit(2);
  }

  const problems = [];
  let scanned = 0;
  for (const relative of files) {
    const absolute = path.join(root, relative);
    let buffer;
    try {
      buffer = fs.readFileSync(absolute);
    } catch {
      continue; // deleted but still listed
    }
    scanned++;
    // latin1 keeps every byte, so keys inside PDFs/binaries are found too, and nothing is "decoded wrongly".
    const text = buffer.toString("latin1");
    const rules = findingsForText(text, literals);
    if (relative.replace(/\\/g, "/") === "scripts/check-secrets.mjs") continue; // its own patterns are not secrets
    for (const rule of rules) problems.push(`${relative}: ${rule}`);
  }

  console.log(`check:secrets scanned ${scanned} files (${literals.length} literal values + ${KEY_PATTERNS.length} key shapes).`);
  if (problems.length) {
    console.error("FOUND (values are never printed):");
    for (const problem of problems) console.error("  " + problem);
    console.error("Do not commit or push until these are removed.");
    process.exit(1);
  }
  console.log("OK: nothing secret-shaped in the files git would track.");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
