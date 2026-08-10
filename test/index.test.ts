import { describe, expect, it } from "vitest";
import { buildPwshArgs, encodePwshCommand, getPwshOptionsFromEnv } from "../src/index.js";

describe("encodePwshCommand", () => {
	it("encodes commands as UTF-16LE base64", () => {
		expect(encodePwshCommand("Write-Output 'ok'")).toBe(
			Buffer.from("Write-Output 'ok'", "utf16le").toString("base64"),
		);
	});
});

describe("buildPwshArgs", () => {
	it("builds safe default pwsh arguments", () => {
		const args = buildPwshArgs("$PSVersionTable");

		expect(args.slice(0, 5)).toEqual([
			"-NoLogo",
			"-NoProfile",
			"-NonInteractive",
			"-ExecutionPolicy",
			"Bypass",
		]);
		expect(args.at(-2)).toBe("-EncodedCommand");
		expect(args.at(-1)).toBe(encodePwshCommand("$PSVersionTable"));
	});

	it("can omit optional switches", () => {
		expect(
			buildPwshArgs("Get-Date", {
				noLogo: false,
				noProfile: false,
				nonInteractive: false,
				executionPolicy: false,
			}),
		).toEqual(["-EncodedCommand", encodePwshCommand("Get-Date")]);
	});
});

describe("getPwshOptionsFromEnv", () => {
	it("parses environment variables", () => {
		expect(
			getPwshOptionsFromEnv({
				PI_PWSH_EXECUTABLE: "pwsh-preview",
				PI_PWSH_NO_PROFILE: "false",
				PI_PWSH_NON_INTERACTIVE: "yes",
				PI_PWSH_KILL_TREE: "0",
				PI_PWSH_EXECUTION_POLICY: "RemoteSigned",
			}),
		).toEqual({
			executable: "pwsh-preview",
			noProfile: false,
			nonInteractive: true,
			killTree: false,
			executionPolicy: "RemoteSigned",
		});
	});

	it("turns empty execution policy into omitted policy", () => {
		expect(getPwshOptionsFromEnv({ PI_PWSH_EXECUTION_POLICY: "" })).toEqual({ executionPolicy: false });
	});
});
