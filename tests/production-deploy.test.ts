import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { deploymentFiles, deployTestedCommit, requireSuccessfulCi, requiredJobs, repository, branch, verifySource } from '../scripts/production-deploy.mjs';

const oldSha = 'a'.repeat(40), sha = 'b'.repeat(40), newerSha = 'c'.repeat(40);
const file = (path: string, content: string) => ({ path, bytes: Buffer.from(content), uid: createHash('sha1').update(content).digest('hex') });
const oldFiles = [file('app/page.tsx', 'old'), file('vercel.json', '{}')];
const newFiles = [file('app/page.tsx', 'new'), file('vercel.json', '{}'), file('docs/release.md', 'release')];
const tree = (files: typeof oldFiles) => [{ name: 'src', children: files.map(f => ({ name: f.path, uid: f.uid })) }];
function successfulCi() {
  return { name: 'CI', path: '.github/workflows/ci.yml', event: 'push', head_branch: branch, head_repository: { full_name: repository }, head_sha: sha, status: 'completed', conclusion: 'success' };
}
const passedJobs = () => requiredJobs.map((name: string) => ({ name, status: 'completed', conclusion: 'success' }));

test('only a complete successful CI push for the exact repository, workflow, branch and SHA is accepted', () => {
  requireSuccessfulCi(successfulCi(), passedJobs(), sha);
  for (const patch of [{ conclusion: 'failure' }, { status: 'in_progress' }, { event: 'pull_request' }, { head_branch: 'other' }, { head_repository: { full_name: 'fork/repo' } }, { head_sha: oldSha }, { path: '.github/workflows/other.yml' }]) {
    assert.throws(() => requireSuccessfulCi({ ...successfulCi(), ...patch }, passedJobs(), sha));
  }
  assert.throws(() => requireSuccessfulCi(successfulCi(), passedJobs().slice(1), sha), /ci_jobs_missing/);
  for (const conclusion of ['failure', 'skipped', 'cancelled']) {
    const jobs = passedJobs(); jobs[2].conclusion = conclusion;
    assert.throws(() => requireSuccessfulCi(successfulCi(), jobs, sha), /ci_jobs_not_successful/);
  }
});

test('uploads committed blob bytes and rejects secret files and symlinks', () => {
  const readGit = (...args: string[]) => args[0] === 'ls-tree' ? Buffer.from('100644 blob abc\tapp/page.tsx\0') : Buffer.from('committed');
  assert.deepEqual(deploymentFiles(sha, readGit), [file('app/page.tsx', 'committed')]);
  for (const entry of ['100644 blob abc\t.env.production\0', '120000 blob abc\tapp/link\0', '160000 commit abc\tmodule\0']) {
    assert.throws(() => deploymentFiles(sha, () => Buffer.from(entry)));
  }
});

test('source verification rejects changed, missing and unexpected runtime files', () => {
  verifySource(newFiles, tree(newFiles));
  assert.throws(() => verifySource(newFiles, tree(oldFiles)), /deployment_source_mismatch/);
  assert.throws(() => verifySource(newFiles, tree([...newFiles, file('lib/extra.ts', 'unexpected')])), /unexpected_source_file/);
  assert.throws(() => verifySource(newFiles, tree([...newFiles, file('docs/extra.md', 'unexpected')])), /unexpected_source_file/);
});

