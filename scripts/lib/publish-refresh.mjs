/** Regenerate on the newest main after a racing push; never resolve generated-file conflicts. */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const GENERATED_PATHS = [
  'README.md', 'README.en.md', 'CHANGELOG.md', 'docs',
  'data/live.json', 'data/history.json', 'data/changelog.json',
];

function git(root, args, { allowFailure = false } = {}) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status !== 0 && !allowFailure) {
    throw new Error(`git ${args[0]} failed: ${result.stderr || result.stdout}`);
  }
  return { ok: result.status === 0, text: result.stdout.trim(), error: result.stderr };
}

export function generateRefresh(worktree) {
  const output = path.join(worktree, '.tmp', 'publish-history-output');
  mkdirSync(path.dirname(output), { recursive: true });
  // Every attempt gets independent history outputs and uses scripts from its own HEAD.
  for (const script of ['test', 'refresh', 'history', 'build']) {
    const result = spawnSync(process.execPath, [`scripts/${script}.mjs`], {
      cwd: worktree, stdio: 'inherit', env: { ...process.env, GITHUB_OUTPUT: output },
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`${script} failed (${result.status})`);
  }
  const values = Object.fromEntries(readFileSync(output, 'utf8').trim().split(/\r?\n/)
    .map((line) => line.match(/^(changes|online|total|major|tag|title)=(.*)$/))
    .filter(Boolean).map((match) => [match[1], match[2]]));
  for (const key of ['changes', 'online', 'total', 'major']) {
    if (!/^\d+$/.test(values[key] ?? '')) throw new Error(`Missing history output: ${key}`);
  }
  if (values.major !== '0' && (!values.tag || !values.title)) throw new Error('Missing release metadata');
  return values;
}

export function removeRefreshWorktree(root, worktree) {
  git(root, ['worktree', 'remove', '--force', worktree]);
}

export function publishRefresh({ root, maxAttempts = 3, generate = generateRefresh, beforePush = () => {} }) {
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    git(root, ['fetch', 'origin', 'main']);
    const base = git(root, ['rev-parse', 'refs/remotes/origin/main']).text;
    const worktree = mkdtempSync(path.join(tmpdir(), 'welfare-refresh-'));
    let added = false;
    let keep = false;
    try {
      git(root, ['worktree', 'add', '--detach', worktree, base]);
      added = true;
      const outputs = generate(worktree, attempt);
      git(worktree, ['add', '--', ...GENERATED_PATHS]);
      if (git(worktree, ['diff', '--cached', '--quiet'], { allowFailure: true }).ok) {
        return { pushed: '0', major: '0' };
      }
      git(worktree, ['-c', 'user.name=github-actions[bot]',
        '-c', 'user.email=41898282+github-actions[bot]@users.noreply.github.com',
        'commit', '-m', `chore: 刷新数据 ${new Date().toISOString()} · 在线 ${outputs.online}/${outputs.total} · 变动 ${outputs.changes} 条`]);
      const commit = git(worktree, ['rev-parse', 'HEAD']).text;
      beforePush(worktree, attempt);
      const push = git(worktree, ['push', 'origin', 'HEAD:refs/heads/main'], { allowFailure: true });
      if (!push.ok) {
        git(root, ['fetch', 'origin', 'main']);
        const tip = git(root, ['rev-parse', 'refs/remotes/origin/main']).text;
        // A lost response can mean the push actually succeeded.
        if (tip !== commit) {
          if (tip === base) throw new Error(`Push failed without a competing update: ${push.error}`);
          console.log(`main changed during attempt ${attempt}; regenerating from the new HEAD.`);
          continue;
        }
      }
      keep = true;
      return { ...outputs, pushed: '1', worktree, commit };
    } finally {
      if (!keep) {
        if (added) removeRefreshWorktree(root, worktree);
        else rmSync(worktree, { recursive: true, force: true });
      }
    }
  }
  throw new Error(`main kept changing; stopped after ${maxAttempts} attempts without overwriting it`);
}
