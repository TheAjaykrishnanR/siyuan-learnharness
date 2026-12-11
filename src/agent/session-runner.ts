/**
 * Session Runner — orchestrates Prober -> Teacher -> Practitioner turns,
 * tool execution, question dock answering, probe_done handoff steers,
 * and automatic Knowledge Graph extraction.
 */

import {
    effectiveChatMode,
    titleFromPrompt,
    type ActiveChatMode,
    type ChatMode,
    type ChatRecord,
    type LhAssistantMessage,
    type LhMessage,
    type LhToolResultMessage,
    type NoteImageAttachment,
    type SideNoteIntent,
    type SideNoteThread,
    type UploadedFileAttachment,
} from "../core/contracts";
import { getGraph, type GraphDeps } from "../core/graph";
import {
    activeProblemOf,
    concludedByDismissalPair,
    danglingQuestionOf,
    hasProbeDone,
    newAnswerResult,
    newHandoffMessage,
    newMessageId,
    newNextMessage,
    newSiyuanNoteContextMessage,
    newThinkingMessage,
    newUserMessage,
} from "../core/messages";
import type { ChatStore, GraphStore, MistakeStore, SettingsStore } from "../core/ports";
import {
    buildAnswer,
    buildQuestionDataFromToolCall,
    dismissedAnswer,
    type AnswerRequest,
} from "../core/question-core";
import { extractFromChat } from "./extraction";
import { resolveModelConfig, streamModelStep } from "./llm-client";
import {
    buildAssistantSystemPrompt,
    buildPracticeSystemPrompt,
    buildProberSystemPrompt,
    buildProblemSystemPrompt,
    buildTeacherSystemPrompt,
    INVISIBLE_SCAFFOLDING_DOCTRINE,
    MANGLISH_TEACHING_DOCTRINE,
    MANGLISH_TOP_GUARD,
    VISUAL_EXPLANATION_DOCTRINE,
} from "./prompts";
import {
    createAssistantQuestionTools,
    createPracticeToolSet,
    createQuestionTools,
    healToolRecord,
    mistakeTools,
    modeSwitchTool,
    planTools,
    probeDoneTool,
    proberGraphTools,
    siyuanNoteTools,
    type AgentToolDefinition,
} from "./tools";

export interface SessionRunnerDeps {
    chatStore: ChatStore;
    graphStore: GraphStore;
    mistakeStore: MistakeStore;
    settingsStore: SettingsStore;
}

export interface TurnStreamState {
    chatId: string;
    busy: boolean;
    streamingMessage: LhAssistantMessage | null;
    activeToolStatus: string | null;
    error: string | null;
}

export interface SideNoteStreamState {
    chatId: string;
    threadId: string;
    busy: boolean;
    text: string;
    error: string | null;
}

export interface SideAgentEntry {
    role: "user" | "assistant";
    text: string;
    timestamp: number;
}

export interface SideAgentState {
    entries: SideAgentEntry[];
    busy: boolean;
    streamingText: string;
    error: string | null;
}

const MANGLISH_WIRE_REMINDER =
    "\n\n[Language constraint: Reply in natural conversational Manglish written STRICTLY using English/Latin letters (A-Z). ZERO Malayalam Unicode script characters (U+0D00-U+0D7F). Keep technical terms, math, and code in English.]";

/**
 * Append a non-persisted Manglish script reminder to the latest user message in wire history
 * so models do not slip into Malayalam Unicode script when replying to Manglish input.
 */
function applyManglishWireReminder(messages: readonly LhMessage[], enabled: boolean): LhMessage[] {
    if (!enabled) return messages as LhMessage[];
    for (let i = messages.length - 1; i >= 0; i--) {
        const m = messages[i]!;
        if (m.role === "user") {
            const copy = messages.slice();
            copy[i] = {
                ...m,
                content: `${m.content}${MANGLISH_WIRE_REMINDER}`,
            };
            return copy;
        }
    }
    return messages as LhMessage[];
}

const SIDENOTE_SYSTEM_PROMPT = `You are a concise, clear tutor answering an inline side-note clarification for a learner reading a lesson.
Rules:
- Focus strictly on the quoted statement/equation and the learner's specific confusion (breaking it down, showing how it follows from the previous step, explaining its relevance to the goal, or giving a concrete example/intuition).
- Keep your reply compact and scannable (typically 2–6 short sentences or a brief derivation).
- Use clean LaTeX: $...$ for inline math and $$...$$ on its own line for standalone equations.
- Do not restart the lesson, do not add meta-commentary or filler greetings.`;

export class SessionRunner {
    private deps: SessionRunnerDeps;
    private activeControllers = new Map<string, AbortController>();
    private states = new Map<string, TurnStreamState>();
    private listeners = new Set<(chatId: string) => void>();
    private sideNoteControllers = new Map<string, AbortController>();
    private sideNoteStreams = new Map<string, SideNoteStreamState>();
    private sideNoteListeners = new Set<(chatId: string, threadId: string) => void>();
    private sideAgentControllers = new Map<string, AbortController>();
    private sideAgentStates = new Map<string, SideAgentState>();
    private sideAgentListeners = new Set<(chatId: string) => void>();
    private extractingChats = new Set<string>();

    constructor(deps: SessionRunnerDeps) {
        this.deps = deps;
    }

    public subscribe(fn: (chatId: string) => void): () => void {
        this.listeners.add(fn);
        return () => this.listeners.delete(fn);
    }

    public subscribeSideNote(fn: (chatId: string, threadId: string) => void): () => void {
        this.sideNoteListeners.add(fn);
        return () => this.sideNoteListeners.delete(fn);
    }

    public subscribeSideAgent(fn: (chatId: string) => void): () => void {
        this.sideAgentListeners.add(fn);
        return () => this.sideAgentListeners.delete(fn);
    }

    public getSideAgentState(chatId: string): SideAgentState {
        return (
            this.sideAgentStates.get(chatId) ?? {
                entries: [],
                busy: false,
                streamingText: "",
                error: null,
            }
        );
    }

