import { EventEmitter } from "node:events";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";

class FakeChild extends EventEmitter {
	readonly stdout = new EventEmitter();
	readonly stderr = new EventEmitter();
	pid: number | undefined = 123;
}

async function loadWithSpawn(spawnMock = vi.fn(() => new FakeChild())) {
	vi.resetModules();
	vi.doMock("node:child_process", () => ({ spawn: spawnMock }));
	const mod = await import("../src/index.js");
	return { mod, spawnMock };
}

describe("createPwshOperations", () => {
	it("spawns pwsh with encoded command and forwards stdout and stderr", async () => {
		const child = new FakeChild();
		const { mod, spawnMock } = await loadWithSpawn(vi.fn(() => child));
		const chunks: string[] = [];

		const promise = mod
			.createPwshOperations({ executable: "pwsh-test", env: { EXTRA: "ok" } })
			.exec("Write-Output ok", "/tmp/work", {
				onData: (data) => chunks.push(data.toString()),
				env: { LOCAL: "yes" },
			});

		child.stdout.emit("data", "out");
		child.stderr.emit("data", Buffer.from("err"));
		child.emit("close", 7);

		await expect(promise).resolves.toEqual({ exitCode: 7 });
		expect(chunks).toEqual(["out", "err"]);
		expect(spawnMock).toHaveBeenCalledWith(
			"pwsh-test",
			expect.arrayContaining(["-EncodedCommand", mod.encodePwshCommand("Write-Output ok")]),
			expect.objectContaining({
				cwd: "/tmp/work",
				stdio: ["ignore", "pipe", "pipe"],
				windowsHide: true,
			}),
		);
		const spawnOptions = (spawnMock.mock.calls[0] as unknown[] | undefined)?.[2] as
			| { env?: NodeJS.ProcessEnv }
			| undefined;
		expect(spawnOptions?.env).toMatchObject({ EXTRA: "ok", LOCAL: "yes" });
	});

	it("rejects when spawn emits an error", async () => {
		const child = new FakeChild();
		const { mod } = await loadWithSpawn(vi.fn(() => child));

		const promise = mod.createPwshOperations().exec("bad", process.cwd(), { onData: () => undefined });
		child.emit("error", new Error("spawn failed"));
		child.emit("close", 1);

		await expect(promise).rejects.toThrow("spawn failed");
	});

	it("rejects immediately when signal is already aborted", async () => {
		const { mod, spawnMock } = await loadWithSpawn();
		const controller = new AbortController();
		controller.abort();

		await expect(
			mod.createPwshOperations().exec("never", process.cwd(), {
				onData: () => undefined,
				signal: controller.signal,
			}),
		).rejects.toThrow("aborted");
		expect(spawnMock).not.toHaveBeenCalled();
	});

	it("rejects when output handler throws and kills the child", async () => {
		const child = new FakeChild();
		const { mod } = await loadWithSpawn(vi.fn(() => child));
		const killSpy = vi.spyOn(process, "kill").mockImplementation(() => true);

		const promise = mod.createPwshOperations({ killTree: false }).exec("boom", process.cwd(), {
			onData: () => {
				throw new Error("reader failed");
			},
		});

		child.stdout.emit("data", "out");
		child.emit("close", 1);

		await expect(promise).rejects.toThrow("reader failed");
		expect(killSpy).toHaveBeenCalledWith(123, "SIGTERM");
		killSpy.mockRestore();
	});

	it("kills and reports timeout", async () => {
		vi.useFakeTimers();
		const child = new FakeChild();
		const { mod } = await loadWithSpawn(vi.fn(() => child));
		const killSpy = vi.spyOn(process, "kill").mockImplementation(() => true);

		const promise = mod.createPwshOperations({ killTree: false }).exec("slow", process.cwd(), {
			onData: () => undefined,
			timeout: 1,
		});

		await vi.advanceTimersByTimeAsync(1_000);
		child.emit("close", null);

		await expect(promise).rejects.toThrow("timeout:1");
		expect(killSpy).toHaveBeenCalledWith(123, "SIGTERM");
		killSpy.mockRestore();
		vi.useRealTimers();
	});

	it("kills and reports abort", async () => {
		const child = new FakeChild();
		const { mod } = await loadWithSpawn(vi.fn(() => child));
		const killSpy = vi.spyOn(process, "kill").mockImplementation(() => true);
		const controller = new AbortController();

		const promise = mod.createPwshOperations({ killTree: false }).exec("stop", process.cwd(), {
			onData: () => undefined,
			signal: controller.signal,
		});

		controller.abort();
		child.emit("close", null);

		await expect(promise).rejects.toThrow("aborted");
		expect(killSpy).toHaveBeenCalledWith(123, "SIGTERM");
		killSpy.mockRestore();
	});

	it("ignores kill failures", async () => {
		const child = new FakeChild();
		const { mod } = await loadWithSpawn(vi.fn(() => child));
		const killSpy = vi.spyOn(process, "kill").mockImplementation(() => {
			throw new Error("already gone");
		});

		const promise = mod.createPwshOperations({ killTree: false }).exec("gone", process.cwd(), {
			onData: () => {
				throw new Error("reader failed");
			},
		});

		child.stdout.emit("data", "out");
		child.emit("close", 1);

		await expect(promise).rejects.toThrow("reader failed");
		killSpy.mockRestore();
	});

	it("forces kill after graceful termination delay", async () => {
		vi.useFakeTimers();
		const child = new FakeChild();
		const { mod } = await loadWithSpawn(vi.fn(() => child));
		const killSpy = vi
			.spyOn(process, "kill")
			.mockImplementationOnce(() => true)
			.mockImplementationOnce(() => {
				throw new Error("already gone");
			});
		const controller = new AbortController();

		const promise = mod.createPwshOperations({ killTree: false }).exec("force", process.cwd(), {
			onData: () => undefined,
			signal: controller.signal,
		});

		controller.abort();
		await vi.advanceTimersByTimeAsync(2_000);
		child.emit("close", null);

		await expect(promise).rejects.toThrow("aborted");
		expect(killSpy).toHaveBeenCalledTimes(2);
		killSpy.mockRestore();
		vi.useRealTimers();
	});

	it("uses taskkill for Windows process-tree termination", async () => {
		const child = new FakeChild();
		const killer = new EventEmitter();
		const platform = Object.getOwnPropertyDescriptor(process, "platform");
		const spawnMock = vi.fn().mockReturnValueOnce(child).mockReturnValueOnce(killer);
		Object.defineProperty(process, "platform", { value: "win32" });

		try {
			const { mod } = await loadWithSpawn(spawnMock);
			const controller = new AbortController();
			const promise = mod.createPwshOperations({ killTree: true }).exec("stop-tree", process.cwd(), {
				onData: () => undefined,
				signal: controller.signal,
			});

			controller.abort();
			killer.emit("error", new Error("taskkill missing"));
			child.emit("close", null);

			await expect(promise).rejects.toThrow("aborted");
			expect(spawnMock).toHaveBeenLastCalledWith("taskkill", ["/pid", "123", "/T", "/F"], {
				stdio: "ignore",
				windowsHide: true,
			});
		} finally {
			if (platform) Object.defineProperty(process, "platform", platform);
		}
	});
});

