import { spawn } from "node:child_process";
import type { BashOperations, ExtensionAPI } from "@earendil-works/pi-coding-agent";

export interface PwshOptions {
	/** Executable to spawn. Defaults to `pwsh`. */
	executable?: string;
	/** Add `-NoLogo`. Defaults to true. */
	noLogo?: boolean;
	/** Add `-NoProfile`. Defaults to true. */
	noProfile?: boolean;
	/** Add `-NonInteractive`. Defaults to true. */
	nonInteractive?: boolean;
	/** Add `-ExecutionPolicy <value>`. Set false to omit. Defaults to `Bypass`. */
	executionPolicy?: string | false;
	/** Kill process tree on abort/timeout when possible. Defaults to true. */
	killTree?: boolean;
	/** Extra environment variables passed to pwsh. */
	env?: NodeJS.ProcessEnv;
}

export type ResolvedPwshOptions = Required<Omit<PwshOptions, "executionPolicy">> & {
	executionPolicy: string | false;
};

export const DEFAULT_PWSH_OPTIONS = {
	executable: "pwsh",
	noLogo: true,
	noProfile: true,
	nonInteractive: true,
	executionPolicy: "Bypass",
	killTree: true,
	env: {},
} as const satisfies ResolvedPwshOptions;

const TRUE_VALUES = new Set(["1", "true", "yes", "on"]);
const FALSE_VALUES = new Set(["0", "false", "no", "off"]);

function resolveOptions(options: PwshOptions = {}): ResolvedPwshOptions {
	return {
		executable: options.executable ?? DEFAULT_PWSH_OPTIONS.executable,
		noLogo: options.noLogo ?? DEFAULT_PWSH_OPTIONS.noLogo,
		noProfile: options.noProfile ?? DEFAULT_PWSH_OPTIONS.noProfile,
		nonInteractive: options.nonInteractive ?? DEFAULT_PWSH_OPTIONS.nonInteractive,
		executionPolicy: options.executionPolicy ?? DEFAULT_PWSH_OPTIONS.executionPolicy,
		killTree: options.killTree ?? DEFAULT_PWSH_OPTIONS.killTree,
		env: options.env ?? {},
	};
}

function parseBoolean(value: string | undefined): boolean | undefined {
	if (value === undefined) return undefined;
	const normalized = value.trim().toLowerCase();
	if (TRUE_VALUES.has(normalized)) return true;
	if (FALSE_VALUES.has(normalized)) return false;
	return undefined;
}

/** Read extension options from environment variables. */
export function getPwshOptionsFromEnv(env: NodeJS.ProcessEnv = process.env): PwshOptions {
	const options: PwshOptions = {};

	if (env.PI_PWSH_EXECUTABLE) options.executable = env.PI_PWSH_EXECUTABLE;

	const noLogo = parseBoolean(env.PI_PWSH_NO_LOGO);
	if (noLogo !== undefined) options.noLogo = noLogo;

	const noProfile = parseBoolean(env.PI_PWSH_NO_PROFILE);
	if (noProfile !== undefined) options.noProfile = noProfile;

	const nonInteractive = parseBoolean(env.PI_PWSH_NON_INTERACTIVE);
	if (nonInteractive !== undefined) options.nonInteractive = nonInteractive;

	const killTree = parseBoolean(env.PI_PWSH_KILL_TREE);
	if (killTree !== undefined) options.killTree = killTree;
	if (env.PI_PWSH_EXECUTION_POLICY !== undefined) {
		const policy = env.PI_PWSH_EXECUTION_POLICY.trim();
		options.executionPolicy = policy.length === 0 || policy.toLowerCase() === "false" ? false : policy;
	}

	return options;
}

/** Encode a PowerShell command for `-EncodedCommand` (UTF-16LE base64). */
export function encodePwshCommand(command: string): string {
	return Buffer.from(command, "utf16le").toString("base64");
}