function harness(options: { staleAt?: number; drift?: boolean; sourceMismatch?: boolean; buildFailure?: boolean; unmanaged?: boolean; ancestor?: boolean; alreadyLive?: boolean; bootstrap?: boolean } = {}) {
  const calls: { route: string; body?: any }[] = [];
  let latestCalls = 0, aliasCalls = 0, promoted = false, smokeCalls = 0;
  const baseline = { id: 'dpl_old', meta: options.unmanaged || options.bootstrap ? {} : { validatedGitCommit: options.alreadyLive ? sha : oldSha } };
  const api = async (route: string, body?: any): Promise<any> => {
    calls.push({ route, body });
    if (route.endsWith('/ck-recycle.vercel.app')) {
      aliasCalls++;
      return promoted ? { id: 'dpl_new' } : options.drift && aliasCalls > 1 ? { id: 'dpl_other' } : baseline;
    }
    if (route === '/v6/deployments/dpl_old/files') return tree(options.alreadyLive ? newFiles : oldFiles);
    if (route === '/v13/deployments' && body) return { id: 'dpl_new' };
    if (route === '/v13/deployments/dpl_new') return { readyState: options.buildFailure ? 'ERROR' : 'READY' };
    if (route === '/v6/deployments/dpl_new/files') return tree(options.sourceMismatch ? oldFiles : newFiles);
    if (route === '/v10/projects/prj_test/promote/dpl_new') { promoted = true; return {}; }
    throw Error('Unexpected API: ' + route);
  };
  return {
    calls,
    run: () => deployTestedCommit({ sha, runId: 123, latest: async () => ++latestCalls === options.staleAt ? newerSha : sha }, { api, filesAt: (value: string) => value === oldSha ? oldFiles : newFiles, isAncestor: () => options.ancestor !== false, smoke: async () => { smokeCalls++; }, projectId: 'prj_test', ...(options.bootstrap ? { bootstrapDeployment: 'dpl_old', bootstrapSha: oldSha } : {}) }),
    promoted: () => promoted,
    smokeCalls: () => smokeCalls,
  };
}

test('a superseded commit is skipped before accessing Vercel', async () => {
  const h = harness({ staleAt: 1 });
  assert.equal((await h.run()).skipped, 'superseded_before_upload');
  assert.equal(h.calls.length, 0);
});

test('a new commit arriving during build prevents promotion', async () => {
  const h = harness({ staleAt: 2 });
  assert.equal((await h.run()).skipped, 'superseded_before_promotion');
  assert.equal(h.promoted(), false);
});

for (const [description, option, error] of [
  ['production changed during build', { drift: true }, /production_changed/],
  ['Vercel source differs', { sourceMismatch: true }, /deployment_source_mismatch/],
  ['Vercel build fails', { buildFailure: true }, /vercel_build_ERROR/],
  ['production is not tracked in Git', { unmanaged: true }, /production_is_untracked/],
  ['production commit is not in branch history', { ancestor: false }, /production_commit_not_in_branch_history/],
] as const) {
  test(description + ' never promotes', async () => {
    const h = harness(option);
    await assert.rejects(h.run, error);
    assert.equal(h.promoted(), false);
  });
}

test('an already-live tested commit is checked without creating a deployment', async () => {
  const h = harness({ alreadyLive: true });
  assert.equal((await h.run()).skipped, 'already_live');
  assert.equal(h.calls.some(call => call.body), false);
  assert.equal(h.smokeCalls(), 1);
});

test('a verified successful release stages exact Git blobs, promotes once and records proof', async () => {
  const h = harness(), result = await h.run();
  assert.equal(result.promoted, true);
  assert.equal(result.sha, sha);
  assert.equal(result.verifiedSourceFiles, newFiles.length);
  assert.deepEqual(result.sourceHashes, Object.fromEntries(newFiles.map(f => [f.path, f.uid])));
  const upload = h.calls.find(call => call.route === '/v13/deployments')!.body;
  assert.equal(upload.autoAssignCustomDomains, false);
  assert.equal(upload.target, 'production');
  assert.deepEqual(upload.files, newFiles.map(f => ({ file: f.path, data: f.bytes.toString('base64'), encoding: 'base64' })));
  assert.equal(h.calls.filter(call => call.route.includes('/promote/')).length, 1);
  assert.equal(h.smokeCalls(), 1);
});

test('bootstrap accepts only the explicitly audited production deployment', async () => {
  assert.equal((await harness({ bootstrap: true }).run()).promoted, true);
  await assert.rejects(harness({ unmanaged: true }).run, /production_is_untracked/);
});