    private emitSideAgent(chatId: string): void {
        for (const fn of this.sideAgentListeners) fn(chatId);
    }

    public abortSideAgent(chatId: string): void {
        const ctrl = this.sideAgentControllers.get(chatId);
        if (ctrl) {
            ctrl.abort();
            this.sideAgentControllers.delete(chatId);
        }
        const cur = this.sideAgentStates.get(chatId);
        if (cur && cur.busy) {
            this.sideAgentStates.set(chatId, { ...cur, busy: false, streamingText: "" });
            this.emitSideAgent(chatId);
        }
    }

    public clearSideAgent(chatId: string): void {
        this.abortSideAgent(chatId);
        this.sideAgentStates.delete(chatId);
        this.emitSideAgent(chatId);
    }

    private buildSideAgentSystemPrompt(chatId: string): string {
        const record = this.deps.chatStore.getChat(chatId);
        const mainState = this.getState(chatId);
        const settings = this.deps.settingsStore.get();

        const parts: string[] = [
            ...(settings.teachInManglish ? [MANGLISH_TOP_GUARD, ``] : []),
            `You are the **Side Agent** inside LearnHarness — a fast, read-only companion assistant sitting alongside the main tutoring session.`,
            `Your job is to answer the learner's quick side questions about:`,
            `- What the main agent is currently doing, which tool it is running, or why a step might be taking long`,
            `- Clarifying notation, terms, or intent of an active Question Card or any earlier message in the main session`,
            `- Quick tangential conceptual doubts without cluttering or altering the main tutoring conversation`,
            ``,
            `Rules:`,
            `- Keep answers concise, clear, and scannable (usually 2–6 sentences or a brief derivation).`,
            `- Use clean LaTeX: \`$...$\` for inline math and \`$$...$$\` for display equations.`,
            `- If a Question Card is currently active, clarify terminology, symbols, or what the question is asking, but **do NOT reveal or spoil the final answer** unless the learner explicitly asks for a hint or the answer.`,
            `- You are strictly read-only — never pretend to modify the plan or submit answers.`,
        ];

        // 1. Live main agent runtime state
        const runtimeLines: string[] = [
            `- Main agent busy: ${mainState.busy ? "YES" : "NO"}`,
            `- Active tool / status: ${mainState.activeToolStatus || "(none)"}`,
        ];
        if (mainState.error) {
            runtimeLines.push(`- Last error: ${mainState.error}`);
        }
        if (mainState.streamingMessage) {
            const thinking = mainState.streamingMessage.content
                .filter((b) => b.type === "thinking")
                .map((b) => (b.type === "thinking" ? b.thinking : ""))
                .join("\n")
                .trim();
            const text = mainState.streamingMessage.content
                .filter((b) => b.type === "text")
                .map((b) => (b.type === "text" ? b.text : ""))
                .join("\n")
                .trim();
            if (thinking) {
                runtimeLines.push(`- Main agent live reasoning (tail): ${thinking.slice(-600)}`);
            }
            if (text) {
                runtimeLines.push(`- Main agent live partial output (tail): ${text.slice(-600)}`);
            }
        }
        parts.push(`\n## Live Main Agent Runtime State\n${runtimeLines.join("\n")}`);

        if (record) {
            const activeMode = effectiveChatMode(record);
            const rawPhase =
                activeMode === "assistant"
                    ? "Assistant"
                    : activeMode === "problem"
                      ? "Problem"
                      : activeMode === "practice"
                        ? "Practice"
                        : hasProbeDone(record.messages)
                          ? "Teacher"
                          : "Prober";
            const phase = (record.kind ?? "auto") === "auto" ? `Auto (${rawPhase})` : rawPhase;
            const metaLines: string[] = [
                `- Session title: ${record.title}`,
                `- Phase: ${phase}`,
                `- Total messages in main chat: ${record.messages.length}`,
            ];
            if (record.tree && record.tree.nodes.length > 0) {
                metaLines.push(
                    `- Plan nodes: ${record.tree.nodes.map((n) => `${n.id} (${n.title})`).join(", ")}`,
                );
            }
            parts.push(`\n## Main Session Overview\n${metaLines.join("\n")}`);

            // Active Question Card
            const pendingQ = danglingQuestionOf(record.messages);
            if (pendingQ) {
                const qd = buildQuestionDataFromToolCall(pendingQ.toolCallId, pendingQ.tool, pendingQ.input);
                const qLines = [`- Tool: ${pendingQ.tool}`, `- Question: ${qd.question}`];
                if (qd.context) qLines.push(`- Context: ${qd.context}`);
                if (qd.options.length > 0) {
                    qLines.push(
                        `- Options:\n${qd.options.map((o, i) => `  ${i + 1}. ${o.label}`).join("\n")}`,
                    );
                }
                parts.push(`\n## Currently Active Question Card\n${qLines.join("\n")}`);
            }

            // Active Practice Problem
            const activeProb = activeMode === "practice" ? activeProblemOf(record.messages) : null;
            if (activeProb) {
                const stmt = String(activeProb.input?.statement ?? "");
                if (stmt) {
                    parts.push(`\n## Currently Active Practice Problem\n${stmt.slice(0, 1500)}`);
                }
            }

            // Recent main transcript (compact tail of last 12 messages)
            const tail = record.messages.slice(-12);
            const transcriptLines: string[] = [];
            for (const m of tail) {
                if (m.role === "user") {
                    transcriptLines.push(`LEARNER: ${m.content.slice(0, 600)}`);
                } else if (m.role === "assistant") {
                    const txt = m.content
                        .filter((b) => b.type === "text")
                        .map((b) => (b.type === "text" ? b.text : ""))
                        .join("\n")
                        .trim();
                    const calls = m.content
                        .filter((b) => b.type === "toolCall")
                        .map((b) => (b.type === "toolCall" ? b.name : ""));
                    const summary = [
                        txt ? txt.slice(0, 800) : "",
                        calls.length > 0 ? `[tools: ${calls.join(", ")}]` : "",
                    ]
                        .filter(Boolean)
                        .join(" ");
                    if (summary) transcriptLines.push(`MAIN AGENT: ${summary}`);
                } else if (m.role === "toolResult") {
                    const resText = m.content.map((c) => c.text).join(" ").slice(0, 300);
                    transcriptLines.push(`TOOL RESULT (${m.toolName}): ${resText}`);
                } else if (m.role === "custom" && m.customType === "siyuan-note-context") {
                    transcriptLines.push(`ATTACHED NOTE: ${m.content.slice(0, 500)}`);
                }
            }
            if (transcriptLines.length > 0) {
                parts.push(`\n## Recent Main Session Transcript\n${transcriptLines.join("\n")}`);
            }
        }

        parts.push(`\n${VISUAL_EXPLANATION_DOCTRINE}`);

        if (settings.teachInManglish) {
            parts.push(`\n${MANGLISH_TEACHING_DOCTRINE}`);
        }

        return parts.join("\n");
    }

