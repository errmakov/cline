import { describe, expect, it } from "vitest";
import type { ChatEntry } from "../types";
import { MAX_BUFFERED_LINES } from "../types";
import {
	appendTranscriptEntry,
	nextUsageTokenDisplay,
	replaceTranscriptEntries,
	type TranscriptBuffer,
} from "./session-context";

describe("nextUsageTokenDisplay", () => {
	it("uses streaming input tokens as an absolute context size", () => {
		let displayedTokens = 0;

		displayedTokens = nextUsageTokenDisplay(displayedTokens, {
			inputTokens: 633_000,
			outputTokens: 31_000,
		});
		displayedTokens = nextUsageTokenDisplay(displayedTokens, {
			inputTokens: 934_000,
			outputTokens: 266_000,
		});

		expect(displayedTokens).toBe(934_000);
	});

	it("ignores output-only usage events for the context size display", () => {
		expect(
			nextUsageTokenDisplay(633_000, {
				outputTokens: 31_000,
			}),
		).toBe(633_000);
	});
});

describe("transcript buffer", () => {
	const status = (text: string): ChatEntry => ({ kind: "status", text });
	const absoluteIndexOf = (buffer: TranscriptBuffer, entry: ChatEntry) =>
		buffer.startIndex + buffer.entries.indexOf(entry);

	it("keeps an entry's absolute index when appends trim the oldest entries", () => {
		const reasoning: ChatEntry = {
			kind: "reasoning",
			text: "thinking",
			streaming: false,
		};
		let buffer = replaceTranscriptEntries({ entries: [], startIndex: 0 }, [
			...Array.from({ length: MAX_BUFFERED_LINES - 1 }, (_, i) =>
				status(`${i}`),
			),
			reasoning,
		]);
		const before = absoluteIndexOf(buffer, reasoning);

		buffer = appendTranscriptEntry(buffer, status("next"));
		buffer = appendTranscriptEntry(buffer, status("after"));

		expect(buffer.entries).toHaveLength(MAX_BUFFERED_LINES);
		expect(buffer.entries.indexOf(reasoning)).toBe(MAX_BUFFERED_LINES - 3);
		expect(absoluteIndexOf(buffer, reasoning)).toBe(before);
	});

	it("does not reuse absolute indices after the transcript is replaced", () => {
		const buffer = appendTranscriptEntry(
			{ entries: [status("a")], startIndex: 3 },
			status("b"),
		);

		const replaced = replaceTranscriptEntries(buffer, [status("c")]);

		expect(replaced.startIndex).toBe(5);
		expect(replaced.entries).toEqual([status("c")]);
	});

	it("caps a replaced transcript to the newest entries", () => {
		const entries = Array.from({ length: MAX_BUFFERED_LINES + 2 }, (_, i) =>
			status(`${i}`),
		);

		const replaced = replaceTranscriptEntries(
			{ entries: [], startIndex: 0 },
			entries,
		);

		expect(replaced.entries).toEqual(entries.slice(2));
		expect(replaced.startIndex).toBe(2);
	});
});
