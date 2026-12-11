import type { AgentMode } from "@cline/core";
import type React from "react";
import {
	createContext,
	useCallback,
	useContext,
	useRef,
	useState,
} from "react";
import { getCliCompactionMode } from "../../utils/compaction-mode";
import type { CliCompactionMode } from "../../utils/types";
import type { ChatEntry, InlineStream, TuiProps } from "../types";
import { MAX_BUFFERED_LINES } from "../types";

interface SessionContextValue {
	entries: ChatEntry[];
	/** Session-wide position of entries[0]; see TranscriptBuffer. */
	entriesStartIndex: number;
	isRunning: boolean;
	isStreaming: boolean;
	abortRequested: boolean;
	hasSubmitted: boolean;
	uiMode: AgentMode;
	autoApproveAll: boolean;
	compactionMode: CliCompactionMode;
	lastTotalTokens: number;
	lastTotalCost: number;
	isExitRequested: boolean;

	appendEntry: (entry: ChatEntry) => void;
	updateLastEntry: (updater: (prev: ChatEntry) => ChatEntry) => void;
	updateEntry: (updater: (entry: ChatEntry) => ChatEntry) => void;
	closeInlineStream: () => void;
	activeInlineStreamRef: React.MutableRefObject<InlineStream>;

	setIsRunning: (v: boolean) => void;
	setIsStreaming: (v: boolean) => void;
	setAbortRequested: (v: boolean) => void;
	setHasSubmitted: (v: boolean) => void;
	setLastTotalTokens: (v: number) => void;
	setLastTotalCost: (v: number) => void;
	addUsageDelta: (usage: UsageDelta) => void;
	setUiMode: (mode: AgentMode) => void;
	toggleMode: () => void;
	toggleAutoApprove: () => void;
	setCompactionMode: (mode: CliCompactionMode) => void;
	requestExit: () => void;
	clearEntries: () => void;
	replaceEntries: (entries: ChatEntry[]) => void;
}

type UsageDelta = {
	inputTokens?: number;
	outputTokens?: number;
	cost?: number;
};

const SessionContext = createContext<SessionContextValue | null>(null);

export function useSession(): SessionContextValue {
	const ctx = useContext(SessionContext);
	if (!ctx) throw new Error("useSession must be within SessionProvider");
	return ctx;
}

export function nextUsageTokenDisplay(
	previousTotalTokens: number,
	usage: UsageDelta,
): number {
	const inputTokens = Math.max(0, usage.inputTokens ?? 0);
	return inputTokens > 0 ? inputTokens : previousTotalTokens;
}

/**
 * The rendered transcript keeps only the newest MAX_BUFFERED_LINES entries.
 * startIndex counts every entry that has left the front of the buffer, so
 * startIndex + i identifies an entry for as long as it is buffered and is
 * never reused for a different one. The transcript renders rows with this
 * index as their key: keying by the array index instead remounts every row
 * once the buffer is full, because each append shifts every entry down by
 * one, which collapses an expanded thinking block the user is reading.
 */
export interface TranscriptBuffer {
	entries: ChatEntry[];
	startIndex: number;
}

function capTranscript(
	entries: ChatEntry[],
	startIndex: number,
): TranscriptBuffer {
	const dropped = Math.max(0, entries.length - MAX_BUFFERED_LINES);
	return {
		entries: dropped > 0 ? entries.slice(dropped) : entries,
		startIndex: startIndex + dropped,
	};
}

export function appendTranscriptEntry(
	buffer: TranscriptBuffer,
	entry: ChatEntry,
): TranscriptBuffer {
	return capTranscript([...buffer.entries, entry], buffer.startIndex);
}

export function replaceTranscriptEntries(
	buffer: TranscriptBuffer,
	entries: ChatEntry[],
): TranscriptBuffer {
	return capTranscript(entries, buffer.startIndex + buffer.entries.length);
}

// For updates that keep every entry at its position, so startIndex holds.
function updateTranscriptEntries(
	buffer: TranscriptBuffer,
	update: (prev: ChatEntry[]) => ChatEntry[],
): TranscriptBuffer {
	const next = update(buffer.entries);
	return next === buffer.entries
		? buffer
		: { entries: next, startIndex: buffer.startIndex };
}

