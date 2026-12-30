/** Real local push races; no third-party services are contacted. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { publishRefresh, removeRefreshWorktree } from './lib/publish-refresh.mjs';

function git(cwd, ...args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  return result.stdout.trim();
}
const write = (dir, file, text) => {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), text);
};
const read = (dir, file) => readFileSync(path.join(dir, file), 'utf8').trim();
const commit = (dir, message) => {
  git(dir, 'add', '.');
  git(dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
    '-c', 'commit.gpgsign=false', 'commit', '-m', message);
};

function fixture(run) {
  const base = mkdtempSync(path.join(tmpdir(), 'welfare-publish-test-'));
  try {
    const remote = path.join(base, 'remote.git');
    const root = path.join(base, 'checkout');
    const competitor = path.join(base, 'editor');
    git(base, 'init', '--bare', '--initial-branch=main', remote);
    git(base, 'clone', remote, root);
    for (const file of ['README.md', 'README.en.md', 'CHANGELOG.md', 'docs/index.html',
      'data/live.json', 'data/history.json', 'data/changelog.json', 'data/sites.json', 'template.txt']) {
      write(root, file, 'old');
    }
    write(root, '.gitignore', '.tmp/');
    commit(root, 'initial');
    git(root, 'push', 'origin', 'main');
    git(base, 'clone', remote, competitor);
    return run({ base, remote, root, competitor });
  } finally {
    // Only the unique OS-temp fixture created above is removed.
    rmSync(base, { recursive: true, force: true });
  }
}

const generate = (dir, attempt) => {
  const value = `${read(dir, 'template.txt')}/${read(dir, 'data/sites.json')}`;
  write(dir, 'README.md', value);
  write(dir, 'docs/index.html', value);
  write(dir, 'data/history.json', `history-${attempt}-${value}`);
  write(dir, '.tmp/release-notes.md', `notes-${attempt}`);
  return { online: '1', total: '1', changes: String(attempt), major: String(attempt), tag: `test-${attempt}`, title: `Title ${attempt}` };
};

export function testPublishing(test) {
  test('实际生成流水线按测试→探测→历史→构建执行，竞争后运行新版构建脚本', () => fixture(({ root, remote, competitor }) => {
    const fs = "import {writeFileSync,appendFileSync,readFileSync} from 'node:fs';";
    write(root, 'scripts/test.mjs', fs + "writeFileSync('order','test');");
    write(root, 'scripts/refresh.mjs', fs + "appendFileSync('order','>refresh');writeFileSync('data/live.json','fresh');");
    write(root, 'scripts/history.mjs', fs + "if(readFileSync('order','utf8')!=='test>refresh')throw Error('order');appendFileSync('order','>history');writeFileSync(process.env.GITHUB_OUTPUT,['changes=0','online=1','total=1','major=0'].join(String.fromCharCode(10)));");
    const build = fs + "if(readFileSync('order','utf8')!=='test>refresh>history')throw Error('order');writeFileSync('README.md','VERSION:'+readFileSync('data/sites.json','utf8'));";
    write(root, 'scripts/build.mjs', build.replace('VERSION', 'old-build'));
    commit(root, 'add pipeline');
    git(root, 'push', 'origin', 'main');
    git(competitor, 'pull', '--ff-only');
    let attempts = 0;
    const result = publishRefresh({ root, beforePush: (_, attempt) => {
      attempts++;
      if (attempt !== 1) return;
      write(competitor, 'scripts/build.mjs', build.replace('VERSION', 'new-build'));
      write(competitor, 'data/sites.json', 'new-data');
      commit(competitor, 'change build and source');
      git(competitor, 'push', 'origin', 'main');
    } });
    try {
      assert.equal(attempts, 2);
      assert.equal(result.pushed, '1');
      assert.equal(result.major, '0');
      assert.equal(git(remote, 'show', 'main:README.md'), 'new-build:new-data');
      assert.equal(git(remote, 'show', 'main:data/live.json'), 'fresh');
      assert.ok(!git(remote, 'ls-tree', '--name-only', 'main').split(/\r?\n/).includes('order'), 'stage only generated paths');
    } finally { removeRefreshWorktree(root, result.worktree); }
  }));

  test('刷新竞争：按新模板与资料重新生成，历史和通知素材来自成功一轮', () => fixture(({ root, remote, competitor }) => {
    let attempts = 0;
    let firstWorktree;
    const result = publishRefresh({ root, generate: (dir, attempt) => {
      attempts++;
      if (attempt === 1) firstWorktree = dir;
      return generate(dir, attempt);
    }, beforePush: (_, attempt) => {
      if (attempt !== 1) return;
      write(competitor, 'template.txt', 'new-template');
      write(competitor, 'data/sites.json', 'new-site');
      commit(competitor, 'edit template and source data');
      git(competitor, 'push', 'origin', 'main');
    } });
    try {
      assert.equal(attempts, 2);
      assert.equal(result.pushed, '1');
      assert.equal(result.tag, 'test-2');
      assert.equal(result.major, '2');
      assert.equal(read(result.worktree, '.tmp/release-notes.md'), 'notes-2');
      assert.equal(git(remote, 'show', 'main:README.md'), 'new-template/new-site');
      assert.equal(git(remote, 'show', 'main:data/history.json'), 'history-2-new-template/new-site');
      assert.equal(git(remote, 'rev-parse', 'main'), result.commit);
      assert.equal(read(root, 'README.md'), 'old', 'caller checkout is untouched');
      assert.equal(git(root, 'status', '--porcelain'), '');
      assert.ok(!git(root, 'worktree', 'list', '--porcelain').includes(firstWorktree));
    } finally { removeRefreshWorktree(root, result.worktree); }
  }));

  test('无变更不发布，也不保留上一轮通知标记或临时工作区', () => fixture(({ root }) => {
    const result = publishRefresh({ root, generate: () => ({ major: '99', tag: 'stale' }) });
    assert.deepEqual(result, { pushed: '0', major: '0' });
    assert.equal((git(root, 'worktree', 'list', '--porcelain').match(/worktree /g) ?? []).length, 1);
  }));

  test('传输失败且远端没移动时立即失败，不用旧产物重试', () => fixture(({ root, base }) => {
    git(root, 'config', 'remote.origin.pushurl', path.join(base, 'missing.git'));
    let attempts = 0;
    assert.throws(() => publishRefresh({ root, generate: (dir, attempt) => {
      attempts++; return generate(dir, attempt);
    } }), /Push failed without a competing update/);
    assert.equal(attempts, 1);
    assert.equal((git(root, 'worktree', 'list', '--porcelain').match(/worktree /g) ?? []).length, 1);
  }));

  test('远端持续变化时有界重试，保留远端人工更新', () => fixture(({ root, remote, competitor }) => {
    assert.throws(() => publishRefresh({ root, maxAttempts: 2, generate, beforePush: (_, attempt) => {
      write(competitor, 'template.txt', `human-${attempt}`);
      commit(competitor, `human ${attempt}`);
      git(competitor, 'push', 'origin', 'main');
    } }), /stopped after 2 attempts/);
    assert.equal(git(remote, 'show', 'main:template.txt'), 'human-2');
    assert.equal(git(remote, 'show', 'main:README.md'), 'old');
    assert.equal((git(root, 'worktree', 'list', '--porcelain').match(/worktree /g) ?? []).length, 1);
  }));

  test('生成失败不提交、不发布，清理临时工作区', () => fixture(({ root, remote }) => {
    const before = git(remote, 'rev-parse', 'main');
    assert.throws(() => publishRefresh({ root, generate: () => { throw new Error('build failed'); } }), /build failed/);
    assert.equal(git(remote, 'rev-parse', 'main'), before);
    assert.equal((git(root, 'worktree', 'list', '--porcelain').match(/worktree /g) ?? []).length, 1);
  }));
}
