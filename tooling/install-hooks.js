// Runs on `npm install`. Points git at the hooks kept in this repository.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const repository_root = join(import.meta.dirname, '..');

// A deployed copy has no .git, and nothing to hook. In a worktree .git is a file.
if (existsSync(join(repository_root, '.git'))) {
  execFileSync('git', ['config', 'core.hooksPath', '.githooks'], { cwd: repository_root });
}
