// 调用 docker / docker compose 的小封装：统一工作目录、报错信息和「引擎没起来」的提示。
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { stackDir } from './paths.mjs';

// Git Bash / PowerShell 里 docker 一般在 PATH；不在时退回 Docker Desktop 的固定安装位置
const DOCKER_CANDIDATES = [
  'docker',
  'C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe',
];

let dockerBin = null;

export function findDocker() {
  for (const candidate of DOCKER_CANDIDATES) {
    const result = spawnSync(candidate, ['--version'], { encoding: 'utf8' });
    if (result.status === 0) {
      dockerBin = candidate;
      return candidate;
    }
  }
  return null;
}

/** 确认 docker 可用且引擎在运行，返回可执行文件路径。 */
export function requireDocker() {
  const bin = dockerBin || findDocker();
  if (!bin) {
    throw new Error(
      '找不到 docker 命令。请先安装 Docker Desktop：pwsh -File scripts/test-env/install-docker-desktop.ps1 -InstallerPath <安装包路径>',
    );
  }
  const info = spawnSync(bin, ['info', '--format', '{{.ServerVersion}}'], { encoding: 'utf8' });
  if (info.status !== 0) {
    throw new Error('Docker 引擎没有在运行。请先打开 Docker Desktop，等左下角显示引擎运行中（绿色）后重试。');
  }
  dockerBin = bin;
  return bin;
}

/**
 * 运行一条 docker 命令。默认失败即抛错并带出 stderr；allowFail 时交给调用方看 status。
 * input 会作为 stdin 传给容器内进程（用于把引导脚本灌进 bash）。
 */
export function docker(args, options = {}) {
  const { input, allowFail = false } = options;
  const result = spawnSync(dockerBin, args, {
    cwd: stackDir,
    encoding: 'utf8',
    input,
    maxBuffer: 64 * 1024 * 1024,
    env: process.env,
  });
  if (result.error) throw result.error;
  if (result.status !== 0 && !allowFail) {
    const detail = (result.stderr || result.stdout || '').trim();
    throw new Error(`docker ${args.slice(0, 4).join(' ')} 失败（exit ${result.status}）\n${detail}`);
  }
  return result;
}

/** docker compose，固定使用 deploy/supabase-test/docker-compose.yml。 */
export function compose(args, options) {
  return docker(['compose', ...args], options);
}