    /** Send a question to the independent read-only Side Agent without touching the main chat. */
    public async askSideAgent(chatId: string, question: string): Promise<void> {
        const trimmed = question.trim();
        if (!trimmed) return;

        this.abortSideAgent(chatId);
        const cur = this.getSideAgentState(chatId);
        const entries: SideAgentEntry[] = [
            ...cur.entries,
            { role: "user", text: trimmed, timestamp: Date.now() },
        ];

        const ctrl = new AbortController();
        this.sideAgentControllers.set(chatId, ctrl);
        this.sideAgentStates.set(chatId, {
            entries,
            busy: true,
            streamingText: "",
            error: null,
        });
        this.emitSideAgent(chatId);

        const wireHistory: LhMessage[] = entries.map((e) =>
            e.role === "user"
                ? { id: newMessageId(), role: "user", content: e.text, timestamp: e.timestamp }
                : {
                      id: newMessageId(),
                      role: "assistant",
                      content: [{ type: "text", text: e.text }],
                      timestamp: e.timestamp,
                  },
        );

        try {
            const settings = this.deps.settingsStore.get();
            const record = this.deps.chatStore.getChat(chatId);
            const config = resolveModelConfig(settings, record?.settings);
            const systemPrompt = this.buildSideAgentSystemPrompt(chatId);

            const replyMsg = await streamModelStep({
                config,
                systemPrompt,
                messages: applyManglishWireReminder(wireHistory, Boolean(settings.teachInManglish)),
                tools: {},
                callbacks: {
                    signal: ctrl.signal,
                    onPartialUpdate: (partial) => {
                        if (ctrl.signal.aborted) return;
                        const text = partial.content
                            .filter((b) => b.type === "text")
                            .map((b) => (b.type === "text" ? b.text : ""))
                            .join("");
                        const latest = this.getSideAgentState(chatId);
                        this.sideAgentStates.set(chatId, {
                            ...latest,
                            busy: true,
                            streamingText: text,
                            error: null,
                        });
                        this.emitSideAgent(chatId);
                    },
                },
            });

            if (ctrl.signal.aborted) return;

            const finalText = replyMsg.content
                .filter((b) => b.type === "text")
                .map((b) => (b.type === "text" ? b.text : ""))
                .join("\n\n")
                .trim();

            const latest = this.getSideAgentState(chatId);
            this.sideAgentStates.set(chatId, {
                entries: finalText
                    ? [...latest.entries, { role: "assistant", text: finalText, timestamp: Date.now() }]
                    : latest.entries,
                busy: false,
                streamingText: "",
                error: null,
            });
            this.emitSideAgent(chatId);
        } catch (err: any) {
            if (ctrl.signal.aborted || err?.name === "AbortError") return;
            const latest = this.getSideAgentState(chatId);
            this.sideAgentStates.set(chatId, {
                ...latest,
                busy: false,
                streamingText: "",
                error: err?.message ?? String(err),
            });
            this.emitSideAgent(chatId);
        } finally {
            if (this.sideAgentControllers.get(chatId) === ctrl) {
                this.sideAgentControllers.delete(chatId);
            }
        }
    }

    public getSideNoteStream(threadId: string): SideNoteStreamState | null {
        return this.sideNoteStreams.get(threadId) ?? null;
    }

    private emitSideNote(chatId: string, threadId: string): void {
        for (const fn of this.sideNoteListeners) fn(chatId, threadId);
    }

    public abortSideNote(threadId: string): void {
        const ctrl = this.sideNoteControllers.get(threadId);
        if (ctrl) {
            ctrl.abort();
            this.sideNoteControllers.delete(threadId);
        }
        const st = this.sideNoteStreams.get(threadId);
        if (st) {
            this.sideNoteStreams.delete(threadId);
            this.emitSideNote(st.chatId, threadId);
        }
    }

    public toggleSideNoteCollapsed(chatId: string, threadId: string): void {
        const record = this.deps.chatStore.getChat(chatId);
        if (!record?.sideNotes) return;
        const thread = record.sideNotes.find((t) => t.id === threadId);
        if (!thread) return;
        thread.collapsed = !thread.collapsed;
        this.deps.chatStore.saveChat(record);
        this.emitSideNote(chatId, threadId);
    }

    public deleteSideNote(chatId: string, threadId: string): void {
        this.abortSideNote(threadId);
        const record = this.deps.chatStore.getChat(chatId);
        if (!record?.sideNotes) return;
        record.sideNotes = record.sideNotes.filter((t) => t.id !== threadId);
        this.deps.chatStore.saveChat(record);
        this.emitSideNote(chatId, threadId);
    }

