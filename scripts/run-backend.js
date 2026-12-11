import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const backend = resolve(root, "backend");
const candidates = [
  resolve(backend, ".venv/Scripts/python.exe"),
  resolve(backend, ".venv/bin/python"),
];

const python = candidates.find((candidate) => existsSync(candidate))
  || (process.platform === "win32" ? "py" : "python3");
const args = ["manage.py", ...process.argv.slice(2)];
const result = spawnSync(python, args, {
  cwd: backend,
  stdio: "inherit",
  shell: false,
});

if (result.error) {
  console.error(`Unable to start Django: ${result.error.message}`);
  process.exit(1);
}

process.exit(result.status ?? 1);