/** Build argv for a PowerShell process. Exported for tests and advanced reuse. */
export function buildPwshArgs(command: string, options: PwshOptions = {}): string[] {
	const resolved = resolveOptions(options);
	const args: string[] = [];

	if (resolved.noLogo) args.push("-NoLogo");
	if (resolved.noProfile) args.push("-NoProfile");
	if (resolved.nonInteractive) args.push("-NonInteractive");
	if (resolved.executionPolicy !== false) args.push("-ExecutionPolicy", resolved.executionPolicy);

	args.push("-EncodedCommand", encodePwshCommand(command));
	return args;
}

class ProcessTerminator {
	#sigkillTimer: NodeJS.Timeout | undefined;

	terminate(pid: number | undefined, killTree: boolean): void {
		if (pid === undefined) return;

		if (process.platform === "win32" && killTree) {
			const killer = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
				stdio: "ignore",
				windowsHide: true,
			});
			killer.on("error", () => undefined);
			return;
		}

		try {
			process.kill(pid, "SIGTERM");
		} catch {
			return;
		}

		this.#sigkillTimer = setTimeout(() => {
			try {
				process.kill(pid, "SIGKILL");
			} catch {
				// Process already exited.
			}
		}, 2_000);
	}

	clear(): void {
		if (this.#sigkillTimer) clearTimeout(this.#sigkillTimer);
		this.#sigkillTimer = undefined;
	}
}

/** Create pi BashOperations backed by PowerShell 7 (`pwsh`). */
export function createPwshOperations(options: PwshOptions = {}): BashOperations {
	const resolved = resolveOptions(options);

	return {
		exec(command, cwd, { onData, signal, timeout, env }) {
			return new Promise((resolve, reject) => {
				if (signal?.aborted) {
					reject(new Error("aborted"));
					return;
				}

				const terminator = new ProcessTerminator();
				const child = spawn(resolved.executable, buildPwshArgs(command, resolved), {
					cwd,
					env: { ...process.env, ...resolved.env, ...env },
					stdio: ["ignore", "pipe", "pipe"],
					windowsHide: true,
				});

				let settled = false;
				let timedOut = false;

				const settle = (result: { exitCode: number | null } | Error): void => {
					if (settled) return;
					settled = true;
					if (timeoutId) clearTimeout(timeoutId);
					terminator.clear();
					signal?.removeEventListener("abort", onAbort);

					if (result instanceof Error) reject(result);
					else resolve(result);
				};

				const kill = (): void => terminator.terminate(child.pid, resolved.killTree);
				const onAbort = (): void => {
					kill();
				};
				const timeoutId = timeout
					? setTimeout(() => {
							timedOut = true;
							kill();
						}, timeout * 1_000)
					: undefined;

				signal?.addEventListener("abort", onAbort, { once: true });

				const forwardData = (data: Buffer | string): void => {
					try {
						onData(Buffer.isBuffer(data) ? data : Buffer.from(data));
					} catch (error) {
						kill();
						settle(error instanceof Error ? error : new Error(String(error)));
					}
				};

				child.stdout?.on("data", forwardData);
				child.stderr?.on("data", forwardData);
				child.on("error", (error) => settle(error));
				child.on("close", (code) => {
					if (signal?.aborted) settle(new Error("aborted"));
					else if (timedOut) settle(new Error(`timeout:${timeout}`));
					else settle({ exitCode: code });
				});
			});
		},
	};
}

export default function pwshExtension(pi: ExtensionAPI): void {
	const options = getPwshOptionsFromEnv();
	const pwsh = createPwshOperations(options);

	pi.on("user_bash", () => ({ operations: pwsh }));

	pi.registerCommand("pwsh-status", {
		description: "Show pi-pwsh extension settings",
		handler: async (_args, ctx) => {
			if (!ctx.hasUI) return;
			const resolved = resolveOptions(options);
			ctx.ui.notify(
				`pi-pwsh: ${resolved.executable} (profile=${resolved.noProfile ? "off" : "on"}, policy=${
					resolved.executionPolicy || "default"
				})`,
				"info",
			);
		},
	});
}
