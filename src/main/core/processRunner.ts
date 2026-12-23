import { spawn } from 'node:child_process';

export interface RunOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  signal?: AbortSignal;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
}

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  cancelled: boolean;
  spawnError?: string;
  durationMs: number;
}

export type Runner = (exe: string, args: string[], opts?: RunOptions) => Promise<RunResult>;

/** Kill a process and its children (Windows: taskkill /T /F, POSIX: SIGKILL to group). */
export function killTree(pid: number | undefined): void {
  if (!pid) return;
  try {
    if (process.platform === 'win32') {
      const tk = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore'
      });
      tk.on('error', () => {
        /* ignore */
      });
    } else {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        process.kill(pid, 'SIGKILL');
      }
    }
  } catch {
    /* ignore */
  }
}

/**
 * Run an executable without a shell. Output is decoded incrementally as UTF-8.
 * Never throws: spawn failures come back as `spawnError`.
 */
export function run(exe: string, args: string[], opts: RunOptions = {}): Promise<RunResult> {
  const started = Date.now();
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let cancelled = false;
    let settled = false;
    let timer: NodeJS.Timeout | undefined;

    const finish = (result: Omit<RunResult, 'stdout' | 'stderr' | 'timedOut' | 'cancelled' | 'durationMs'>): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      resolve({
        ...result,
        stdout,
        stderr,
        timedOut,
        cancelled,
        durationMs: Date.now() - started
      });
    };

    if (opts.signal?.aborted) {
      cancelled = true;
      resolve({ code: null, stdout: '', stderr: '', timedOut: false, cancelled: true, durationMs: 0 });
      return;
    }

    let child;
    try {
      child = spawn(exe, args, {
        cwd: opts.cwd,
        env: opts.env ?? process.env,
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      });
    } catch (err) {
      resolve({
        code: null,
        stdout: '',
        stderr: '',
        timedOut: false,
        cancelled: false,
        spawnError: err instanceof Error ? err.message : String(err),
        durationMs: 0
      });
      return;
    }

    const onAbort = (): void => {
      cancelled = true;
      killTree(child.pid);
    };
    opts.signal?.addEventListener('abort', onAbort, { once: true });

    if (opts.timeoutMs && opts.timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        killTree(child.pid);
      }, opts.timeoutMs);
    }

    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      stdout += chunk;
      opts.onStdout?.(chunk);
    });
    child.stderr?.on('data', (chunk: string) => {
      stderr += chunk;
      opts.onStderr?.(chunk);
    });

    child.on('error', (err) => {
      finish({ code: null, spawnError: err.message });
    });
    child.on('close', (code) => {
      finish({ code });
    });
  });
}
