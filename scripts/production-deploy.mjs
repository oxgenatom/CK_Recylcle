import { readFile, writeFile, appendFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const repository = 'oxgenatom/CK_Recylcle';
export const branch = 'feat/receiving-app';
export const domain = 'ck-recycle.vercel.app';
export const requiredJobs = ['test', 'Browser / mock', 'Browser / timeout', 'Browser / tenancy', 'Browser / flowaccount-settings', 'Browser / receipt-tenancy', 'Browser / recovery-and-mail'];
const shaPattern = /^[a-f0-9]{40}$/;
const digest = bytes => createHash('sha1').update(bytes).digest('hex');
const invariant = (ok, message) => { if (!ok) throw Error(message); };
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const git = (...args) => execFileSync('git', args, { maxBuffer: 32 * 1024 * 1024 });

export function requireSuccessfulCi(run, jobs, sha) {
  invariant(shaPattern.test(sha), 'invalid_commit');
  invariant(run.name === 'CI' && run.path?.split('@')[0] === '.github/workflows/ci.yml', 'wrong_workflow');
  invariant(run.event === 'push' && run.head_branch === branch && run.head_repository?.full_name === repository, 'untrusted_ci_origin');
  invariant(run.head_sha === sha && run.status === 'completed' && run.conclusion === 'success', 'ci_not_successful');
  invariant(requiredJobs.every(name => jobs.some(job => job.name === name)), 'ci_jobs_missing');
  invariant(jobs.length >= requiredJobs.length && jobs.every(job => job.status === 'completed' && job.conclusion === 'success'), 'ci_jobs_not_successful');
}

export function promotionAllowed(sha, latestSha, baselineId, activeId) {
  if (sha !== latestSha) return false;
  invariant(baselineId === activeId, 'production_changed_do_not_overwrite');
  return true;
}

export function deploymentFiles(sha, runGit = git) {
  invariant(shaPattern.test(sha), 'invalid_commit');
  const rows = runGit('ls-tree', '-rz', '--full-tree', sha).toString().split('\0').filter(Boolean);
  return rows.map(row => {
    const separator = row.indexOf('\t'), name = row.slice(separator + 1);
    const [mode, type, object] = row.slice(0, separator).split(' ');
    invariant(type === 'blob' && ['100644', '100755'].includes(mode), 'unsupported_git_entry_' + name);
    invariant(!/(^|\/)\.\.(\/|$)|^\//.test(name), 'unsafe_source_path');
    invariant(name === '.env.example' || !/(^|\/)\.env($|\.)|(^|\/)(\.git|\.local|\.vercel|node_modules|\.next[^/]*|test-results[^/]*|playwright-report)\//.test(name), 'private_file_committed_' + name);
    const bytes = runGit('cat-file', 'blob', object);
    return { path: name, uid: digest(bytes), bytes };
  });
}

export function sourceMap(tree) {
  const result = new Map();
  function walk(nodes, prefix = '') {
    for (const node of nodes) {
      const name = prefix + node.name;
      if (node.children) walk(node.children, name + '/');
      else if (node.uid && name.startsWith('src/')) result.set(name.slice(4), node.uid);
    }
  }
  walk(tree);
  return result;
}

export const isRuntime = name => /^(app|pages|public|styles|components|lib|migrations)\//.test(name) || ['package.json', 'package-lock.json', 'next.config.ts', 'tsconfig.json', 'vercel.json', 'Dockerfile.worker', 'scripts/submission-worker.ts', 'scripts/payment-notification-worker.ts'].includes(name);

export function verifySource(files, tree, runtimeOnly = false) {
  const actual = sourceMap(tree), expected = new Map(files.map(file => [file.path, file.uid]));
  for (const file of files) if (!runtimeOnly || isRuntime(file.path)) invariant(actual.get(file.path) === file.uid, 'deployment_source_mismatch_' + file.path);
  for (const name of actual.keys()) if (!runtimeOnly || isRuntime(name)) invariant(expected.has(name), 'unexpected_source_file_' + name);
}

async function jsonRequest(url, headers, body, method = body === undefined ? 'GET' : 'POST') {
  const response = await fetch(url, { method, headers: { ...headers, 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(30000) });
  const text = await response.text();
  let data; try { data = text ? JSON.parse(text) : {}; } catch { throw Error('invalid_api_response_' + response.status); }
  invariant(response.ok, 'api_http_' + response.status + '_' + (data.error?.code || 'request_failed'));
  return data;
}

function githubClient(token) {
  invariant(token, 'github_token_missing');
  return route => jsonRequest('https://api.github.com/repos/' + repository + route, { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' });
}

async function ciContext(env) {
  invariant(env.GITHUB_EVENT_NAME === 'workflow_run' && env.GITHUB_REPOSITORY === repository, 'not_a_trusted_workflow_run');
  const event = JSON.parse(await readFile(env.GITHUB_EVENT_PATH, 'utf8'));
  const trigger = event.workflow_run;
  invariant(trigger && Number.isSafeInteger(trigger.id) && shaPattern.test(trigger.head_sha), 'invalid_workflow_run');
  const gh = githubClient(env.GH_TOKEN);
  const run = await gh('/actions/runs/' + trigger.id), jobs = [];
  for (let page = 1; page <= 20; page++) {
    const data = await gh('/actions/runs/' + trigger.id + '/jobs?filter=latest&per_page=100&page=' + page);
    jobs.push(...data.jobs);
    if (data.jobs.length < 100) break;
    invariant(page < 20, 'too_many_ci_jobs');
  }
  requireSuccessfulCi(run, jobs, trigger.head_sha);
  invariant(git('rev-parse', 'HEAD').toString().trim() === trigger.head_sha, 'checkout_is_not_tested_commit');
  const latest = async () => (await gh('/commits/' + encodeURIComponent(branch))).sha;
  return { sha: trigger.head_sha, runId: trigger.id, latest };
}

async function output(env, name, value) {
  invariant(!/[\r\n]/.test(String(value)), 'invalid_output');
  if (env.GITHUB_OUTPUT) await appendFile(env.GITHUB_OUTPUT, name + '=' + value + '\n');
}

async function authenticate(env) {
  invariant(env.ACTIONS_ID_TOKEN_REQUEST_URL && env.ACTIONS_ID_TOKEN_REQUEST_TOKEN && env.VERCEL_OIDC_POLICY_ID, 'oidc_configuration_missing');
  const url = new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL);
  invariant(url.protocol === 'https:', 'invalid_oidc_url');
  url.searchParams.set('audience', 'https://github.com/oxgenatom');
  const response = await fetch(url, { headers: { Authorization: 'Bearer ' + env.ACTIONS_ID_TOKEN_REQUEST_TOKEN }, signal: AbortSignal.timeout(30000) });
  invariant(response.ok, 'github_oidc_request_failed');
  const { value } = await response.json();
  invariant(typeof value === 'string' && !/[\r\n]/.test(value), 'invalid_oidc_response');
  console.log('::add-mask::' + value);
  const body = new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange', client_id: 'cl_HYyOPBNtFMfHhaUn9L4QPfTZz6TP47bp', subject_token_type: 'urn:ietf:params:oauth:token-type:id_token', requested_token_type: 'urn:ietf:params:oauth:token-type:access_token', team_id_or_slug: env.VERCEL_ORG_ID, policy_id: env.VERCEL_OIDC_POLICY_ID, subject_token: value });
  const exchange = await fetch('https://api.vercel.com/login/oauth/token', { method: 'POST', body, signal: AbortSignal.timeout(30000) });
  const token = await exchange.json();
  invariant(exchange.ok && typeof token.access_token === 'string' && !/[\r\n]/.test(token.access_token), 'vercel_oidc_exchange_failed_' + (token.error || exchange.status));
  console.log('::add-mask::' + token.access_token);
  await appendFile(env.GITHUB_ENV, 'VERCEL_TOKEN=' + token.access_token + '\n');
  console.log('Authenticated with a short-lived project token.');
}

export async function deployTestedCommit(context, services) {
  const { sha, runId, latest } = context;
  const { api, filesAt, isAncestor, sleep = pause, now = Date.now, smoke, bootstrapDeployment, bootstrapSha, projectId } = services;
  if (await latest() !== sha) return { skipped: 'superseded_before_upload', sha };
  const baseline = await api('/v13/deployments/' + domain);
  const activeSha = baseline.meta?.validatedGitCommit || (baseline.id === bootstrapDeployment ? bootstrapSha : null);
  invariant(activeSha && shaPattern.test(activeSha), 'production_is_untracked_sync_git_before_deploy');
  invariant(isAncestor(activeSha, sha), 'production_commit_not_in_branch_history');
  verifySource(filesAt(activeSha), await api('/v6/deployments/' + baseline.id + '/files'), !baseline.meta?.validatedGitCommit);
  if (activeSha === sha) { await smoke(); return { skipped: 'already_live', sha, deployment: baseline.id, url: 'https://' + domain }; }
  const files = filesAt(sha);
  const staged = await api('/v13/deployments', { name: 'ck-recycle', project: projectId, target: 'production', autoAssignCustomDomains: false, files: files.map(file => ({ file: file.path, data: file.bytes.toString('base64'), encoding: 'base64' })), meta: { releaseMethod: 'github-actions-ci', validatedGitCommit: sha, ciRunId: String(runId), sourceDeployment: baseline.id }, projectSettings: { framework: 'nextjs' } });
  invariant(typeof staged.id === 'string' && staged.id.startsWith('dpl_'), 'invalid_deployment_id');
  const started = now();
  for (;;) {
    const state = await api('/v13/deployments/' + staged.id);
    if (state.readyState === 'READY') break;
    invariant(!['ERROR', 'CANCELED'].includes(state.readyState), 'vercel_build_' + state.readyState);
    invariant(now() - started < 7 * 60 * 1000, 'vercel_build_timeout_not_promoted');
    await sleep(5000);
  }
  verifySource(files, await api('/v6/deployments/' + staged.id + '/files'));
  const latestSha = await latest(), active = await api('/v13/deployments/' + domain);
  if (!promotionAllowed(sha, latestSha, baseline.id, active.id)) return { skipped: 'superseded_before_promotion', sha, stagedDeployment: staged.id };
  await api('/v10/projects/' + projectId + '/promote/' + staged.id, {});
  for (let attempt = 0; ; attempt++) {
    const live = await api('/v13/deployments/' + domain);
    if (live.id === staged.id) break;
    invariant(live.id === baseline.id && attempt < 20, 'unexpected_production_after_promotion');
    await sleep(2000);
  }
  await smoke();
  invariant((await api('/v13/deployments/' + domain)).id === staged.id, 'production_changed_during_smoke');
  return { sha, ciRunId: runId, deployment: staged.id, previousDeployment: baseline.id, url: 'https://' + domain, verifiedSourceFiles: files.length, sourceHashes: Object.fromEntries(files.map(file => [file.path, file.uid])), promoted: true };
}

async function liveSmoke() {
  for (const path of ['/', '/login', '/settings/receipts', '/payments/mine']) {
    let success = false;
    for (let attempt = 0; attempt < 3 && !success; attempt++) {
      const response = await fetch('https://' + domain + path, { signal: AbortSignal.timeout(20000) });
      const html = await response.text();
      success = response.status === 200 && html.includes('หน้ารับสินค้า') && html.includes('aria-label="กลับหน้าหลัก"');
      if (!success) await pause(2000);
    }
    invariant(success, 'live_page_failed_' + path);
  }
  for (const path of ['/api/receipts', '/api/payments', '/api/settings/flowaccount']) {
    const response = await fetch('https://' + domain + path, { signal: AbortSignal.timeout(20000) });
    await response.arrayBuffer(); invariant(response.status === 401, 'live_auth_failed_' + path);
  }
  const response = await fetch('https://' + domain, { signal: AbortSignal.timeout(20000) }), html = await response.text();
  let css = '';
  for (const match of html.matchAll(/href="([^\"]+\.css(?:\?[^\"]*)?)"/g)) {
    const url = new URL(match[1].replaceAll('&amp;', '&'), 'https://' + domain);
    invariant(url.origin === 'https://' + domain, 'unexpected_css_origin');
    css += await (await fetch(url, { signal: AbortSignal.timeout(20000) })).text();
  }
  for (const token of ['.receipt-list-entry', '.draft-delete', 'white-space:nowrap']) invariant(css.includes(token), 'receipt_action_css_missing');
}

async function main(env = process.env) {
  const action = process.argv[2];
  if (action === 'authenticate') { await authenticate(env); return; }
  const context = await ciContext(env);
  if (action === 'preflight') {
    const eligible = await context.latest() === context.sha;
    await output(env, 'eligible', eligible); console.log(eligible ? 'All CI jobs passed for the latest commit.' : 'Skipped a superseded CI run.'); return;
  }
  invariant(action === 'deploy', 'explicit_deploy_action_required');
  invariant(env.VERCEL_TOKEN && /^team_[\w]+$/.test(env.VERCEL_ORG_ID || '') && /^prj_[\w]+$/.test(env.VERCEL_PROJECT_ID || ''), 'vercel_configuration_missing');
  const api = (route, body) => jsonRequest('https://api.vercel.com' + route + (route.includes('?') ? '&' : '?') + 'teamId=' + env.VERCEL_ORG_ID, { Authorization: 'Bearer ' + env.VERCEL_TOKEN }, body);
  const result = await deployTestedCommit(context, { api, filesAt: deploymentFiles, isAncestor: (old, next) => { try { git('merge-base', '--is-ancestor', old, next); return true; } catch { return false; } }, smoke: liveSmoke, bootstrapDeployment: env.VERCEL_BOOTSTRAP_DEPLOYMENT_ID, bootstrapSha: env.VERCEL_BOOTSTRAP_GIT_SHA, projectId: env.VERCEL_PROJECT_ID });
  await writeFile('deployment-proof.json', JSON.stringify({ checkedAt: new Date().toISOString(), ...result }, null, 2));
  if (result.url) await output(env, 'url', result.url);
  if (env.GITHUB_STEP_SUMMARY) await appendFile(env.GITHUB_STEP_SUMMARY, `## Production deployment\n\nCommit: \`${result.sha}\`\n\n${result.promoted ? 'Published' : 'Skipped: ' + result.skipped} ${result.url || ''}\n\nDeployment: \`${result.deployment || result.stagedDeployment || 'none'}\`\n`);
  console.log(JSON.stringify({ sha: result.sha, deployment: result.deployment, promoted: result.promoted, skipped: result.skipped, verifiedSourceFiles: result.verifiedSourceFiles }));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
