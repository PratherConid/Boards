import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { join } from "node:path";

export interface Launch {
  readonly executable: string;
  readonly args: readonly string[];
  readonly cwd: string;
}

function environment(cwd: string) {
  // Keep system paths and GPU device selection. Account credentials, proxy
  // settings, preload hooks and other server secrets stay in the parent.
  const env: NodeJS.ProcessEnv = {};
  for (const key of ["PATH", "SystemRoot", "WINDIR", "SystemDrive", "LANG", "LC_ALL", "LD_LIBRARY_PATH",
    "CUDA_VISIBLE_DEVICES", "HIP_VISIBLE_DEVICES", "ROCR_VISIBLE_DEVICES", "OMP_NUM_THREADS"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return {
    ...env, HOME: cwd, USERPROFILE: cwd, APPDATA: cwd, LOCALAPPDATA: cwd,
    TMP: cwd, TEMP: cwd, TMPDIR: cwd, XDG_CACHE_HOME: cwd, XDG_DATA_HOME: cwd,
    CUDA_CACHE_PATH: join(cwd, "cuda-cache"), NVIDIA_DRIVER_CAPABILITIES: process.env.NVIDIA_DRIVER_CAPABILITIES,
  };
}

interface Reply {
  readonly end: string;
  readonly resolve: (text: string) => void;
  readonly reject: (reason: Error) => void;
}

/** One framed request at a time. A lost reply invalidates the entire stream. */
export class EngineProcess {
  private readonly child: ChildProcessWithoutNullStreams;
  private output = "";
  private diagnostic = "";
  private pending?: Reply;
  private stopped = false;
  private readonly closed: Promise<void>;

  constructor({ executable, args, cwd }: Launch) {
    const child = this.child = spawn(executable, args, {
      cwd, env: environment(cwd), windowsHide: true, shell: false, stdio: "pipe",
    });
    this.closed = new Promise(resolve => child.once("close", () => resolve()));
    child.on("error", error => this.fail("Could not start the external engine.", error));
    child.on("exit", () => this.fail("The external engine exited unexpectedly."));
    child.stdin.on("error", error => this.fail("Lost the external engine input stream.", error));
    child.stdout.on("error", error => this.fail("Lost the external engine output stream.", error));
    child.stderr.on("error", error => this.fail("Lost the external engine diagnostic stream.", error));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      this.diagnostic = (this.diagnostic + chunk).slice(-4096);
    });
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => this.receive(chunk));
  }

  get alive() { return !this.stopped; }

  exchange(line: string, end: string) {
    if (this.stopped || this.pending) throw new Error("The external engine is unavailable.");
    if (/[\r\n\0]/.test(line)) throw new Error("Invalid external engine command.");
    return new Promise<string>((resolve, reject) => {
      this.pending = { resolve, reject, end };
      this.child.stdin.write(line + "\n");
    });
  }

  private receive(chunk: string) {
    if (this.stopped) return;
    const reply = this.pending;
    this.output += chunk.replaceAll("\r", "");
    if (!reply || this.output.length > 65536) return this.fail("Unexpected external engine output.");
    const index = this.output.indexOf(reply.end);
    if (index < 0) return;
    if (index + reply.end.length !== this.output.length) return this.fail("Unexpected extra external engine reply.");
    const text = this.output.slice(0, index);
    this.output = "";
    this.pending = undefined;
    reply.resolve(text);
  }

  private fail(message: string, cause?: Error) {
    if (this.stopped) return;
    console.warn(message, cause ?? this.diagnostic.trim());
    void this.close(message);
  }

  close(message = "The external search was stopped.") {
    if (!this.stopped) {
      this.stopped = true;
      this.pending?.reject(new Error(message));
      this.pending = undefined;
      this.child.kill("SIGKILL");
    }
    return this.closed;
  }
}