    /** Create an empty inline side-note drawer anchored to a block so the learner can type a custom question. */
    public openCustomSideNote(opts: {
        chatId: string;
        messageId: string;
        blockIndex: number;
        quote: string;
    }): string {
        const record = this.deps.chatStore.getChat(opts.chatId);
        if (!record) return "";
        if (!record.sideNotes) record.sideNotes = [];

        const thread: SideNoteThread = {
            id: `sn_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
            messageId: opts.messageId,
            blockIndex: opts.blockIndex,
            intent: "custom",
            quote: opts.quote,
            entries: [],
            collapsed: false,
            createdAt: Date.now(),
        };
        record.sideNotes.push(thread);
        this.deps.chatStore.saveChat(record);
        this.emitSideNote(opts.chatId, thread.id);
        return thread.id;
    }

    /** Run a non-polluting inline side-note clarification anchored to a specific message block. */
    public async askSideNote(opts: {
        chatId: string;
        messageId: string;
        blockIndex: number;
        intent: SideNoteIntent;
        quote: string;
        previousBlockText?: string;
        customQuestion?: string;
        threadId?: string;
    }): Promise<string> {
        const record = this.deps.chatStore.getChat(opts.chatId);
        if (!record) return "";

        if (!record.sideNotes) record.sideNotes = [];

        const intentQuestions: Record<SideNoteIntent, string> = {
            explain: "I don't follow this statement. Break it down more simply.",
            bridge: "I don't see how this follows from the previous step. Show the logical bridge.",
            relevance: "Why does this statement matter here, and how does it connect to our goal?",
            example: "Give me a concrete example or intuition for this.",
            custom: opts.customQuestion?.trim() || "Can you clarify this?",
        };

        const userQuestion = opts.customQuestion?.trim() || intentQuestions[opts.intent];

        let thread: SideNoteThread | undefined;
        if (opts.threadId) {
            thread = record.sideNotes.find((t) => t.id === opts.threadId);
        }
        if (!thread) {
            thread = {
                id: `sn_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
                messageId: opts.messageId,
                blockIndex: opts.blockIndex,
                intent: opts.intent,
                quote: opts.quote,
                entries: [],
                collapsed: false,
                createdAt: Date.now(),
            };
            record.sideNotes.push(thread);
        } else {
            thread.collapsed = false;
        }

        thread.entries.push({
            role: "user",
            text: userQuestion,
            timestamp: Date.now(),
        });
        this.deps.chatStore.saveChat(record);

        const threadId = thread.id;
        // Abort any in-flight stream on this same thread
        this.sideNoteControllers.get(threadId)?.abort();
        const ctrl = new AbortController();
        this.sideNoteControllers.set(threadId, ctrl);
        this.sideNoteStreams.set(threadId, {
            chatId: opts.chatId,
            threadId,
            busy: true,
            text: "",
            error: null,
        });
        this.emit(opts.chatId);
        this.emitSideNote(opts.chatId, threadId);

        // Build compact lesson context around the anchor message
        const anchorIdx = record.messages.findIndex((m) => m.id === opts.messageId);
        const contextSlice =
            anchorIdx >= 0
                ? record.messages.slice(Math.max(0, anchorIdx - 3), anchorIdx + 1)
                : record.messages.slice(-4);
        const contextLines: string[] = [];
        for (const m of contextSlice) {
            if (m.role === "user" && m.content.trim()) {
                contextLines.push(`LEARNER: ${m.content.trim().slice(0, 600)}`);
            } else if (m.role === "assistant") {
                const txt = m.content
                    .filter((b) => b.type === "text")
                    .map((b) => (b.type === "text" ? b.text : ""))
                    .join("\n")
                    .trim();
                if (txt) contextLines.push(`TEACHER: ${txt.slice(0, 2400)}`);
            }
        }

        const wireHistory: LhMessage[] = [];
        const introParts = [
            contextLines.length > 0 ? `LESSON CONTEXT:\n${contextLines.join("\n\n")}` : "",
            opts.previousBlockText ? `PREVIOUS STEP:\n${opts.previousBlockText}` : "",
            `TARGET STATEMENT / EQUATION:\n> ${thread.quote}`,
        ].filter(Boolean);

        // First turn combines context + first question; subsequent turns follow naturally
        for (let i = 0; i < thread.entries.length; i++) {
            const entry = thread.entries[i]!;
            if (entry.role === "user") {
                const body =
                    i === 0 ? `${introParts.join("\n\n")}\n\nLEARNER QUESTION:\n${entry.text}` : entry.text;
                wireHistory.push(newUserMessage(body));
            } else {
                wireHistory.push({
                    id: newMessageId(),
                    role: "assistant",
                    content: [{ type: "text", text: entry.text }],
                    timestamp: entry.timestamp,
                });
            }
        }

        try {
            const settings = this.deps.settingsStore.get();
            const config = resolveModelConfig(settings, record.settings);
            const sideNoteSystemPrompt = [
                ...(settings.teachInManglish ? [MANGLISH_TOP_GUARD] : []),
                SIDENOTE_SYSTEM_PROMPT,
                INVISIBLE_SCAFFOLDING_DOCTRINE,
                VISUAL_EXPLANATION_DOCTRINE,
                ...(settings.teachInManglish ? [MANGLISH_TEACHING_DOCTRINE] : []),
            ].join("\n\n");
            const replyMsg = await streamModelStep({
                config,
                systemPrompt: sideNoteSystemPrompt,
                messages: applyManglishWireReminder(wireHistory, Boolean(settings.teachInManglish)),
                tools: {},
                callbacks: {
                    signal: ctrl.signal,
                    onPartialUpdate: (partial) => {
                        if (ctrl.signal.aborted) return;
                        const text = partial.content
                            .filter((b) => b.type === "text")
                            .map((b) => (b.type === "text" ? b.text : ""))
                            .join("");
                        this.sideNoteStreams.set(threadId, {
                            chatId: opts.chatId,
                            threadId,
                            busy: true,
                            text,
                            error: null,
                        });
                        this.emitSideNote(opts.chatId, threadId);
                    },
                },
            });

            if (ctrl.signal.aborted) return threadId;

            const finalText = replyMsg.content
                .filter((b) => b.type === "text")
                .map((b) => (b.type === "text" ? b.text : ""))
                .join("")
                .trim();

            const fresh = this.deps.chatStore.getChat(opts.chatId);
            const freshThread = fresh?.sideNotes?.find((t) => t.id === threadId);
            if (fresh && freshThread && finalText) {
                freshThread.entries.push({
                    role: "assistant",
                    text: finalText,
                    timestamp: Date.now(),
                });
                this.deps.chatStore.saveChat(fresh);
            }
            this.sideNoteStreams.delete(threadId);
            this.emitSideNote(opts.chatId, threadId);
        } catch (err: any) {
            if (!ctrl.signal.aborted && err?.name !== "AbortError") {
                this.sideNoteStreams.set(threadId, {
                    chatId: opts.chatId,
                    threadId,
                    busy: false,
                    text: "",
                    error: err?.message ?? String(err),
                });
                this.emitSideNote(opts.chatId, threadId);
            }
        } finally {
            if (this.sideNoteControllers.get(threadId) === ctrl) {
                this.sideNoteControllers.delete(threadId);
            }
        }