export function SessionProvider(props: {
	config: TuiProps["config"];
	initialEntries?: ChatEntry[];
	initialUsage?: {
		totalTokens: number;
		totalCost: number;
	};
	onRunningChange: TuiProps["onRunningChange"];
	onAutoApproveChange: TuiProps["onAutoApproveChange"];
	onCompactionModeChange: TuiProps["onCompactionModeChange"];
	onExit: TuiProps["onExit"];
	children: React.ReactNode;
}) {
	const {
		config,
		initialEntries,
		initialUsage,
		onRunningChange,
		onAutoApproveChange,
		onCompactionModeChange,
		onExit,
	} = props;

	const [transcript, setTranscript] = useState<TranscriptBuffer>(() =>
		capTranscript(initialEntries ?? [], 0),
	);
	const entries = transcript.entries;
	const setEntries = useCallback(
		(update: (prev: ChatEntry[]) => ChatEntry[]) => {
			setTranscript((prev) => updateTranscriptEntries(prev, update));
		},
		[],
	);
	const [isRunning, _setIsRunning] = useState(false);
	const [isStreaming, setIsStreaming] = useState(false);
	const [abortRequested, setAbortRequested] = useState(false);
	const [hasSubmitted, setHasSubmitted] = useState(
		(initialEntries?.length ?? 0) > 0,
	);
	const [uiMode, _setUiMode] = useState<AgentMode>(
		config.mode === "plan" ? "plan" : "act",
	);
	// Mirror for appendEntry: entries are appended from event-handler
	// callbacks that must see the mode at append time, not at closure time.
	const uiModeRef = useRef<AgentMode>(config.mode === "plan" ? "plan" : "act");
	const setUiMode = useCallback((mode: AgentMode) => {
		uiModeRef.current = mode;
		_setUiMode(mode);
	}, []);
	const initialAutoApproveAll = config.toolPolicies["*"]?.autoApprove !== false;
	const autoApproveAllRef = useRef(initialAutoApproveAll);
	const [autoApproveAll, _setAutoApproveAll] = useState(initialAutoApproveAll);
	const [compactionMode, _setCompactionMode] = useState<CliCompactionMode>(() =>
		getCliCompactionMode(config),
	);
	const [lastTotalTokens, setLastTotalTokens] = useState(
		() => initialUsage?.totalTokens ?? 0,
	);
	const [lastTotalCost, setLastTotalCost] = useState(
		() => initialUsage?.totalCost ?? 0,
	);
	const [isExitRequested, setIsExitRequested] = useState(false);

	const activeInlineStreamRef = useRef<InlineStream>(undefined);

	const setIsRunning = useCallback(
		(v: boolean) => {
			_setIsRunning(v);
			setAbortRequested(false);
			onRunningChange(v);
		},
		[onRunningChange],
	);

	const appendEntry = useCallback((entry: ChatEntry) => {
		const stamped = entry.mode ? entry : { ...entry, mode: uiModeRef.current };
		setTranscript((prev) => appendTranscriptEntry(prev, stamped));
	}, []);

	const updateLastEntry = useCallback(
		(updater: (prev: ChatEntry) => ChatEntry) => {
			setEntries((prev) => {
				if (prev.length === 0) return prev;
				const next = [...prev];
				next[next.length - 1] = updater(next[next.length - 1] as ChatEntry);
				return next;
			});
		},
		[setEntries],
	);

	const updateEntry = useCallback(
		(updater: (entry: ChatEntry) => ChatEntry) => {
			setEntries((prev) => {
				let changed = false;
				const next = prev.map((entry) => {
					const updated = updater(entry);
					if (updated !== entry) changed = true;
					return updated;
				});
				return changed ? next : prev;
			});
		},
		[setEntries],
	);

	const closeInlineStream = useCallback(() => {
		activeInlineStreamRef.current = undefined;
		setEntries((prev) => {
			if (prev.length === 0) return prev;
			const last = prev[prev.length - 1];
			if (
				last &&
				(last.kind === "assistant_text" ||
					last.kind === "reasoning" ||
					last.kind === "tool_call") &&
				last.streaming
			) {
				const next = [...prev];
				next[next.length - 1] = { ...last, streaming: false } as ChatEntry;
				return next;
			}
			return prev;
		});
	}, [setEntries]);

	const toggleMode = useCallback(() => {
		setUiMode(uiModeRef.current === "act" ? "plan" : "act");
	}, [setUiMode]);

	const toggleAutoApprove = useCallback(() => {
		const next = !autoApproveAllRef.current;
		autoApproveAllRef.current = next;
		onAutoApproveChange(next);
		_setAutoApproveAll(next);
	}, [onAutoApproveChange]);

	const setCompactionMode = useCallback(
		(mode: CliCompactionMode) => {
			_setCompactionMode(mode);
			void onCompactionModeChange(mode);
		},
		[onCompactionModeChange],
	);

	const requestExit = useCallback(() => {
		setIsExitRequested(true);
		setTimeout(() => onExit(), 0);
	}, [onExit]);

	const clearEntries = useCallback(() => {
		setTranscript((prev) => replaceTranscriptEntries(prev, []));
		setLastTotalTokens(0);
		setLastTotalCost(0);
	}, []);

	const addUsageDelta = useCallback((usage: UsageDelta) => {
		const nextTotalTokens = nextUsageTokenDisplay(0, usage);
		if (nextTotalTokens > 0) {
			setLastTotalTokens((prev) => nextUsageTokenDisplay(prev, usage));
		}
		const costDelta = usage.cost;
		if (
			typeof costDelta === "number" &&
			Number.isFinite(costDelta) &&
			costDelta > 0
		) {
			setLastTotalCost((prev) => prev + costDelta);
		}
	}, []);

	const replaceEntries = useCallback((nextEntries: ChatEntry[]) => {
		setTranscript((prev) => replaceTranscriptEntries(prev, nextEntries));
	}, []);

	const value: SessionContextValue = {
		entries,
		entriesStartIndex: transcript.startIndex,
		isRunning,
		isStreaming,
		abortRequested,
		hasSubmitted,
		uiMode,
		autoApproveAll,
		compactionMode,
		lastTotalTokens,
		lastTotalCost,
		isExitRequested,
		appendEntry,
		updateLastEntry,
		updateEntry,
		closeInlineStream,
		activeInlineStreamRef,
		setIsRunning,
		setIsStreaming,
		setAbortRequested,
		setHasSubmitted,
		setLastTotalTokens,
		setLastTotalCost,
		addUsageDelta,
		setUiMode,
		toggleMode,
		toggleAutoApprove,
		setCompactionMode,
		requestExit,
		clearEntries,
		replaceEntries,
	};

	return (
		<SessionContext.Provider value={value}>
			{props.children}
		</SessionContext.Provider>
	);
}
