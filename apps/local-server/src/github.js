import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fault } from './files.js';

// GitHub accounts this computer is signed in to (the GitHub CLI's keyring), their repositories, and the git credential for cloning with one of them.
// Tokens stay in this process: the browser only ever sees logins and repository facts.
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO_LIST_TTL = 60_000;
const PROJECT_REMOTES_TTL = 10_000;

const exec = (file, args, { env = {}, timeout = 15_000, maxBuffer = 64 * 1024 * 1024 } = {}) => new Promise(resolve => {
  execFile(file, args, { timeout, maxBuffer, windowsHide: true, env: { ...process.env, ...env, GH_PROMPT_DISABLED: '1', GIT_TERMINAL_PROMPT: '0', NO_COLOR: '1' } },
    (error, stdout, stderr) => resolve({ error, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') }));
});

// A desktop app often starts with a short PATH (no Homebrew), so look where gh is usually installed too.
export async function findGh({ env = process.env, exists = file => fs.access(file).then(() => true, () => false), platform = process.platform } = {}) {
  const name = platform === 'win32' ? 'gh.exe' : 'gh';
  const dirs = [...(env.PATH || '').split(path.delimiter).filter(Boolean), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', path.join(os.homedir(), '.local', 'bin'),
    ...(platform === 'win32' ? [path.join(env.ProgramFiles || 'C:\\Program Files', 'GitHub CLI')] : [])];
  for (const dir of dirs) { const file = path.join(dir, name); if (await exists(file)) return file; }
  return null;
}

export function parseAccounts(json) {
  let hosts;
  try { hosts = JSON.parse(json)?.hosts?.['github.com']; } catch { return []; }
  if (!Array.isArray(hosts)) return [];
  const seen = new Set();
  return hosts.filter(item => item?.state === 'success' && typeof item.login === 'string' && LOGIN.test(item.login) && !seen.has(item.login) && seen.add(item.login))
    .map(item => ({ login: item.login, active: item.active === true }));
}

// One JSON object per line (gh --jq '… | @json'); a line that does not parse is skipped.
export function parseRepos(output) {
  const repos = [];
  for (const line of output.split('\n')) {
    if (!line.trim()) continue;
    let item; try { item = JSON.parse(line); } catch { continue; }
    if (typeof item?.fullName !== 'string' || !item.fullName.includes('/')) continue;
    repos.push({
      fullName: item.fullName, owner: item.fullName.split('/')[0], name: item.fullName.split('/').slice(1).join('/'),
      description: typeof item.description === 'string' ? item.description : '', private: item.private === true, fork: item.fork === true, archived: item.archived === true,
      pushedAt: typeof item.pushedAt === 'string' ? item.pushedAt : ''
    });
  }
  return repos;
}

// `owner/repo` (lower case, GitHub names are case-insensitive) of a git remote that points at github.com, in any of its spellings; null for anything else.
export function parseGithubRemote(url) {
  const match = /^(?:(?:https?|ssh|git):\/\/(?:[^@/]+@)?(?:www\.)?github\.com(?::\d+)?\/|(?:[^@/\s]+@)?github\.com:)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i.exec(String(url ?? '').trim());
  return match && match[2] !== '.' && match[2] !== '..' ? `${match[1]}/${match[2]}`.toLowerCase() : null;
}

export function createGithub({ run = exec, find = findGh, now = Date.now } = {}) {
  const cache = new Map();
  // Looked up every time: gh may be installed (or signed in) while the app runs, and the lookup is a few file checks.
  const gh = () => find();
  async function accounts() {
    const file = await gh();
    if (!file) return { installed: false, accounts: [] };
    const { stdout } = await run(file, ['auth', 'status', '--hostname', 'github.com', '--json', 'hosts']);
    return { installed: true, accounts: parseAccounts(stdout) };
  }
  async function known(login) {
    if (typeof login !== 'string' || !LOGIN.test(login)) throw fault('INVALID_ACCOUNT', 'GitHub 계정 이름이 올바르지 않습니다.');
    const found = await accounts();
    if (!found.accounts.some(item => item.login === login)) throw fault('ACCOUNT_NOT_FOUND', `${login} 계정으로 로그인되어 있지 않습니다. 터미널에서 gh auth login 을 실행하세요.`, 404);
    return found;
  }
  async function token(login) {
    await known(login);
    const { error, stdout } = await run(await gh(), ['auth', 'token', '--hostname', 'github.com', '--user', login]);
    const value = stdout.trim();
    if (error || !value) throw fault('TOKEN_UNAVAILABLE', `${login} 계정의 인증 정보를 읽지 못했습니다. gh auth login 으로 다시 로그인하세요.`);
    return value;
  }
  // Every repository the account can clone: its own, those it collaborates on and its organizations', most recently pushed first.
  async function repos(login, { force = false } = {}) {
    const hit = cache.get(login);
    if (!force && hit && now() - hit.at < REPO_LIST_TTL) return hit.repos;
    const secret = await token(login);
    const query = 'user/repos?per_page=100&sort=pushed&affiliation=owner,collaborator,organization_member';
    const jq = '.[] | {fullName: .full_name, description: .description, private: .private, fork: .fork, archived: .archived, pushedAt: .pushed_at} | @json';
    const { error, stdout, stderr } = await run(await gh(), ['api', '--hostname', 'github.com', '--paginate', query, '--jq', jq], { env: { GH_TOKEN: secret }, timeout: 120_000 });
    const list = parseRepos(stdout);
    if (error && !list.length) throw fault('GITHUB_API_FAILED', `${login} 계정의 저장소 목록을 불러오지 못했습니다.\n${stderr.replace(secret, '***').trim().slice(-300)}`);
    cache.set(login, { at: now(), repos: list });
    return list;
  }
  // `git clone` options that authenticate as `login` without touching the global git configuration; the token goes through the environment, never the command line.
  async function cloneAuth(login) {
    const secret = await token(login);
    return {
      args: ['-c', 'credential.helper=', '-c', 'credential.helper=!f() { echo username=x-access-token; echo "password=$ADE_GITHUB_TOKEN"; }; f'],
      env: { ADE_GITHUB_TOKEN: secret }
    };
  }
  // Which known projects (folders) are clones of which GitHub repositories: { 'owner/repo': [root, ...] }, read from every remote of each folder.
  const remotes = new Map();
  async function remoteRepos(root) {
    const hit = remotes.get(root);
    if (hit && now() - hit.at < PROJECT_REMOTES_TTL) return hit.names;
    const { stdout } = await run('git', ['-C', root, 'config', '--get-regexp', '^remote\\..*\\.url$'], { timeout: 4000, maxBuffer: 64 * 1024 });
    const names = [...new Set(stdout.split('\n').map(line => parseGithubRemote(line.split(/\s+/).slice(1).join(' '))).filter(Boolean))];
    remotes.set(root, { at: now(), names });
    return names;
  }
  async function linked(roots) {
    const found = {};
    for (let at = 0; at < roots.length; at += 8) {
      await Promise.all(roots.slice(at, at + 8).map(async root => {
        for (const name of await remoteRepos(root).catch(() => [])) (found[name] ??= []).push(root);
      }));
    }
    return found;
  }
  return { accounts, repos, cloneAuth, linked };
}