        return threadId;
    }

    public getState(chatId: string): TurnStreamState {
        return (
            this.states.get(chatId) ?? {
                chatId,
                busy: false,
                streamingMessage: null,
                activeToolStatus: null,
                error: null,
            }
        );
    }

    public isExtracting(chatId: string): boolean {
        return this.extractingChats.has(chatId);
    }

    private setState(chatId: string, patch: Partial<TurnStreamState>): void {
        const prev = this.getState(chatId);
        this.states.set(chatId, { ...prev, ...patch });
        this.emit(chatId);
    }

    private emit(chatId: string): void {
        for (const fn of this.listeners) {
            try {
                fn(chatId);
            } catch (err) {
                console.error("[LearnHarness] Runner listener error:", err);
            }
        }
    }

    public abortTurn(chatId: string): void {
        const ctrl = this.activeControllers.get(chatId);
        if (ctrl) {
            ctrl.abort();
            this.activeControllers.delete(chatId);
        }
        this.setState(chatId, { busy: false, streamingMessage: null, activeToolStatus: null });
    }

    /** Send a learner user message and run the agent turn. */
    public async sendUserMessage(
        chatId: string,
        text: string,
        images?: NoteImageAttachment[],
        files?: UploadedFileAttachment[],
    ): Promise<void> {
        const trimmed = text.trim();
        if (!trimmed && (!images || images.length === 0) && (!files || files.length === 0)) return;
        const record = this.deps.chatStore.getChat(chatId);
        if (!record) throw new Error(`Chat not found: ${chatId}`);

        // If a Question Card was open when the user chose to reply in chat,
        // cleanly resolve the dangling toolCall before appending the user message.
        const pending = danglingQuestionOf(record.messages);
        if (pending) {
            const qd = buildQuestionDataFromToolCall(pending.toolCallId, pending.tool, pending.input);
            const ans = dismissedAnswer(qd.kind, qd.question);
            record.messages.push(newAnswerResult(pending.toolCallId, pending.tool, ans));
        }

        // Auto-title on first user message
        const hasUserMsg = record.messages.some((m) => m.role === "user");
        if (
            !hasUserMsg &&
            (record.title === "New Chat" ||
                record.title === "New Learning Session" ||
                record.title === "New Practice Session")
        ) {
            const fallbackTitle = files?.[0]?.name || (images?.length ? "Image question" : "New Chat");
            record.title = titleFromPrompt(trimmed || fallbackTitle);
        }

        record.messages.push(newUserMessage(trimmed, images, files));
        this.deps.chatStore.saveChat(record);
        this.emit(chatId);

        await this.runAgentTurn(chatId);
    }

    /** Submit an answer from the Question Dock (`probe`, `recall`, `quiz`, `explain`, `ask_user_question`). */
    public async submitQuestionAnswer(
        chatId: string,
        req: AnswerRequest,
        scribbleImage?: NoteImageAttachment,
    ): Promise<void> {
        const record = this.deps.chatStore.getChat(chatId);
        if (!record) throw new Error(`Chat not found: ${chatId}`);

        const pending = danglingQuestionOf(record.messages);
        if (!pending) return;

        const qd = buildQuestionDataFromToolCall(pending.toolCallId, pending.tool, pending.input);
        const answerData = buildAnswer(qd, req, pending.tool);
        const resultMsg = newAnswerResult(pending.toolCallId, pending.tool, answerData);

        record.messages.push(resultMsg);
        if (scribbleImage?.dataUrl) {
            record.messages.push(
                newUserMessage("Attached visual thinking / scribble for my answer above.", [scribbleImage]),
            );
        }
        this.deps.chatStore.saveChat(record);
        this.emit(chatId);

        await this.runAgentTurn(chatId);
    }

    /** Stop/dismiss the currently open question card without auto-continuing the agent. */
    public stopPendingQuestion(chatId: string): boolean {
        const record = this.deps.chatStore.getChat(chatId);
        if (!record) return false;
        const pending = danglingQuestionOf(record.messages);
        if (!pending) return false;

        const qd = buildQuestionDataFromToolCall(pending.toolCallId, pending.tool, pending.input);
        const ans = dismissedAnswer(qd.kind, qd.question);
        const resultMsg = newAnswerResult(pending.toolCallId, pending.tool, ans);

        record.messages.push(resultMsg);
        this.deps.chatStore.saveChat(record);
        this.emit(chatId);
        return true;
    }

    /** Skip the currently open question and immediately continue the agent turn. */
    public dismissQuestion(chatId: string): void {
        const record = this.deps.chatStore.getChat(chatId);
        if (!record) return;
        const pending = danglingQuestionOf(record.messages);
        if (!pending) return;

        const qd = buildQuestionDataFromToolCall(pending.toolCallId, pending.tool, pending.input);
        const ans = dismissedAnswer(qd.kind, qd.question);
        const resultMsg = newAnswerResult(pending.toolCallId, pending.tool, ans);
        record.messages.push(resultMsg);
        this.deps.chatStore.saveChat(record);
        this.emit(chatId);

        void this.runAgentTurn(chatId);
    }

    /** Submit a thinking trace or solution attempt during a Practice session. */
    public async submitPracticeThinking(
        chatId: string,
        text: string,
        images?: NoteImageAttachment[],
    ): Promise<void> {
        const trimmed = text.trim();
        const hasImages = Boolean(images && images.length > 0);
        if (!trimmed && !hasImages) return;
        const record = this.deps.chatStore.getChat(chatId);
        if (!record) return;

        const active = activeProblemOf(record.messages);
        if (active) {
            if (trimmed) {
                record.messages.push(newThinkingMessage(active.toolCallId, trimmed));
            }
            if (hasImages) {
                record.messages.push(
                    newUserMessage(
                        trimmed
                            ? "Attached visual thinking / scribble for my attempt above."
                            : "Attached visual thinking / scribble for my attempt.",
                        images,
                    ),
                );
            }
        } else {
            record.messages.push(newUserMessage(trimmed, images));
        }
        this.deps.chatStore.saveChat(record);
        this.emit(chatId);

        await this.runAgentTurn(chatId);
    }

    /** Request the next problem in a Practice session. */
    public async requestNextProblem(chatId: string): Promise<void> {
        const record = this.deps.chatStore.getChat(chatId);
        if (!record) return;
        record.messages.push(newNextMessage());
        this.deps.chatStore.saveChat(record);
        this.emit(chatId);

        await this.runAgentTurn(chatId);
    }

    /** Dismiss the active problem in a Practice session. */
    public dismissActiveProblem(chatId: string): void {
        const record = this.deps.chatStore.getChat(chatId);
        if (!record) return;
        const active = activeProblemOf(record.messages);
        if (!active) return;

        const [synthAssist, synthResult] = concludedByDismissalPair(active.toolCallId);
        record.messages.push(synthAssist, synthResult);
        this.deps.chatStore.saveChat(record);
        this.emit(chatId);
    }

    /** Switch a chat's mode in-place, cleanly dismissing any open question card or active practice problem. */
    public setChatMode(chatId: string, nextMode: ChatMode): void {
        if (this.getState(chatId).busy) {
            this.abortTurn(chatId);
        }
        const record = this.deps.chatStore.getChat(chatId);
        if (!record) return;

        const currentKind = record.kind ?? "auto";
        if (currentKind === nextMode && (nextMode !== "auto" || !record.resolvedMode)) {
            return;
        }

        const pending = danglingQuestionOf(record.messages);
        if (pending) {
            const qd = buildQuestionDataFromToolCall(pending.toolCallId, pending.tool, pending.input);
            const ans = dismissedAnswer(qd.kind, qd.question);
            record.messages.push(newAnswerResult(pending.toolCallId, pending.tool, ans));
        }

        if (nextMode !== "practice") {
            const activeProb = activeProblemOf(record.messages);
            if (activeProb) {
                const [synthAssist, synthResult] = concludedByDismissalPair(activeProb.toolCallId);
                record.messages.push(synthAssist, synthResult);
            }
        }

        record.kind = nextMode;
        record.resolvedMode = undefined;
        this.deps.chatStore.saveChat(record);
        this.emit(chatId);
    }

    /** Build the active toolset and system prompt for a session's current state. */
    private composeAgentForTurn(
        record: ChatRecord,
        opts: {
            allowModeSwitch: boolean;
            onProbeConcluded: () => void;
            onModeSwitched: (nextMode: ActiveChatMode) => void;
        },
    ): { systemPrompt: string; tools: Record<string, AgentToolDefinition> } {
        const settings = this.deps.settingsStore.get();
        const mechanic = record.settings?.quizzingMechanic ?? settings.quizzingMechanic;
        const proactiveNotes = settings.proactiveSiyuanNoteSearch;
        const manglish = Boolean(settings.teachInManglish);
        const graphDeps: GraphDeps = {
            chatStore: this.deps.chatStore,
            graphStore: this.deps.graphStore,
        };

        const activeMode = effectiveChatMode(record);
        const autoRouting = (record.kind ?? "auto") === "auto" && opts.allowModeSwitch;
        const modeTools = autoRouting
            ? modeSwitchTool({
                  chatId: record.id,
                  chatStore: this.deps.chatStore,
                  currentMode: activeMode,
                  onModeSwitched: opts.onModeSwitched,
              })
            : {};
        const universalMistakeTools = mistakeTools({
            chatId: record.id,
            mistakeStore: this.deps.mistakeStore,
        });

        if (activeMode === "assistant") {
            const tools = healToolRecord({
                ...createAssistantQuestionTools(),
                ...siyuanNoteTools(),
                ...(settings.graphToolsEnabled ? proberGraphTools(graphDeps) : {}),
                ...universalMistakeTools,
                ...modeTools,
            });
            return {
                systemPrompt: buildAssistantSystemPrompt({ manglish, autoRouting }),
                tools,
            };
        }

        if (activeMode === "problem") {
            const tools = healToolRecord({
                ...createAssistantQuestionTools(),
                ...siyuanNoteTools(),
                ...(settings.graphToolsEnabled ? proberGraphTools(graphDeps) : {}),
                ...universalMistakeTools,
                ...modeTools,
            });
            return {
                systemPrompt: buildProblemSystemPrompt({ manglish, autoRouting }),
                tools,
            };
        }

        if (activeMode === "practice") {
            return {
                systemPrompt: buildPracticeSystemPrompt({ proactiveNotes, manglish, autoRouting }),
                tools: healToolRecord({
                    ...createPracticeToolSet({
                        chatId: record.id,
                        chatStore: this.deps.chatStore,
                        graphDeps,
                        graphNodes: () => getGraph(this.deps.graphStore).nodes,
                    }),
                    ...universalMistakeTools,
                    ...modeTools,
                }),
            };
        }

        const isTeacherPhase = hasProbeDone(record.messages);

        if (!isTeacherPhase) {
            // Prober Phase
            const tools = healToolRecord({
                ...createQuestionTools({
                    chatId: record.id,
                    chatStore: this.deps.chatStore,
                    phase: "probe",
                    mechanic,
                }),
                ...probeDoneTool({
                    chatId: record.id,
                    chatStore: this.deps.chatStore,
                    onProbeConcluded: opts.onProbeConcluded,
                }),
                ...siyuanNoteTools(),
                ...(settings.graphToolsEnabled ? proberGraphTools(graphDeps) : {}),
                ...universalMistakeTools,
                ...modeTools,
            });
            return {
                systemPrompt: buildProberSystemPrompt({ proactiveNotes, mechanic, manglish, autoRouting }),
                tools,
            };
        }

        // Teacher Phase (Planning + Teaching)
        const tools = healToolRecord({
            ...planTools({ chatId: record.id, chatStore: this.deps.chatStore }),
            ...createQuestionTools({
                chatId: record.id,
                chatStore: this.deps.chatStore,
                phase: "teach",
                mechanic,
            }),
            ...siyuanNoteTools(),
            ...(settings.graphToolsEnabled ? proberGraphTools(graphDeps) : {}),
            ...universalMistakeTools,
            ...modeTools,
        });
        return {
            systemPrompt: buildTeacherSystemPrompt({ proactiveNotes, mechanic, manglish, autoRouting }),
            tools,
        };
    }

    /** Core multi-step streaming agent turn loop. */
    public async runAgentTurn(chatId: string): Promise<void> {
        if (this.getState(chatId).busy) return;

        const ctrl = new AbortController();
        this.activeControllers.set(chatId, ctrl);
        this.setState(chatId, { busy: true, streamingMessage: null, activeToolStatus: null, error: null });

        let probeJustConcluded = false;
        let modeSwitchedThisTurn = false;

        try {
            const settings = this.deps.settingsStore.get();
            const MAX_STEPS = 12;

            for (let step = 0; step < MAX_STEPS; step++) {
                if (ctrl.signal.aborted) break;

                const record = this.deps.chatStore.getChat(chatId);
                if (!record) break;

                const config = resolveModelConfig(settings, record.settings);
                const { systemPrompt, tools } = this.composeAgentForTurn(record, {
                    allowModeSwitch: !modeSwitchedThisTurn,
                    onProbeConcluded: () => {
                        probeJustConcluded = true;
                    },
                    onModeSwitched: () => {
                        modeSwitchedThisTurn = true;
                    },
                });

                const assistantMsg = await streamModelStep({
                    config,
                    systemPrompt,
                    messages: applyManglishWireReminder(record.messages, Boolean(settings.teachInManglish)),
                    tools,
                    callbacks: {
                        signal: ctrl.signal,
                        onPartialUpdate: (partial) => {
                            if (!ctrl.signal.aborted) {
                                this.setState(chatId, { streamingMessage: partial });
                            }
                        },
                    },
                });

                if (ctrl.signal.aborted) break;

                // Reload latest record and append settled assistant message
                const freshRecord = this.deps.chatStore.getChat(chatId);
                if (!freshRecord) break;
                freshRecord.messages.push(assistantMsg);
                this.deps.chatStore.saveChat(freshRecord);
                this.setState(chatId, { streamingMessage: null });

                const toolCalls = assistantMsg.content.filter((b) => b.type === "toolCall");
                if (toolCalls.length === 0) {
                    break;
                }

                let pausedOnTerminalTool = false;
                let dismissProblemAfterBatch: string | null = null;
                let requestedImagesDocId: string | null = null;
                const requestedImages: NoteImageAttachment[] = [];

                for (const call of toolCalls) {
                    if (ctrl.signal.aborted) break;
                    if (call.type !== "toolCall") continue;
                    const tool = tools[call.name];
                    if (!tool) {
                        const unknownResult: LhToolResultMessage = {
                            id: newMessageId(),
                            role: "toolResult",
                            toolCallId: call.id,
                            toolName: call.name,
                            content: [{ type: "text", text: JSON.stringify({ ok: false, error: `Unknown tool: ${call.name}` }) }],
                            isError: true,
                            timestamp: Date.now(),
                        };
                        freshRecord.messages.push(unknownResult);
                        this.deps.chatStore.saveChat(freshRecord);
                        continue;
                    }

                    this.setState(chatId, { activeToolStatus: `Running ${call.name}…` });
                    const preparedArgs = (
                        tool.prepareArguments ? tool.prepareArguments(call.arguments) : call.arguments
                    ) as Record<string, unknown>;

                    // Update persisted toolCall arguments with healed arguments so UI cards read clean values
                    call.arguments = preparedArgs;
                    this.deps.chatStore.saveChat(freshRecord);

                    const result = await tool.execute(call.id, preparedArgs);
                    if (ctrl.signal.aborted) break;

                    // Sync any out-of-band mutations performed by the tool (e.g. plan_init -> saveTree, switch_mode -> resolvedMode)
                    // so saving the toolResult below never overwrites the updated plan tree, mode, or side notes.
                    const latestAfterTool = this.deps.chatStore.getChat(chatId);
                    if (latestAfterTool) {
                        if (latestAfterTool.tree) {
                            freshRecord.tree = latestAfterTool.tree;
                        }
                        if (latestAfterTool.sideNotes) {
                            freshRecord.sideNotes = latestAfterTool.sideNotes;
                        }
                        freshRecord.resolvedMode = latestAfterTool.resolvedMode;
                    }

                    if (result.terminal && !result.isError) {
                        // Do not append a toolResult yet for question tools (probe, recall, quiz, explain, ask_user_question):
                        // the learner's answer IS the toolResult!
                        // Exception: `problem` in practice mode gets an immediate clean ack so activeProblemOf activates.
                        if (call.name === "problem") {
                            const problemAck: LhToolResultMessage = {
                                id: newMessageId(),
                                role: "toolResult",
                                toolCallId: call.id,
                                toolName: call.name,
                                content: [{ type: "text", text: result.text }],
                                details: result.details,
                                isError: false,
                                timestamp: Date.now(),
                            };
                            freshRecord.messages.push(problemAck);
                            this.deps.chatStore.saveChat(freshRecord);
                        }
                        pausedOnTerminalTool = true;
                        break;
                    }

                    const toolResultMsg: LhToolResultMessage = {
                        id: newMessageId(),
                        role: "toolResult",
                        toolCallId: call.id,
                        toolName: call.name,
                        content: [{ type: "text", text: result.text }],
                        details: result.details,
                        isError: Boolean(result.isError),
                        timestamp: Date.now(),
                    };
                    freshRecord.messages.push(toolResultMsg);
                    if (call.name === "probe_done" && !result.isError) {
                        this.deps.chatStore.saveChat(freshRecord);
                        this.emit(chatId);
                        pausedOnTerminalTool = true;
                        break;
                    } else if (call.name === "switch_mode" && !result.isError) {
                        const dismissProbId = (
                            result.details as { dismissActiveProblemId?: string } | undefined
                        )?.dismissActiveProblemId;
                        if (dismissProbId) {
                            dismissProblemAfterBatch = dismissProbId;
                        }
                        this.deps.chatStore.saveChat(freshRecord);
                        this.emit(chatId);
                    } else {
                        this.deps.chatStore.saveChat(freshRecord);
                    }

                    if (call.name === "siyuan_view_image" && !result.isError) {
                        const img = (result.details as { image?: NoteImageAttachment } | undefined)?.image;
                        if (img?.path && img?.dataUrl) {
                            requestedImages.push(img);
                        }
                    }

                    if (call.name === "siyuan_view_drawing" && !result.isError) {
                        const details = result.details as
                            | { docId?: string; images?: NoteImageAttachment[] }
                            | undefined;
                        if (details?.docId && !requestedImagesDocId) {
                            requestedImagesDocId = details.docId;
                        }
                        if (Array.isArray(details?.images)) {
                            for (const img of details.images) {
                                if (img?.path && img?.dataUrl) {
                                    requestedImages.push(img);
                                }
                            }
                        }
                    }
                }

                if (!ctrl.signal.aborted && !pausedOnTerminalTool && dismissProblemAfterBatch) {
                    const [synthAssist, synthResult] = concludedByDismissalPair(dismissProblemAfterBatch);
                    freshRecord.messages.push(synthAssist, synthResult);
                    this.deps.chatStore.saveChat(freshRecord);
                    this.emit(chatId);
                }

                if (!ctrl.signal.aborted && !pausedOnTerminalTool && requestedImages.length > 0) {
                    freshRecord.messages.push(
                        newSiyuanNoteContextMessage({
                            docId: requestedImagesDocId || requestedImages[0]!.path,
                            title: requestedImages.map((i) => i.path.split("/").pop() || i.path).join(", "),
                            hPath: requestedImages[0]!.path,
                            markdownExcerpt: `Requested visual image(s) / freehand drawing(s): ${requestedImages.map((i) => i.path).join(", ")}`,
                            images: requestedImages,
                        }),
                    );
                    this.deps.chatStore.saveChat(freshRecord);
                }

                this.setState(chatId, { activeToolStatus: null });

                if (pausedOnTerminalTool) {
                    break;
                }
            }
        } catch (err: any) {
            if (!ctrl.signal.aborted && err?.name !== "AbortError") {
                console.error("[LearnHarness] Agent turn error:", err);
                this.setState(chatId, { error: err?.message ?? String(err) });
            }
        } finally {
            if (this.activeControllers.get(chatId) === ctrl) {
                this.activeControllers.delete(chatId);
                this.setState(chatId, { busy: false, streamingMessage: null, activeToolStatus: null });
            }
        }

        // Automatic Prober -> Teacher Handoff Steer when probe_done just concluded!
        if (probeJustConcluded && !ctrl.signal.aborted) {
            const postProbeRecord = this.deps.chatStore.getChat(chatId);
            if (postProbeRecord && hasProbeDone(postProbeRecord.messages)) {
                postProbeRecord.messages.push(newHandoffMessage(chatId));
                this.deps.chatStore.saveChat(postProbeRecord);
                this.emit(chatId);
                await this.runAgentTurn(chatId);
                return;
            }
        }

        // Background Knowledge Graph Extraction — ONLY in Teach mode (explicit or Auto -> Teach)
        if (ctrl.signal.aborted) return;
        const finalRecord = this.deps.chatStore.getChat(chatId);
        const settings = this.deps.settingsStore.get();
        if (
            finalRecord &&
            effectiveChatMode(finalRecord) === "teach" &&
            hasProbeDone(finalRecord.messages) &&
            settings.autoExtractGraph
        ) {
            void this.triggerExtractionInBackground(chatId, false);
        }
    }

    public async triggerExtractionInBackground(chatId: string, forceAllUncovered = true): Promise<void> {
        if (this.extractingChats.has(chatId)) return;
        this.extractingChats.add(chatId);
        this.emit(chatId);
        try {
            await extractFromChat(
                {
                    chatStore: this.deps.chatStore,
                    graphStore: this.deps.graphStore,
                    settingsStore: this.deps.settingsStore,
                },
                chatId,
                { forceAllUncovered },
            );
        } catch (err) {
            console.warn("[LearnHarness] Background graph extraction error:", err);
        } finally {
            this.extractingChats.delete(chatId);
            this.emit(chatId);
        }
    }
}