describe("pwshExtension", () => {
	it("registers user_bash operations and status command", async () => {
		const { mod } = await loadWithSpawn();
		const on = vi.fn();
		const registerCommand = vi.fn();

		mod.default({ on, registerCommand } as unknown as ExtensionAPI);

		expect(on).toHaveBeenCalledWith("user_bash", expect.any(Function));
		expect(on.mock.calls[0]?.[1]()).toEqual({
			operations: expect.objectContaining({ exec: expect.any(Function) }),
		});
		expect(registerCommand).toHaveBeenCalledWith(
			"pwsh-status",
			expect.objectContaining({
				description: "Show pi-pwsh extension settings",
				handler: expect.any(Function),
			}),
		);
	});

	it("status command notifies when UI exists", async () => {
		const { mod } = await loadWithSpawn();
		const registerCommand = vi.fn();
		const notify = vi.fn();

		mod.default({ on: vi.fn(), registerCommand } as unknown as ExtensionAPI);
		const command = (registerCommand.mock.calls[0] as unknown[] | undefined)?.[1] as
			| { handler: (args: string[], ctx: { hasUI: true; ui: { notify: typeof notify } }) => Promise<void> }
			| undefined;
		await command?.handler([], { hasUI: true, ui: { notify } });

		expect(notify).toHaveBeenCalledWith(expect.stringContaining("pi-pwsh: pwsh"), "info");
	});
});
