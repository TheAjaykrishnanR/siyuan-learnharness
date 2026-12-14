/**
 * LearnHarness Docked Chat View — The single, unified view inside SiYuan Note.
 *
 * Designed to live alongside SiYuan notes in split view:
 *   - Minimal, uncluttered top header (Session selector + New Chat + Graph toggle + Settings)
 *   - Compact 1-line collapsible dependency plan strip (only shown when a plan exists)
 *   - Familiar, clean Chat Window stream (User bubbles + Assistant prose + inline Question cards)
 *   - SiYuan Block-Capable Chat Textbox at the bottom (`SiYuanBlockInput` using `.protyle-wysiwyg` & `Lute`)
 */

import { Menu, showMessage, type App } from "siyuan";
import type { SessionRunner } from "./agent/session-runner";
import {
    derivedNodeStatus,
    derivePlanStatusesLh,
    effectiveChatMode,
    type ChatMode,
    type ChatRecord,
    type LhAssistantMessage,
    type LhToolResultMessage,
    type MistakeCategory,
    type MistakeEntry,
    type NoteImageAttachment,
    type PlanTree,
    type ProbeAssessment,
    type SideNoteIntent,
    type SideNoteThread,
    type UploadedFileAttachment,
} from "./core/contracts";
import {
    activeProblemOf,
    danglingQuestionOf,
    newSiyuanNoteContextMessage,
    problemInputForConclude,
} from "./core/messages";
import {
    buildQuestionDataFromToolCall,
    CONFIDENCE_STOPS,
    DEFAULT_CONFIDENCE_INDEX,
    type QuestionAnswerData,
} from "./core/question-core";
import { getSiyuanAiProviders, resolveModelConfig } from "./agent/llm-client";
import {
    captureAllEditorDrawingSnapshots,
    captureBlockDrawingSnapshot,
    captureIframeDrawingSnapshot,
    extractAssetImagePaths,
    getActiveSiyuanDocId,
    getBlockById,
    insertMarkdownAtCursor,
    readNoteMarkdown,
    readSiyuanImages,
} from "./siyuan/client";
import type { SiYuanHarnessStores } from "./store/siyuan-store";
import { KnowledgeGraphView } from "./ui/graph-view";
import { MISTAKE_CATEGORY_META, MistakesView } from "./ui/mistakes-view";
import { localStt } from "./ui/local-stt";
import { escapeHtml, renderInlineMarkdown, renderMarkdown } from "./ui/markdown";
import { cleanupVisuals, hydrateVisuals, patchStreamingMarkdown } from "./ui/visuals";
import { SiYuanBlockInput, SiYuanMiniEditor, type ModelPickerGroup } from "./ui/siyuan-block-input";

const ICON = {
    help: `<svg class="lh-svg-icon" viewBox="0 0 24 24" width="13" height="13"><circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 0 1 5 .8c0 1.7-2.5 2-2.5 3.7"/><circle cx="12" cy="17.2" r="0.7" fill="currentColor"/></svg>`,
    bridge: `<svg class="lh-svg-icon" viewBox="0 0 24 24" width="13" height="13"><polyline points="15 10 20 15 15 20"/><path d="M4 4v7a4 4 0 0 0 4 4h12"/></svg>`,
    target: `<svg class="lh-svg-icon" viewBox="0 0 24 24" width="13" height="13"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.5"/></svg>`,
    spark: `<svg class="lh-svg-icon" viewBox="0 0 24 24" width="13" height="13"><path d="M9 18h6"/><path d="M10 22h4"/><path d="M12 2a7 7 0 0 0-4 12.7c.6.5 1 1.3 1 2.1V18h6v-1.2c0-.8.4-1.6 1-2.1A7 7 0 0 0 12 2z"/></svg>`,
    ask: `<svg class="lh-svg-icon" viewBox="0 0 24 24" width="13" height="13"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M12 7v6"/><path d="M9 10h6"/></svg>`,
    plan: `<svg class="lh-svg-icon" viewBox="0 0 24 24" width="13" height="13"><circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M8.5 6h5a3 3 0 0 1 0 6h-3a3 3 0 0 0 0 6h5"/></svg>`,
    search: `<svg class="lh-svg-icon" viewBox="0 0 24 24" width="12" height="12"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>`,
    orb: `<svg class="lh-svg-icon" viewBox="0 0 24 24" width="22" height="22"><path d="M12 3l2.2 5.8L20 11l-5.8 2.2L12 19l-2.2-5.8L4 11l5.8-2.2z"/></svg>`,
    chat: `<svg class="lh-svg-icon" viewBox="0 0 24 24" width="13" height="13"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>`,
    mic: `<svg class="lh-svg-icon" viewBox="0 0 24 24" width="12" height="12"><rect x="9" y="2" width="6" height="11" rx="3"/><path d="M5 10a7 7 0 0 0 14 0"/><path d="M12 17v4"/></svg>`,
    plus: `<svg class="lh-svg-icon" viewBox="0 0 24 24" width="15" height="15"><path d="M12 5v14"/><path d="M5 12h14"/></svg>`,
    graph: `<svg class="lh-svg-icon" viewBox="0 0 24 24" width="15" height="15"><circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="12" cy="18" r="2.5"/><path d="M8.2 7.2 10.8 15.8"/><path d="M15.8 7.2 13.2 15.8"/><path d="M8.5 6h7"/></svg>`,
    mistakes: `<svg class="lh-svg-icon" viewBox="0 0 24 24" width="15" height="15"><path d="M12 9v4"/><path d="M12 17h.01"/><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/></svg>`,
    trash: `<svg class="lh-svg-icon" viewBox="0 0 24 24" width="14" height="14"><path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>`,
    settings: `<svg class="lh-svg-icon" viewBox="0 0 24 24" width="14" height="14"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`,
    minimize: `<svg class="lh-svg-icon" viewBox="0 0 24 24" width="14" height="14"><path d="M5 12h14"/></svg>`,
    back: `<svg class="lh-svg-icon" viewBox="0 0 24 24" width="15" height="15"><path d="M19 12H5"/><polyline points="12 19 5 12 12 5"/></svg>`,
    chevron: `<svg class="lh-svg-icon" viewBox="0 0 24 24" width="12" height="12"><polyline points="6 9 12 15 18 9"/></svg>`,
    doc: `<svg class="lh-svg-icon" viewBox="0 0 24 24" width="12" height="12"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>`,
    image: `<svg class="lh-svg-icon" viewBox="0 0 24 24" width="12" height="12"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>`,
    thought: `<svg class="lh-svg-icon" viewBox="0 0 24 24" width="12" height="12"><path d="M12 2a7 7 0 0 0-4 12.7c.6.5 1 1.3 1 2.1V18h6v-1.2c0-.8.4-1.6 1-2.1A7 7 0 0 0 12 2z"/><path d="M9 21h6"/></svg>`,
    copy: `<svg class="lh-svg-icon" viewBox="0 0 24 24" width="13" height="13"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`,
    check: `<svg class="lh-svg-icon" viewBox="0 0 24 24" width="13" height="13"><polyline points="20 6 9 17 4 12"/></svg>`,
    undo: `<svg class="lh-svg-icon" viewBox="0 0 24 24" width="13" height="13"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11"/></svg>`,
    insert: `<svg class="lh-svg-icon" viewBox="0 0 24 24" width="13" height="13"><path d="M12 3v12"/><path d="m8 11 4 4 4-4"/><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/></svg>`,
    link: `<svg class="lh-svg-icon" viewBox="0 0 24 24" width="13" height="13"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>`,
    scribble: `<svg class="lh-svg-icon" viewBox="0 0 24 24" width="14" height="14"><path d="M12 19l7-7 3 3-7 7-3-3z"/><path d="M18 13l-1.5-7.5L2 2l3.5 14.5L13 18l5-5z"/></svg>`,
    expand: `<svg class="lh-svg-icon" viewBox="0 0 24 24" width="13" height="13"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`,
    collapse: `<svg class="lh-svg-icon" viewBox="0 0 24 24" width="13" height="13"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`,
};

export interface LearnHarnessAnchor {
    chatId: string;
    messageId?: string;
    blockIndex?: number;
}

const DEFAULT_PLUGIN_NAME = "siyuan-learnharness";

export function buildLearnHarnessDeepLink(
    anchor: LearnHarnessAnchor,
    pluginName = DEFAULT_PLUGIN_NAME,
): string {
    const params = new URLSearchParams();
    params.set("chat", anchor.chatId);
    if (anchor.messageId) params.set("msg", anchor.messageId);
    if (typeof anchor.blockIndex === "number" && Number.isInteger(anchor.blockIndex) && anchor.blockIndex >= 0) {
        params.set("block", String(anchor.blockIndex));
    }
    const safePlugin = (pluginName || DEFAULT_PLUGIN_NAME).trim() || DEFAULT_PLUGIN_NAME;
    return `siyuan://plugins/${encodeURIComponent(safePlugin)}/jump?${params.toString()}`;
}

function extractReadableRefLabel(rawMarkdown: string, fallback: string): string {
    // Remove fenced code blocks (including ```solvegraph, ```visual, ```mermaid, etc.)
    const withoutFences = rawMarkdown
        .replace(/```[\s\S]*?```/g, "\n")
        .replace(/```[\s\S]*$/g, "\n")
        .replace(/~~~[\s\S]*?~~~/g, "\n")
        .replace(/~~~[\s\S]*$/g, "\n");

    const lines = withoutFences
        .split(/\r?\n/)
        .map((line) =>
            line
                .replace(/^\s{0,3}#{1,6}\s+/, "")
                .replace(/^\s*[-*+]\s+/, "")
                .replace(/^\s*\d+\.\s+/, "")
                .replace(/^\s*>\s?/, "")
                .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
                .replace(/[*_`~]/g, "")
                .replace(/\$\$?/g, "")
                .replace(/\s+/g, " ")
                .trim(),
        )
        .filter((line) => line.length > 0 && !/^[-=|:]+$/.test(line));

    if (lines.length > 0) {
        return lines[0]!;
    }
    return fallback;
}

export function formatLearnHarnessRefMarkdown(
    label: string,
    anchor: LearnHarnessAnchor,
    pluginName = DEFAULT_PLUGIN_NAME,
): string {
    const cleaned = label
        .replace(/\s+/g, " ")
        .replace(/\[/g, "(")
        .replace(/\]/g, ")")
        .trim();
    const maxLen = 44;
    const clipped = cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1).trimEnd()}…` : cleaned;
    const text = clipped ? `↗ ${clipped}` : "↗ LearnHarness";
    return `[${text}](${buildLearnHarnessDeepLink(anchor, pluginName)})`;
}

export function parseLearnHarnessDeepLink(
    rawUrl: string,
    expectedPluginName = DEFAULT_PLUGIN_NAME,
): LearnHarnessAnchor | null {
    try {
        const parsed = new URL(rawUrl.trim());
        if (parsed.protocol !== "siyuan:" || parsed.hostname !== "plugins") return null;
        const segments = parsed.pathname.split("/").filter(Boolean).map((s) => decodeURIComponent(s));
        if (segments.length < 2) return null;
        const targetPlugin = segments[0];
        if (expectedPluginName && targetPlugin !== expectedPluginName) return null;
        if (segments[1] !== "jump") return null;

        const chatId = parsed.searchParams.get("chat")?.trim();
        if (!chatId) return null;

        const messageId = parsed.searchParams.get("msg")?.trim() || undefined;
        const rawBlock = parsed.searchParams.get("block");
        let blockIndex: number | undefined;
        if (rawBlock !== null && rawBlock.trim() !== "") {
            const n = Number(rawBlock);
            if (Number.isInteger(n) && n >= 0) blockIndex = n;
        }
        return { chatId, messageId, blockIndex };
    } catch {
        return null;
    }
}

export interface SidebarCallbacks {
    app: App;
    pluginName?: string;
    onOpenSettings: () => void;
    onOpenSiyuanAiSettings?: () => void;
    onOpenSiyuanDoc: (docId: string) => void;
    onPreviewSiyuanBlock?: (blockId: string, targetEl: HTMLElement) => void;
}

interface ActiveQuestionDraft {
    toolCallId: string;
    selectedValues: Set<string>;
    otherSelected: boolean;
    otherText: string;
    freeText: string;
    thinking: string;
    confidenceIndex: number;
    scribbleOpen: boolean;
    scribbleExpanded: boolean;
    /** Serialized JSON state from siyuan-perfect-freehand (`perfect-freehand-save`) */
    scribbleState: string;
    /** Cached PNG snapshot if user collapses the scribble pad before submitting */
    scribbleSnapshot?: NoteImageAttachment;
}

export class SidebarView {
    private rootElement: HTMLElement;
    private stores: SiYuanHarnessStores;
    private runner: SessionRunner;
    private callbacks: SidebarCallbacks;

    private activeChatId: string | null = null;
    private viewMode: "chat" | "chats" | "graph" | "mistakes" = "chat";
    private planExpanded = false;
    private chatViewDirty = false;
    private questionDraft: ActiveQuestionDraft | null = null;
    private pausedQuestionToolCallId: string | null = null;

    private sessionTitleEl!: HTMLElement;
    private backBtnEl!: HTMLElement;
    private chatsViewEl!: HTMLElement;
    private sessionSearchEl!: HTMLInputElement;
    private sessionListEl!: HTMLElement;
    private historySearchQuery = "";
    private boundDocClickListener?: (e: MouseEvent) => void;
    private boundDocKeydownListener?: (e: KeyboardEvent) => void;
    private boundSelectionChangeListener?: () => void;
    private boundDocMouseDownListener?: (e: MouseEvent) => void;
    private selectionBarEl!: HTMLElement;
    private currentSelectionQuote = "";
    private currentSelectionMarkdown = "";
    private currentSelectionMessageId: string | null = null;
    private currentSelectionAnchor: {
        messageId: string;
        blockIndex: number;
        previousBlockText?: string;
    } | null = null;
    private jumpHighlightTimer: number | null = null;
    private graphBtnEl!: HTMLElement;
    private mistakesBtnEl!: HTMLElement;
    private mistakesBadgeEl!: HTMLElement;
    private planStripEl!: HTMLElement;
    private chatBodyEl!: HTMLElement;
    private graphBodyEl!: HTMLElement;
    private mistakesBodyEl!: HTMLElement;
    private streamEl!: HTMLElement;
    private scrollBottomBtnEl!: HTMLElement;
    private streamingSlotEl!: HTMLElement;
    private questionSlotEl!: HTMLElement;
    private blockInputContainerEl!: HTMLElement;
    private sideAgentPopoverEl!: HTMLElement;
    private sideAgentMsgsEl!: HTMLElement;
    private sideAgentStatusEl!: HTMLElement;
    private sideAgentInputEl!: HTMLInputElement;
    private sideAgentSendBtnEl!: HTMLButtonElement;
    private sideAgentOpen = false;
    private sideAgentRaf: number | null = null;

    private blockInput!: SiYuanBlockInput;
    private questionMiniEditors: SiYuanMiniEditor[] = [];
    private questionFreehandIframe: HTMLIFrameElement | null = null;
    private boundFreehandMessageListener?: (e: MessageEvent) => void;
    private graphView: KnowledgeGraphView | null = null;
    private mistakesView: MistakesView | null = null;

    private unsubStore: (() => void) | null = null;
    private unsubRunner: (() => void) | null = null;
    private unsubSideNote: (() => void) | null = null;
    private unsubSideAgent: (() => void) | null = null;
    private lastRunnerBusy = false;
    private streamRenderRaf: number | null = null;
    private sideNoteRafs = new Map<string, number>();

    // Incremental render caches to prevent full-pane DOM nuking & visual flicker
    private renderedTranscriptChatId: string | null = null;
    private renderedPlanKey = "";
    private renderedQuestionKey = "";
    private renderedSideAgentChatId: string | null = null;
    private renderedSideAgentCount = 0;

    constructor(
        rootElement: HTMLElement,
        stores: SiYuanHarnessStores,
        runner: SessionRunner,
        callbacks: SidebarCallbacks,
    ) {
        this.rootElement = rootElement;
        this.stores = stores;
        this.runner = runner;
        this.callbacks = callbacks;

        const existing = this.stores.chatStore.listChats();
        if (existing.length > 0) {
            this.activeChatId = existing[0]!.id;
        } else {
            const created = this.stores.createEphemeralChat({ title: "New Chat", kind: "auto" });
            this.activeChatId = created.id;
        }

        this.mount();

        this.unsubStore = this.stores.subscribe((ev) => {
            if (ev.scope === "settings") {
                this.syncComposerState();
                return;
            }
            if (ev.scope === "graph") {
                if (this.viewMode === "graph") {
                    this.graphView?.refresh();
                }
                return;
            }
            if (ev.scope === "mistakes") {
                this.syncMistakesBadge();
                if (this.viewMode === "mistakes") {
                    this.mistakesView?.refresh();
                }
                return;
            }

            // scope === "chats" | "all"
            if (!this.activeChatId || !this.stores.peekChat(this.activeChatId)) {
                const chats = this.stores.chatStore.listChats();
                this.activeChatId = chats[0]?.id ?? this.stores.createEphemeralChat({ title: "New Chat", kind: "auto" }).id;
            } else if (ev.scope === "all") {
                // If an empty startup placeholder was active and real synced chats just arrived, switch to the latest one
                const cur = this.stores.peekChat(this.activeChatId);
                if (cur && cur.messages.length === 0 && cur.title === "New Chat") {
                    const real = this.stores.chatStore.listChats().find((c) => c.id !== cur.id && c.messageCount > 0);
                    if (real) {
                        this.activeChatId = real.id;
                        this.stores.chatStore.deleteChat(cur.id);
                    }
                }
            }
            this.renderHeaderSelect();
            this.syncMistakesBadge();
            if (this.viewMode === "graph") {
                this.graphView?.refresh();
            } else if (this.viewMode === "mistakes") {
                this.mistakesView?.refresh();
            } else if (this.viewMode === "chat") {
                if (ev.chatId && ev.chatId !== this.activeChatId) return;
                this.renderPlanStrip();
                this.renderTranscript();
                this.renderQuestionCard();
                this.syncComposerState();
            }
        });

        this.unsubRunner = this.runner.subscribe((changedChatId) => {
            if (changedChatId !== this.activeChatId || this.viewMode !== "chat") return;
            const st = this.runner.getState(changedChatId);
            const busyChanged = st.busy !== this.lastRunnerBusy;
            this.lastRunnerBusy = st.busy;

            if (busyChanged) {
                if (this.streamRenderRaf !== null) {
                    cancelAnimationFrame(this.streamRenderRaf);
                    this.streamRenderRaf = null;
                }
                this.renderStreamingSlot();
                this.renderQuestionCard();
                this.syncComposerState();
                if (this.sideAgentOpen) {
                    this.renderSideAgentPopover();
                }
                return;
            }

            if (this.streamRenderRaf === null) {
                this.streamRenderRaf = requestAnimationFrame(() => {
                    this.streamRenderRaf = null;
                    if (this.activeChatId === changedChatId && this.viewMode === "chat") {
                        this.renderStreamingSlot();
                        if (this.sideAgentOpen) {
                            const mainState = this.runner.getState(changedChatId);
                            const liveLabel = mainState.busy
                                ? mainState.activeToolStatus || "Generating…"
                                : "";
                            this.sideAgentStatusEl.textContent = liveLabel;
                            this.sideAgentStatusEl.classList.toggle("lh-side-agent__status--live", mainState.busy);
                        }
                    }
                });
            }
        });

        this.unsubSideNote = this.runner.subscribeSideNote((changedChatId, threadId) => {
            if (changedChatId !== this.activeChatId || this.viewMode !== "chat") return;
            const stream = this.runner.getSideNoteStream(threadId);
            if (stream?.busy) {
                if (!this.sideNoteRafs.has(threadId)) {
                    const raf = requestAnimationFrame(() => {
                        this.sideNoteRafs.delete(threadId);
                        if (this.activeChatId === changedChatId && this.viewMode === "chat") {
                            this.updateSideNoteInPlace(threadId);
                        }
                    });
                    this.sideNoteRafs.set(threadId, raf);
                }
            } else {
                const pendingRaf = this.sideNoteRafs.get(threadId);
                if (pendingRaf !== undefined) {
                    cancelAnimationFrame(pendingRaf);
                    this.sideNoteRafs.delete(threadId);
                }
                this.updateSideNoteInPlace(threadId);
            }
        });

        this.unsubSideAgent = this.runner.subscribeSideAgent((changedChatId) => {
            if (changedChatId !== this.activeChatId) return;
            this.syncSideAgentButton();
            if (!this.sideAgentOpen) return;
            if (this.sideAgentRaf === null) {
                this.sideAgentRaf = requestAnimationFrame(() => {
                    this.sideAgentRaf = null;
                    if (this.activeChatId === changedChatId && this.sideAgentOpen) {
                        this.renderSideAgentPopover();
                    }
                });
            }
        });

        this.boundFreehandMessageListener = (event: MessageEvent) => {
            const iframe = this.questionFreehandIframe;
            if (!iframe || !iframe.contentWindow || event.source !== iframe.contentWindow) return;
            if (!event.data || typeof event.data !== "object" || !this.questionDraft) return;

            if (event.data.type === "perfect-freehand-ready") {
                if (this.questionDraft.scribbleState) {
                    iframe.contentWindow.postMessage(
                        { type: "perfect-freehand-init", state: this.questionDraft.scribbleState },
                        "*",
                    );
                }
            } else if (event.data.type === "perfect-freehand-save" && typeof event.data.state === "string") {
                this.questionDraft.scribbleState = event.data.state;
                const toggleBtn = this.questionSlotEl?.querySelector(
                    ".lh-q-scribble-toggle",
                ) as HTMLElement | null;
                if (toggleBtn) {
                    const hasInk = event.data.state.length > 4 && event.data.state !== "[]";
                    toggleBtn.classList.toggle("lh-q-scribble-toggle--has-ink", hasInk);
                }
            }
        };
        window.addEventListener("message", this.boundFreehandMessageListener);
    }

    public destroy(): void {
        if (this.streamRenderRaf !== null) {
            cancelAnimationFrame(this.streamRenderRaf);
            this.streamRenderRaf = null;
        }
        if (this.sideAgentRaf !== null) {
            cancelAnimationFrame(this.sideAgentRaf);
            this.sideAgentRaf = null;
        }
        for (const raf of this.sideNoteRafs.values()) {
            cancelAnimationFrame(raf);
        }
        this.sideNoteRafs.clear();
        this.unsubStore?.();
        this.unsubRunner?.();
        this.unsubSideNote?.();
        this.unsubSideAgent?.();
        if (this.boundDocClickListener) {
            document.removeEventListener("click", this.boundDocClickListener);
        }
        if (this.boundDocKeydownListener) {
            document.removeEventListener("keydown", this.boundDocKeydownListener);
        }
        if (this.boundSelectionChangeListener) {
            document.removeEventListener("selectionchange", this.boundSelectionChangeListener);
        }
        if (this.boundDocMouseDownListener) {
            document.removeEventListener("mousedown", this.boundDocMouseDownListener);
        }
        if (this.boundFreehandMessageListener) {
            window.removeEventListener("message", this.boundFreehandMessageListener);
            this.boundFreehandMessageListener = undefined;
        }
        this.destroyQuestionMiniEditors();
        cleanupVisuals(this.rootElement);
        this.blockInput?.destroy();
        this.graphView?.destroy();
        this.mistakesView?.destroy();
    }

    private destroyQuestionMiniEditors(): void {
        for (const ed of this.questionMiniEditors) ed.destroy();
        this.questionMiniEditors = [];
        this.questionFreehandIframe = null;
    }

    public selectChat(chatId: string): void {
        this.activeChatId = chatId;
        this.viewMode = "chat";
        this.questionDraft = null;
        this.pausedQuestionToolCallId = null;
        this.syncViewMode();
        this.renderAllChat();
    }

    /** Jump directly to a specific chat, message, or step block from a SiYuan deep link. */
    public navigateToAnchor(anchor: LearnHarnessAnchor): void {
        const chat = this.stores.chatStore.getChat(anchor.chatId);
        if (!chat) {
            showMessage("That LearnHarness chat no longer exists.", 3000, "info");
            return;
        }

        if (this.activeChatId !== anchor.chatId || this.viewMode !== "chat") {
            this.selectChat(anchor.chatId);
        }

        if (!anchor.messageId) {
            requestAnimationFrame(() => {
                if (this.streamEl) this.streamEl.scrollTop = this.streamEl.scrollHeight;
            });
            return;
        }

        // Wait two frames so layout and any initial scroll-to-bottom have settled
        requestAnimationFrame(() => {
            requestAnimationFrame(() => {
                this.scrollToAnchorInStream(anchor);
            });
        });
    }

    private scrollToAnchorInStream(anchor: LearnHarnessAnchor): void {
        if (!this.streamEl || !anchor.messageId) return;
        const escapedMsgId =
            typeof CSS !== "undefined" && typeof CSS.escape === "function"
                ? CSS.escape(anchor.messageId)
                : anchor.messageId.replace(/"/g, '\\"');
        const msgEl = this.streamEl.querySelector(
            `.lh-msg[data-msg-id="${escapedMsgId}"]`,
        ) as HTMLElement | null;
        if (!msgEl) {
            showMessage("Opened chat — the referenced message is no longer present.", 2800, "info");
            return;
        }

        let targetEl: HTMLElement = msgEl;
        if (typeof anchor.blockIndex === "number") {
            const blockEl = msgEl.querySelector(
                `.lh-step-block[data-block-idx="${anchor.blockIndex}"]`,
            ) as HTMLElement | null;
            if (blockEl) targetEl = blockEl;
        }

        // Auto-open any enclosing collapsed <details> (e.g., Solution or Thinking pill)
        let parentDetails = targetEl.closest("details") as HTMLDetailsElement | null;
        while (parentDetails) {
            parentDetails.open = true;
            parentDetails = parentDetails.parentElement?.closest("details") as HTMLDetailsElement | null;
        }

        targetEl.scrollIntoView({ behavior: "smooth", block: "center" });

        // Clear any previous highlight and pulse the target region
        this.streamEl
            .querySelectorAll(".lh-jump-highlight")
            .forEach((el) => el.classList.remove("lh-jump-highlight"));
        if (this.jumpHighlightTimer !== null) {
            window.clearTimeout(this.jumpHighlightTimer);
            this.jumpHighlightTimer = null;
        }
        // Force reflow so re-jumping to the same block replays the animation
        void targetEl.offsetWidth;
        targetEl.classList.add("lh-jump-highlight");
        this.jumpHighlightTimer = window.setTimeout(() => {
            targetEl.classList.remove("lh-jump-highlight");
            this.jumpHighlightTimer = null;
        }, 2200);
    }

    private insertRegionReference(
        anchor: LearnHarnessAnchor,
        label: string,
        feedbackBtn?: HTMLElement | null,
        originalIconHtml?: string,
    ): boolean {
        const md = formatLearnHarnessRefMarkdown(label, anchor, this.callbacks.pluginName);
        const res = insertMarkdownAtCursor(md);
        if (res.ok) {
            if (feedbackBtn && originalIconHtml) {
                feedbackBtn.innerHTML = ICON.check;
                feedbackBtn.classList.add("lh-msg-action-btn--done");
                window.setTimeout(() => {
                    feedbackBtn.innerHTML = originalIconHtml;
                    feedbackBtn.classList.remove("lh-msg-action-btn--done");
                }, 1400);
            }
            showMessage("Inserted link at cursor", 1800, "info");
            return true;
        }
        showMessage(res.reason || "Could not insert into active note.", 3000, "info");
        return false;
    }

    /** Host a SiYuan block or note directly in the chat input box (or start a session from it). */
    public async startSessionFromSiyuanNote(docId: string, customPrompt?: string): Promise<void> {
        try {
            const exported = await readNoteMarkdown(docId);
            const title = exported.hPath.split("/").filter(Boolean).pop() || exported.hPath || docId;
            const excerpt = exported.content.slice(0, 6000);
            const liveDrawings = await captureAllEditorDrawingSnapshots(docId, 4);
            const drawingImages: NoteImageAttachment[] = liveDrawings.map((d) => ({
                path: d.path,
                dataUrl: d.dataUrl,
            }));

            const chat = this.stores.chatStore.createChat({
                title,
                kind: "teach",
                linkedDocId: docId,
                linkedDocTitle: title,
            });

            chat.messages.push(
                newSiyuanNoteContextMessage({
                    docId,
                    title,
                    hPath: exported.hPath,
                    markdownExcerpt:
                        drawingImages.length > 0
                            ? `${excerpt}\n\n[Attached ${drawingImages.length} live freehand drawing(s) from this note: ${drawingImages.map((i) => i.path).join(", ")}]`
                            : excerpt,
                    images: drawingImages.length > 0 ? drawingImages : undefined,
                }),
            );
            this.stores.chatStore.saveChat(chat);
            this.selectChat(chat.id);

            const prompt =
                customPrompt ||
                `I want to learn and master the topic in my SiYuan note ((${docId} "${title.replace(/"/g, "'")}")).`;
            await this.runner.sendUserMessage(chat.id, prompt);
        } catch (err: any) {
            showMessage(`Could not read SiYuan note: ${err?.message ?? String(err)}`, 4000, "error");
        }
    }

    /**
     * Start a focused LearnHarness session from one or more blocks selected via the SiYuan block gutter menu.
     * Automatically loads any embedded images in the block(s) plus surrounding sibling blocks (especially below)
     * so the agent can see the learner's attempts, rough work, or initial thoughts and spot misconceptions.
     */
    public async startSessionFromSiyuanBlocks(opts: {
        blockIds: string[];
        aboveIds?: string[];
        belowIds?: string[];
    }): Promise<void> {
        const { blockIds, aboveIds = [], belowIds = [] } = opts;
        if (blockIds.length === 0) return;

        const readBlockMd = async (id: string): Promise<{ md: string; hPath?: string; rootId?: string }> => {
            try {
                const blk = await getBlockById(id);
                if (blk) {
                    const md = (blk.markdown || blk.content || "").trim();
                    if (md) return { md, hPath: blk.hPath, rootId: blk.rootId };
                }
            } catch {
                // fallback below
            }
            try {
                const exported = await readNoteMarkdown(id);
                return { md: exported.content.trim(), hPath: exported.hPath, rootId: exported.id };
            } catch {
                return { md: "" };
            }
        };

        try {
            const targetParts: string[] = [];
            const capturedDrawings: Array<{ path: string; dataUrl: string }> = [];
            let primaryHPath = "";
            let primaryRootId = blockIds[0]!;

            for (const id of blockIds) {
                const res = await readBlockMd(id);
                const drawing = await captureBlockDrawingSnapshot(id, "freehand-focus");
                if (drawing) {
                    capturedDrawings.push(drawing);
                    const cleanedMd = res.md.replace(/<iframe[\s\S]*?<\/iframe>/gi, "").trim();
                    targetParts.push(
                        cleanedMd
                            ? `${cleanedMd}\n\n[Handwritten drawing / diagram attached as image: ${drawing.path}]`
                            : `[Handwritten drawing / diagram attached as image: ${drawing.path}]`,
                    );
                } else if (res.md) {
                    targetParts.push(res.md);
                }
                if (!primaryHPath && res.hPath) primaryHPath = res.hPath;
                if (res.rootId) primaryRootId = res.rootId;
            }

            if (targetParts.length === 0 && capturedDrawings.length === 0) {
                showMessage("Could not read content from the selected block.", 3000, "info");
                return;
            }

            const aboveParts: string[] = [];
            for (const id of aboveIds) {
                const res = await readBlockMd(id);
                if (res.md) aboveParts.push(res.md);
            }

            const belowParts: string[] = [];
            for (const id of belowIds) {
                const res = await readBlockMd(id);
                const drawing = await captureBlockDrawingSnapshot(id, "freehand-attempt");
                if (drawing) {
                    capturedDrawings.push(drawing);
                    const cleanedMd = res.md.replace(/<iframe[\s\S]*?<\/iframe>/gi, "").trim();
                    belowParts.push(
                        cleanedMd
                            ? `${cleanedMd}\n\n[Learner's handwritten attempt / diagram below attached as image: ${drawing.path}]`
                            : `[Learner's handwritten attempt / diagram below attached as image: ${drawing.path}]`,
                    );
                } else if (res.md) {
                    belowParts.push(res.md);
                }
            }

            const targetMd = targetParts.join("\n\n").slice(0, 4000);
            const aboveMd = aboveParts.join("\n\n").slice(0, 1200);
            const belowMd = belowParts.join("\n\n").slice(0, 3000);

            // Load embedded images from the focused block(s) and any attempt images right below,
            // plus any live drawing snapshots (e.g. siyuan-perfect-freehand).
            const imagePaths = Array.from(
                new Set([
                    ...extractAssetImagePaths(targetMd),
                    ...extractAssetImagePaths(belowMd),
                ]),
            ).slice(0, Math.max(0, 4 - capturedDrawings.length));
            const assetImages = imagePaths.length > 0 ? await readSiyuanImages(imagePaths, 4) : [];
            const images = [...capturedDrawings, ...assetImages].slice(0, 4);

            const sections: string[] = [`### Focused Block\n${targetMd}`];
            if (aboveMd) {
                sections.push(`### Context Immediately Above\n${aboveMd}`);
            }
            if (belowMd) {
                sections.push(
                    `### Notes / Attempts Immediately Below (check for learner's initial thoughts, rough work, or solution attempts)\n${belowMd}`,
                );
            }

            const noteTitle = primaryHPath.split("/").filter(Boolean).pop() || primaryHPath || "Selected Block";
            const plainSnippet = targetMd
                .replace(/!\[[^\]]*\]\([^)]+\)/g, "[Image]")
                .replace(/[#*_`>\[\]()]/g, " ")
                .replace(/\s+/g, " ")
                .trim();
            const sessionTitle =
                plainSnippet && plainSnippet !== "[Image]"
                    ? plainSnippet.slice(0, 48)
                    : `${noteTitle} — Block`;

            const chat = this.stores.chatStore.createChat({
                title: sessionTitle,
                kind: "teach",
                linkedDocId: blockIds[0]!,
                linkedDocTitle: sessionTitle,
            });
            chat.messages.push(
                newSiyuanNoteContextMessage({
                    docId: blockIds[0]!,
                    title: sessionTitle,
                    hPath: primaryHPath || primaryRootId,
                    markdownExcerpt: sections.join("\n\n"),
                    images: images.length > 0 ? images : undefined,
                }),
            );
            this.stores.chatStore.saveChat(chat);
            this.selectChat(chat.id);

            const hasBelow = Boolean(belowMd);
            const prompt = hasBelow
                ? `Help me learn and understand this block ((${blockIds[0]} "${sessionTitle.replace(/"/g, "'")}")). I've also included the surrounding blocks below it — if I wrote any attempts or initial thoughts there, use them to spot where I went wrong or what I'm missing.`
                : `Help me learn and understand this block ((${blockIds[0]} "${sessionTitle.replace(/"/g, "'")}")).`;
            await this.runner.sendUserMessage(chat.id, prompt);
        } catch (err: any) {
            showMessage(`Could not read SiYuan block: ${err?.message ?? String(err)}`, 4000, "error");
        }
    }

    /** Insert a block reference directly into the current chat's mini Protyle editor. */
    public async insertBlockIntoInput(blockId: string): Promise<void> {
        this.viewMode = "chat";
        this.syncViewMode();
        let label = blockId;
        try {
            const match = await getBlockById(blockId);
            if (match) {
                const rawLabel = (match.content || "").trim();
                if (rawLabel) {
                    label = rawLabel;
                } else if (/<iframe\b/i.test(match.markdown || "")) {
                    label = "Freehand Drawing";
                } else {
                    label = match.hPath || blockId;
                }
            }
        } catch {
            // ignore
        }
        this.blockInput.insertBlockReference(blockId, label);
    }

    private mount(): void {
        this.rootElement.innerHTML = `
            <div class="fn__flex-1 fn__flex-column lh-dock-chat">
                <div class="block__icons lh-chat-header">
                    <div class="lh-chat-header__left">
                        <button type="button" class="lh-header-icon-btn lh-back-btn" title="All Chats" aria-label="All Chats" data-action="toggle-chats-view">
                            ${ICON.back}
                        </button>
                        <span class="lh-chat-header__title"></span>
                    </div>
                    <div class="lh-chat-header__actions">
                        <button type="button" class="lh-header-icon-btn" title="Insert link to this chat at cursor" aria-label="Insert link to this chat at cursor" data-action="insert-chat-ref">
                            ${ICON.link}
                        </button>
                        <button type="button" class="lh-header-icon-btn" title="New Chat" aria-label="New Chat" data-action="new-chat">
                            ${ICON.plus}
                        </button>
                        <button type="button" class="lh-header-icon-btn lh-graph-toggle-btn" title="Knowledge Graph" aria-label="Toggle Knowledge Graph" data-action="toggle-graph">
                            ${ICON.graph}
                        </button>
                        <button type="button" class="lh-header-icon-btn lh-mistakes-toggle-btn" title="Mistake Database" aria-label="Toggle Mistake Database" data-action="toggle-mistakes">
                            ${ICON.mistakes}
                            <span class="lh-mistakes-btn-badge fn__none"></span>
                        </button>
                        <button type="button" class="lh-header-icon-btn" title="Settings" aria-label="Settings" data-action="open-settings">
                            ${ICON.settings}
                        </button>
                        <span class="lh-header-sep" aria-hidden="true"></span>
                        <span data-type="min" class="lh-header-icon-btn" title="Minimize" aria-label="Minimize">
                            ${ICON.minimize}
                        </span>
                    </div>
                </div>

                <div class="lh-plan-strip" style="display:none;"></div>

                <div class="lh-chats-view" style="display:none;">
                    <div class="lh-chats-view__search-bar">
                        <div class="lh-history-menu__search">
                            ${ICON.search}
                            <input type="text" class="lh-history-menu__input" placeholder="Search chats..." autocomplete="off" />
                        </div>
                    </div>
                    <div class="lh-chats-view__list"></div>
                </div>

                <div class="lh-chat-main">
                    <div class="lh-chat-stream-wrap">
                        <div class="lh-chat-stream">
                            <div class="lh-transcript"></div>
                            <div class="lh-streaming-slot"></div>
                            <div class="lh-question-slot"></div>
                        </div>
                    </div>

                    <div class="lh-floating-footer">
                        <button type="button" class="lh-scroll-bottom-btn fn__none" data-action="scroll-to-bottom" title="Scroll to bottom" aria-label="Scroll to bottom">
                            <svg viewBox="0 0 16 16" width="16" height="16"><path fill="currentColor" d="M8 2.5a.75.75 0 0 1 .75.75v7.69l2.72-2.72a.75.75 0 1 1 1.06 1.06l-4 4a.75.75 0 0 1-1.06 0l-4-4a.75.75 0 1 1 1.06-1.06l2.72 2.72V3.25A.75.75 0 0 1 8 2.5z"/></svg>
                        </button>
                        <div class="lh-side-agent-popover fn__none" role="dialog" aria-label="Side Agent">
                            <div class="lh-side-agent__header">
                                <div class="lh-side-agent__title-group">
                                    <span class="lh-side-agent__title">Side Agent</span>
                                    <span class="lh-side-agent__status"></span>
                                </div>
                                <div class="lh-side-agent__header-actions">
                                    <button type="button" class="lh-side-agent__icon-btn fn__none" data-action="side-agent-clear" title="Clear" aria-label="Clear">${ICON.trash}</button>
                                    <button type="button" class="lh-side-agent__icon-btn" data-action="side-agent-close" title="Close (Esc)" aria-label="Close">×</button>
                                </div>
                            </div>
                            <div class="lh-side-agent__messages fn__none"></div>
                            <form class="lh-side-agent__form">
                                <input type="text" class="lh-side-agent__input" placeholder="Ask…" autocomplete="off" />
                                <button type="submit" class="lh-side-agent__send-btn" title="Send" aria-label="Send">
                                    <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>
                                </button>
                            </form>
                        </div>
                        <div class="lh-composer-host"></div>
                    </div>
                </div>

                <div class="lh-graph-drawer" style="display:none;"></div>
                <div class="lh-mistakes-drawer" style="display:none;"></div>
                <div class="lh-selection-bar fn__none" role="toolbar" aria-label="Ask about selected text">
                    <button type="button" class="lh-selection-bar__btn" data-sel-action="explain" title="Break down this statement">${ICON.help}<span>Don't follow</span></button>
                    <button type="button" class="lh-selection-bar__btn" data-sel-action="bridge" title="Explain how this follows from the previous step">${ICON.bridge}<span>Why it follows</span></button>
                    <button type="button" class="lh-selection-bar__btn" data-sel-action="relevance" title="Explain why this matters to the goal">${ICON.target}<span>Relevance</span></button>
                    <button type="button" class="lh-selection-bar__btn" data-sel-action="example" title="Give a concrete example or intuition">${ICON.spark}<span>Example</span></button>
                    <button type="button" class="lh-selection-bar__btn" data-sel-action="custom" title="Ask your own question about this selection">${ICON.ask}<span>Ask</span></button>
                    <button type="button" class="lh-selection-bar__btn" data-sel-action="insert-cursor" title="Insert selection into active note at cursor">${ICON.insert}<span>Insert</span></button>
                    <button type="button" class="lh-selection-bar__btn" data-sel-action="insert-ref" title="Insert link to this region at cursor">${ICON.link}<span>Link</span></button>
                </div>
            </div>
        `;

        this.sessionTitleEl = this.rootElement.querySelector(".lh-chat-header__title") as HTMLElement;
        this.backBtnEl = this.rootElement.querySelector(".lh-back-btn") as HTMLElement;
        this.chatsViewEl = this.rootElement.querySelector(".lh-chats-view") as HTMLElement;
        this.sessionSearchEl = this.rootElement.querySelector(".lh-history-menu__input") as HTMLInputElement;
        this.sessionListEl = this.rootElement.querySelector(".lh-chats-view__list") as HTMLElement;
        this.selectionBarEl = this.rootElement.querySelector(".lh-selection-bar") as HTMLElement;
        this.graphBtnEl = this.rootElement.querySelector(".lh-graph-toggle-btn") as HTMLElement;
        this.mistakesBtnEl = this.rootElement.querySelector(".lh-mistakes-toggle-btn") as HTMLElement;
        this.mistakesBadgeEl = this.rootElement.querySelector(".lh-mistakes-btn-badge") as HTMLElement;
        this.planStripEl = this.rootElement.querySelector(".lh-plan-strip") as HTMLElement;
        this.chatBodyEl = this.rootElement.querySelector(".lh-chat-main") as HTMLElement;
        this.graphBodyEl = this.rootElement.querySelector(".lh-graph-drawer") as HTMLElement;
        this.mistakesBodyEl = this.rootElement.querySelector(".lh-mistakes-drawer") as HTMLElement;
        this.streamEl = this.rootElement.querySelector(".lh-chat-stream") as HTMLElement;
        this.scrollBottomBtnEl = this.rootElement.querySelector(".lh-scroll-bottom-btn") as HTMLElement;
        this.streamingSlotEl = this.rootElement.querySelector(".lh-streaming-slot") as HTMLElement;
        this.questionSlotEl = this.rootElement.querySelector(".lh-question-slot") as HTMLElement;
        this.blockInputContainerEl = this.rootElement.querySelector(".lh-composer-host") as HTMLElement;
        this.sideAgentPopoverEl = this.rootElement.querySelector(".lh-side-agent-popover") as HTMLElement;
        this.sideAgentMsgsEl = this.rootElement.querySelector(".lh-side-agent__messages") as HTMLElement;
        this.sideAgentStatusEl = this.rootElement.querySelector(".lh-side-agent__status") as HTMLElement;
        this.sideAgentInputEl = this.rootElement.querySelector(".lh-side-agent__input") as HTMLInputElement;
        this.sideAgentSendBtnEl = this.rootElement.querySelector(".lh-side-agent__send-btn") as HTMLButtonElement;

        this.blockInput = new SiYuanBlockInput(this.blockInputContainerEl, {
            app: this.callbacks.app,
            placeholder: "Write a message, press / for blocks, (( to reference notes...",
            getSttModelId: () => this.stores.settingsStore.get().sttModel || "oido_v2a",
            getPillsState: () => {
                const chat = this.peekActiveChat();
                const s = this.stores.settingsStore.get();
                const resolved = resolveModelConfig(s, chat?.settings);
                const modelLabel = resolved.modelLabel || resolved.model || "No AI model";
                const mode: ChatMode = chat?.kind ?? "auto";
                const resolvedMode = chat?.resolvedMode;
                const mechanicLabel = s.quizzingMechanic === "explain" ? "Explain" : "Quiz";
                return { mode, resolvedMode, modelLabel, mechanicLabel };
            },
            getModelGroups: (): ModelPickerGroup[] => {
                const chat = this.peekActiveChat();
                const s = this.stores.settingsStore.get();
                const resolved = resolveModelConfig(s, chat?.settings);
                const providers = getSiyuanAiProviders();

                return providers.map((p) => ({
                    providerId: p.id,
                    providerLabel: p.unsupportedAuth ? `${p.displayName} (Account auth)` : p.displayName,
                    models: p.models.map((m) => ({
                        id: m.id,
                        label: m.displayName || m.name,
                    })),
                    activeProviderId: resolved.provider,
                    activeModelId: resolved.modelId,
                }));
            },
            onSelectModel: (providerId: string, modelId: string) => {
                this.stores.settingsStore.save({ activeProvider: providerId, activeModel: modelId });

                const chat = this.getActiveChat();
                if (chat) {
                    chat.settings = { ...(chat.settings ?? {}), provider: providerId, modelId };
                    this.stores.chatStore.saveChat(chat);
                }
                const resolved = resolveModelConfig(this.stores.settingsStore.get(), { provider: providerId, modelId });
                showMessage(`Model: ${resolved.modelLabel || modelId}`, 2000, "info");
            },
            onOpenSettings: () => (this.callbacks.onOpenSiyuanAiSettings ?? this.callbacks.onOpenSettings)(),
            onAttachActiveNote: () => {
                const docId = getActiveSiyuanDocId();
                if (!docId) {
                    showMessage("Open a SiYuan note first to insert it.", 2500, "info");
                    return;
                }
                void this.insertBlockIntoInput(docId);
            },
            onSelectMode: (mode: ChatMode) => {
                const chat = this.getActiveChat();
                if (!chat) return;
                this.questionDraft = null;
                this.pausedQuestionToolCallId = null;
                this.runner.setChatMode(chat.id, mode);
                this.renderAllChat();
            },
            onCycleModel: () => {
                const providers = getSiyuanAiProviders().filter((p) => !p.unsupportedAuth);
                const flat = providers.flatMap((p) =>
                    p.models.map((m) => ({
                        providerId: p.id,
                        providerName: p.displayName,
                        modelId: m.id,
                        modelLabel: m.displayName || m.name,
                    })),
                );
                if (flat.length === 0) {
                    showMessage("No AI providers configured in SiYuan Settings → AI.", 2500, "info");
                    return;
                }
                const chat = this.getActiveChat();
                const resolved = resolveModelConfig(this.stores.settingsStore.get(), chat?.settings);
                const currIdx = flat.findIndex(
                    (item) => item.providerId === resolved.provider && item.modelId === resolved.modelId,
                );
                const next = flat[(currIdx + 1) % flat.length]!;
                this.stores.settingsStore.save({ activeProvider: next.providerId, activeModel: next.modelId });
                if (chat) {
                    chat.settings = { ...(chat.settings ?? {}), provider: next.providerId, modelId: next.modelId };
                    this.stores.chatStore.saveChat(chat);
                }
                showMessage(`Model: ${next.modelLabel}`, 2000, "info");
            },
            onToggleMechanic: () => {
                const s = this.stores.settingsStore.get();
                const nextMech = s.quizzingMechanic === "explain" ? "quiz" : "explain";
                this.stores.settingsStore.save({ quizzingMechanic: nextMech });
            },
            onToggleSideAgent: () => {
                this.toggleSideAgent();
            },
            onSubmit: (payload) => void this.handleUserSubmit(payload),
            onStop: () => {
                if (!this.activeChatId) return;
                if (this.runner.getState(this.activeChatId).busy) {
                    this.runner.abortTurn(this.activeChatId);
                    return;
                }
                const chat = this.peekActiveChat();
                const pending = chat ? danglingQuestionOf(chat.messages) : null;
                if (pending && this.pausedQuestionToolCallId !== pending.toolCallId) {
                    this.pausedQuestionToolCallId = pending.toolCallId;
                    this.renderQuestionCard();
                    this.syncComposerState();
                }
            },
        });

        this.graphView = new KnowledgeGraphView(this.graphBodyEl, this.stores, {
            onOpenChat: (chatId) => this.selectChat(chatId),
            onOpenSiyuanDoc: (docId) => this.callbacks.onOpenSiyuanDoc(docId),
            onStartPracticeFromGraph: (chatId) => {
                this.selectChat(chatId);
                void this.runner.runAgentTurn(chatId);
            },
            getActiveChatId: () => this.activeChatId,
        });

        this.mistakesView = new MistakesView(this.mistakesBodyEl, this.stores, {
            onOpenChat: (chatId) => this.selectChat(chatId),
            onPracticeMistakes: (entries) => this.launchPracticeFromMistakes(entries),
        });

        this.syncMistakesBadge();
        this.bindEvents();
        this.renderAllChat();
    }

    private syncMistakesBadge(): void {
        if (!this.mistakesBadgeEl) return;
        const count = this.stores.mistakeStore.list({ status: "active" }).length;
        if (count > 0) {
            this.mistakesBadgeEl.textContent = count > 99 ? "99+" : String(count);
            this.mistakesBadgeEl.classList.remove("fn__none");
        } else {
            this.mistakesBadgeEl.textContent = "";
            this.mistakesBadgeEl.classList.add("fn__none");
        }
    }

    private launchPracticeFromMistakes(entries: MistakeEntry[]): void {
        if (entries.length === 0) return;
        const title =
            entries.length === 1
                ? `Drill: ${entries[0]!.topic}`
                : `Mistake Drill (${entries.length} traps)`;
        const chat = this.stores.chatStore.createChat({ title, kind: "practice" });
        const summaryLines = entries.map(
            (m, i) =>
                `${i + 1}. [${m.topic} · ${m.category} · ×${m.count}] Cue: ${m.cue} | Trap: ${m.mistake} | Rule: ${m.rule}`,
        );
        const prompt =
            entries.length === 1
                ? `Drill me on this specific recurring mistake so I build the instinct to catch it:\n\n${summaryLines[0]}`
                : `Drill me with targeted exam-style problems specifically designed to test and fix these recurring mistakes:\n\n${summaryLines.join("\n")}`;
        this.selectChat(chat.id);
        void this.runner.sendUserMessage(chat.id, prompt);
    }

    private syncViewMode(): void {
        const isGraph = this.viewMode === "graph";
        const isMistakes = this.viewMode === "mistakes";
        const isChats = this.viewMode === "chats";
        const isChat = this.viewMode === "chat";

        this.chatBodyEl.style.display = isChat ? "flex" : "none";
        this.chatsViewEl.style.display = isChats ? "flex" : "none";
        this.graphBodyEl.style.display = isGraph ? "flex" : "none";
        this.mistakesBodyEl.style.display = isMistakes ? "flex" : "none";
        if (!isChat) this.planStripEl.style.display = "none";

        this.graphBtnEl.classList.toggle("lh-icon-active", isGraph);
        this.mistakesBtnEl.classList.toggle("lh-icon-active", isMistakes);
        this.backBtnEl.classList.toggle("lh-icon-active", isChats);
        this.backBtnEl.title = isChat ? "All Chats" : "Back to Chat";

        this.renderHeaderSelect();

        if (isGraph) {
            window.requestAnimationFrame(() => this.graphView?.refresh());
        } else if (isMistakes) {
            window.requestAnimationFrame(() => this.mistakesView?.refresh());
        } else if (isChats) {
            window.requestAnimationFrame(() => this.sessionSearchEl?.focus());
        } else if (this.chatViewDirty) {
            this.chatViewDirty = false;
            this.renderAllChat();
        } else {
            this.renderPlanStrip();
        }
    }

    private renderAllChat(): void {
        this.chatViewDirty = false;
        this.lastRunnerBusy = this.activeChatId ? this.runner.getState(this.activeChatId).busy : false;
        this.renderHeaderSelect();
        this.renderPlanStrip();
        this.renderTranscript();
        this.renderStreamingSlot();
        this.renderQuestionCard();
        this.syncComposerState();
        this.syncSideAgentButton();
        if (this.sideAgentOpen) this.renderSideAgentPopover();
    }

    private getActiveChat(): ChatRecord | null {
        if (!this.activeChatId) return null;
        return this.stores.chatStore.getChat(this.activeChatId);
    }

    private peekActiveChat(): Readonly<ChatRecord> | null {
        if (!this.activeChatId) return null;
        return this.stores.peekChat(this.activeChatId);
    }

    private formatRelativeTime(isoOrTs: string | number): string {
        const ts = typeof isoOrTs === "number" ? isoOrTs : Date.parse(isoOrTs);
        if (Number.isNaN(ts) || ts <= 0) return "";
        const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
        if (diffSec < 60) return "Just now";
        const diffMin = Math.floor(diffSec / 60);
        if (diffMin < 60) return `${diffMin}m ago`;
        const diffHr = Math.floor(diffMin / 60);
        if (diffHr < 24) return `${diffHr}h ago`;
        const diffDay = Math.floor(diffHr / 24);
        if (diffDay === 1) return "1d ago";
        if (diffDay < 30) return `${diffDay}d ago`;
        return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" });
    }

    private renderHeaderSelect(): void {
        const activeChat = this.peekActiveChat();
        if (this.sessionTitleEl) {
            if (this.viewMode === "chats") {
                this.sessionTitleEl.textContent = "Chats";
                this.sessionTitleEl.title = "All Chats";
            } else if (this.viewMode === "graph") {
                this.sessionTitleEl.textContent = "Knowledge Graph";
                this.sessionTitleEl.title = "Knowledge Graph";
            } else if (this.viewMode === "mistakes") {
                this.sessionTitleEl.textContent = "Mistake Database";
                this.sessionTitleEl.title = "Mistake Database";
            } else {
                const rawTitle = activeChat?.title?.trim();
                this.sessionTitleEl.textContent = rawTitle && rawTitle !== "New Chat" ? rawTitle : "";
                this.sessionTitleEl.title = rawTitle || "";
            }
        }

        if (!this.sessionListEl || this.viewMode !== "chats") return;

        const chats = this.stores.chatStore.listChats();

        const q = this.historySearchQuery.trim().toLowerCase();
        const filtered = q
            ? chats.filter(
                  (c) =>
                      c.title.toLowerCase().includes(q) ||
                      (c.linkedDocTitle ?? "").toLowerCase().includes(q),
              )
            : chats;

        if (filtered.length === 0) {
            this.sessionListEl.innerHTML = `<div class="lh-chats-view__empty">${
                q ? "No matching chats" : "No chats yet"
            }</div>`;
            return;
        }

        const itemsHtml = filtered.map((c) => {
            const isActive = c.id === this.activeChatId;
            const icon = effectiveChatMode(c) === "practice" ? ICON.target : ICON.chat;
            const metaParts = [
                c.linkedDocTitle ? c.linkedDocTitle : "",
                c.messageCount > 0 ? `${c.messageCount} msgs` : "Empty",
                this.formatRelativeTime(c.updatedAt),
            ].filter(Boolean);
            return `
                <div class="lh-chat-row ${isActive ? "lh-chat-row--active" : ""}" data-chat-id="${escapeHtml(c.id)}">
                    <span class="lh-chat-row__icon">${icon}</span>
                    <div class="lh-chat-row__body">
                        <div class="lh-chat-row__title" title="${escapeHtml(c.title)}">${escapeHtml(c.title)}</div>
                        <div class="lh-chat-row__meta">${escapeHtml(metaParts.join(" · "))}</div>
                    </div>
                    <button type="button" class="lh-chat-row__del-btn" data-delete-id="${escapeHtml(c.id)}" title="Delete chat">
                        ${ICON.trash}
                    </button>
                </div>
            `;
        });

        this.sessionListEl.innerHTML = itemsHtml.join("");
    }

    private renderPlanStrip(): void {
        if (this.viewMode !== "chat") {
            this.planStripEl.style.display = "none";
            this.renderedPlanKey = "hidden";
            return;
        }
        const chat = this.peekActiveChat();
        const tree = chat?.tree;
        if (!chat || !tree || tree.nodes.length === 0) {
            this.planStripEl.style.display = "none";
            if (this.renderedPlanKey !== "empty") {
                this.planStripEl.innerHTML = "";
                this.renderedPlanKey = "empty";
            }
            return;
        }

        const statuses = derivePlanStatusesLh(tree, chat.messages);
        const planKey = `${chat.id}|${tree.version ?? 0}|${tree.nodes.length}|${statuses.current ?? ""}|${Array.from(statuses.visited).join(",")}|${this.planExpanded ? 1 : 0}`;
        if (planKey === this.renderedPlanKey) return;
        this.renderedPlanKey = planKey;

        this.planStripEl.style.display = "block";
        let visitedCount = 0;
        let currentTitle = tree.nodes[0]?.title ?? "Plan";

        for (const n of tree.nodes) {
            const st = derivedNodeStatus(statuses, n.id);
            if (st === "visited") visitedCount++;
            if (st === "current") currentTitle = n.title;
        }

        const pct = tree.nodes.length > 0 ? Math.round((visitedCount / tree.nodes.length) * 100) : 0;

        this.planStripEl.innerHTML = `
            <div class="lh-plan-strip__bar" data-action="toggle-plan-strip">
                <span class="lh-plan-strip__summary">
                    <span class="lh-plan-strip__icon">${ICON.plan}</span>
                    <strong>${renderInlineMarkdown(currentTitle)}</strong>
                    <span class="lh-plan-strip__count">${visitedCount}/${tree.nodes.length}</span>
                </span>
                <span class="lh-plan-strip__chevron">${this.planExpanded ? "▴" : "▾"}</span>
            </div>
            <div class="lh-plan-strip__progress"><div class="lh-plan-strip__progress-fill" style="width:${pct}%"></div></div>
            ${
                this.planExpanded
                    ? `
                <div class="lh-plan-strip__drawer">
                    ${tree.nodes
                        .map((n) => {
                            const st = derivedNodeStatus(statuses, n.id);
                            const dot = `<span class="lh-plan-strip__dot lh-plan-strip__dot--${st}"></span>`;
                            return `
                                <div class="lh-plan-strip__node lh-plan-strip__node--${st}">
                                    ${dot}
                                    <span>${renderInlineMarkdown(n.title)}</span>
                                </div>
                            `;
                        })
                        .join("")}
                </div>
            `
                    : ""
            }
        `;
    }

    private renderTranscript(): void {
        const chat = this.peekActiveChat();
        const transcriptEl = this.rootElement.querySelector(".lh-transcript") as HTMLElement;
        if (!chat) {
            cleanupVisuals(transcriptEl);
            transcriptEl.innerHTML = "";
            this.renderedTranscriptChatId = null;
            return;
        }

        if (chat.messages.length === 0) {
            const mode: ChatMode = chat.kind ?? "auto";
            const emptySig = `empty:${chat.id}:${mode}`;
            if (transcriptEl.dataset.emptySig === emptySig) return;
            cleanupVisuals(transcriptEl);
            this.renderedTranscriptChatId = chat.id;
            transcriptEl.dataset.emptySig = emptySig;

            let title = "How can I help?";
            let subtitle =
                "Ask directly, say \"teach me...\" for a guided lesson, or \"practice...\" for drills. Use <code>((</code> to reference SiYuan notes.";
            let chipsHtml = `
                <div class="lh-chat-empty__chips">
                    <button type="button" class="lh-starter-chip" data-action="starter-prompt" data-prompt="Summarize the key ideas in my currently open note.">Summarize my open note</button>
                    <button type="button" class="lh-starter-chip" data-action="starter-prompt" data-prompt="Teach me the topic in my currently open note, starting from where my understanding ends.">Teach my open note</button>
                    <button type="button" class="lh-starter-chip" data-action="starter-prompt" data-prompt="Give me practice problems on the key concepts in my currently open note.">Practice my open note</button>
                </div>
            `;

            if (mode === "assistant") {
                title = "Assistant Mode";
                subtitle =
                    "Direct answers, derivations, visuals, and SiYuan note help — without probing or a fixed curriculum.";
                chipsHtml = `
                    <div class="lh-chat-empty__chips">
                        <button type="button" class="lh-starter-chip" data-action="starter-prompt" data-prompt="Summarize the key ideas in my currently open note.">Summarize my open note</button>
                        <button type="button" class="lh-starter-chip" data-action="starter-prompt" data-prompt="Explain the main concept in my currently open note clearly and directly.">Explain my open note</button>
                    </div>
                `;
            } else if (mode === "teach") {
                title = "What would you like to learn?";
                subtitle =
                    "Type a topic below, or use <code>((</code> to reference blocks from your SiYuan notes.";
                chipsHtml = `
                    <div class="lh-chat-empty__chips">
                        <button type="button" class="lh-starter-chip" data-action="starter-prompt" data-prompt="Teach me the topic in my currently open note, starting from where my understanding ends.">Teach my open note</button>
                        <button type="button" class="lh-starter-chip" data-action="starter-prompt" data-prompt="Help me work through the questions in my open note step by step.">Work through note questions</button>
                        <button type="button" class="lh-starter-chip" data-action="starter-prompt" data-prompt="Quiz me on the key concepts in my open note to find my weak spots.">Find my weak spots</button>
                    </div>
                `;
            } else if (mode === "practice") {
                title = "Practice Mode";
                subtitle =
                    "Type a topic below, or use <code>((</code> to reference blocks from your SiYuan notes for targeted problems.";
                chipsHtml = "";
            }

            transcriptEl.innerHTML = `
                <div class="lh-chat-empty">
                    <div class="lh-chat-empty__orb">${ICON.orb}</div>
                    <div class="lh-chat-empty__title">${title}</div>
                    <div class="lh-chat-empty__sub">${subtitle}</div>
                    ${chipsHtml}
                </div>
            `;
            this.syncScrollDownButton();
            return;
        }

        const resultsByCallId = new Map<string, LhToolResultMessage>();
        for (const m of chat.messages) {
            if (m.role === "toolResult") {
                resultsByCallId.set(m.toolCallId, m);
            }
        }

        const pendingQ = danglingQuestionOf(chat.messages);
        const activeProb = activeProblemOf(chat.messages);
        const pendingQId = pendingQ?.toolCallId ?? null;
        const activeProbId = activeProb?.toolCallId ?? null;

        interface RenderItem {
            key: string;
            sig: string;
            isAssistant: boolean;
            renderHtml: () => string;
        }

        const items: RenderItem[] = [];

        for (let i = 0; i < chat.messages.length; i++) {
            const m = chat.messages[i]!;

            if (m.role === "user") {
                const sig = `u:${m.content.length}:${m.images?.length ?? 0}:${m.files?.length ?? 0}:${m.timestamp ?? 0}`;
                items.push({
                    key: m.id,
                    sig,
                    isAssistant: false,
                    renderHtml: () => {
                        const imgsHtml =
                            m.images && m.images.length > 0
                                ? `<div class="lh-user-images">${m.images
                                      .map(
                                          (img) =>
                                              `<img class="lh-user-images__img" src="${escapeHtml(img.dataUrl)}" alt="${escapeHtml(img.path)}" title="${escapeHtml(img.path)}" />`,
                                      )
                                      .join("")}</div>`
                                : "";
                        const filesHtml =
                            m.files && m.files.length > 0
                                ? `<div class="lh-user-files">${m.files
                                      .map(
                                          (f) =>
                                              `<span class="lh-user-files__chip" title="${escapeHtml(f.name)}">${ICON.doc}<span>${escapeHtml(f.name)}</span></span>`,
                                      )
                                      .join("")}</div>`
                                : "";
                        const textHtml = m.content.trim() ? renderMarkdown(m.content) : "";
                        const timeStr = m.timestamp ? this.formatRelativeTime(m.timestamp) : "";
                        return `
                            <div class="lh-msg lh-msg--user" data-msg-id="${escapeHtml(m.id)}">
                                <div class="lh-msg__bubble b3-typography">${imgsHtml}${filesHtml}${textHtml}</div>
                                <div class="lh-msg__meta">
                                    ${timeStr ? `<span class="lh-msg__time">${escapeHtml(timeStr)}</span>` : ""}
                                    <button type="button" class="lh-msg-action-btn" data-action="copy-user-msg" data-msg-id="${escapeHtml(m.id)}" title="Copy message" aria-label="Copy message">${ICON.copy}</button>
                                    <button type="button" class="lh-msg-action-btn" data-action="undo-user-msg" data-msg-id="${escapeHtml(m.id)}" title="Undo to here" aria-label="Undo to here">${ICON.undo}</button>
                                </div>
                            </div>
                        `;
                    },
                });
                continue;
            }

            if (m.role === "custom") {
                if (m.customType === "siyuan-note-context") {
                    const details = (m.details ?? {}) as {
                        docId?: string;
                        title?: string;
                        hPath?: string;
                        images?: Array<{ path: string; dataUrl: string }>;
                    };
                    if (details.docId) {
                        const docId = details.docId;
                        const sig = `nc:${docId}:${details.title ?? ""}:${details.images?.length ?? 0}`;
                        items.push({
                            key: m.id,
                            sig,
                            isAssistant: false,
                            renderHtml: () => {
                                const imgBadge =
                                    details.images && details.images.length > 0
                                        ? `<span class="lh-block-ref__meta">${ICON.image}${details.images.length}</span>`
                                        : "";
                                return `
                                    <div class="lh-inline-note">
                                        <span class="lh-block-ref" data-action="open-siyuan-doc" data-doc-id="${escapeHtml(
                                            docId,
                                        )}" data-block-ref-id="${escapeHtml(docId)}">${ICON.doc}<span>${escapeHtml(
                                    details.title || details.hPath || docId,
                                )}</span>${imgBadge}</span>
                                    </div>
                                `;
                            },
                        });
                    }
                } else if (m.customType === "practice-thinking") {
                    const details = (m.details ?? {}) as { text?: string };
                    const body = details.text || m.content;
                    const sig = `pt:${body.length}:${m.timestamp ?? 0}`;
                    items.push({
                        key: m.id,
                        sig,
                        isAssistant: false,
                        renderHtml: () => {
                            const timeStr = m.timestamp ? this.formatRelativeTime(m.timestamp) : "";
                            return `
                                <div class="lh-msg lh-msg--user" data-msg-id="${escapeHtml(m.id)}">
                                    <div class="lh-msg__bubble b3-typography">${renderMarkdown(body)}</div>
                                    <div class="lh-msg__meta">
                                        ${timeStr ? `<span class="lh-msg__time">${escapeHtml(timeStr)}</span>` : ""}
                                        <button type="button" class="lh-msg-action-btn" data-action="copy-user-msg" data-msg-id="${escapeHtml(m.id)}" title="Copy message" aria-label="Copy message">${ICON.copy}</button>
                                        <button type="button" class="lh-msg-action-btn" data-action="undo-user-msg" data-msg-id="${escapeHtml(m.id)}" title="Undo to here" aria-label="Undo to here">${ICON.undo}</button>
                                    </div>
                                </div>
                            `;
                        },
                    });
                }
                continue;
            }

            if (m.role === "assistant") {
                const blockSig = m.content
                    .map((b) => {
                        if (b.type === "text") return `t:${b.text.length}`;
                        if (b.type === "thinking") return `th:${b.thinking.length}`;
                        if (b.type === "toolCall") {
                            const res = resultsByCallId.get(b.id);
                            const isPending = b.id === pendingQId ? "PQ" : b.id === activeProbId ? "AP" : "";
                            return `tc:${b.id}:${b.name}:${isPending}:${res ? res.id : "none"}`;
                        }
                        return "";
                    })
                    .join("|");
                items.push({
                    key: m.id,
                    sig: `a:${blockSig}`,
                    isAssistant: true,
                    renderHtml: () =>
                        this.renderAssistantMessage(chat, m, resultsByCallId, pendingQId, activeProbId),
                });
            }
        }

        // Full reset only when switching chats or transitioning out of empty state
        const needFullReset =
            this.renderedTranscriptChatId !== chat.id || Boolean(transcriptEl.dataset.emptySig);
        if (needFullReset) {
            cleanupVisuals(transcriptEl);
            transcriptEl.innerHTML = "";
            delete transcriptEl.dataset.emptySig;
            this.renderedTranscriptChatId = chat.id;
        }

        const existingByKey = new Map<string, HTMLElement>();
        Array.from(transcriptEl.children).forEach((child) => {
            const el = child as HTMLElement;
            const k = el.dataset.renderKey;
            if (k) existingByKey.set(k, el);
            else {
                cleanupVisuals(el);
                el.remove();
            }
        });

        const activeKeys = new Set(items.map((it) => it.key));
        for (const [k, el] of existingByKey.entries()) {
            if (!activeKeys.has(k)) {
                cleanupVisuals(el);
                el.remove();
                existingByKey.delete(k);
            }
        }

        let domChanged = needFullReset;
        const notesByKey = this.groupSideNotesByAnchor(chat);
        let cursorIdx = 0;

        for (const item of items) {
            const existing = existingByKey.get(item.key);
            if (existing && existing.dataset.renderSig === item.sig) {
                // Message is completely unchanged — leave DOM, 3D iframes, & side-notes untouched!
                const currentAtPos = transcriptEl.children[cursorIdx];
                if (currentAtPos !== existing) {
                    transcriptEl.insertBefore(existing, currentAtPos ?? null);
                }
                cursorIdx++;
                continue;
            }

            const html = item.renderHtml().trim();
            if (!html) {
                if (existing) {
                    cleanupVisuals(existing);
                    existing.remove();
                    domChanged = true;
                }
                continue;
            }

            const tmp = document.createElement("div");
            tmp.innerHTML = html;
            const nextEl = tmp.firstElementChild as HTMLElement | null;
            if (!nextEl) continue;

            nextEl.dataset.renderKey = item.key;
            nextEl.dataset.renderSig = item.sig;

            if (existing) {
                cleanupVisuals(existing);
                existing.replaceWith(nextEl);
            } else {
                const refNode = transcriptEl.children[cursorIdx] ?? null;
                transcriptEl.insertBefore(nextEl, refNode);
            }

            if (item.isAssistant) {
                this.decorateSingleAssistantMessage(nextEl, notesByKey);
            }
            hydrateVisuals(nextEl);
            domChanged = true;
            cursorIdx++;
        }

        if (domChanged) {
            this.syncScrollDownButton();
        }
    }

    private renderAssistantMessage(
        chat: ChatRecord,
        m: LhAssistantMessage,
        resultsByCallId: Map<string, LhToolResultMessage>,
        pendingQuestionCallId: string | null,
        activeProblemCallId: string | null,
    ): string {
        const parts: string[] = [];

        for (const block of m.content) {
            if (block.type === "thinking" && block.thinking.trim()) {
                parts.push(`
                    <details class="lh-subtle-pill">
                        <summary>${ICON.thought}<span>Reasoning</span></summary>
                        <div class="lh-subtle-pill__body">${escapeHtml(block.thinking)}</div>
                    </details>
                `);
            } else if (block.type === "text" && block.text.trim()) {
                parts.push(`<div class="lh-assistant-prose b3-typography">${renderMarkdown(block.text)}</div>`);
            } else if (block.type === "toolCall") {
                const res = resultsByCallId.get(block.id);

                // Quiet 1-line indicator for read-only SiYuan note / graph searches
                if (
                    block.name.startsWith("siyuan_") ||
                    block.name === "list_sessions" ||
                    block.name === "list_propositions" ||
                    block.name === "inspect_topic_mindset" ||
                    block.name === "search_mistakes"
                ) {
                    const summary = this.describeReadToolCall(block.name, block.arguments);
                    parts.push(`
                        <details class="lh-subtle-pill">
                            <summary>${ICON.search}<span>${escapeHtml(summary)}</span></summary>
                            <pre class="lh-subtle-pill__pre">${escapeHtml(
                                res ? res.content.map((c) => c.text).join("\n") : "Reading...",
                            )}</pre>
                        </details>
                    `);
                    continue;
                }

                // Quiet mistake logged pill with 1-click Undo
                if (block.name === "log_mistake" && res && !res.isError) {
                    const d = (res.details ?? {}) as {
                        mistakeId?: string;
                        previousCount?: number;
                        count?: number;
                        category?: MistakeCategory;
                        topic?: string;
                        cue?: string;
                        rule?: string;
                    };
                    const catMeta =
                        (d.category && MISTAKE_CATEGORY_META[d.category]) || MISTAKE_CATEGORY_META.recall_gap;
                    const labelText = d.cue || d.topic || "Mistake noted";
                    const countBadge = typeof d.count === "number" && d.count > 1 ? ` ×${d.count}` : "";
                    const stillExists = d.mistakeId ? Boolean(this.stores.mistakeStore.get(d.mistakeId)) : false;
                    parts.push(`
                        <div class="lh-mistake-pill">
                            <span class="lh-mistake-pill__dot" style="background:${catMeta.color}"></span>
                            <span class="lh-mistake-pill__cat">${escapeHtml(catMeta.label)}</span>
                            <span class="lh-mistake-pill__text">${escapeHtml(labelText)}${escapeHtml(countBadge)}</span>
                            ${
                                d.mistakeId && stillExists
                                    ? `<button type="button" class="lh-mistake-pill__undo" data-action="undo-mistake" data-mistake-id="${escapeHtml(
                                          d.mistakeId,
                                      )}" data-prev-count="${Number(d.previousCount ?? 0)}">Undo</button>`
                                    : `<span class="lh-mistake-pill__undone">Removed</span>`
                            }
                        </div>
                    `);
                    continue;
                }

                // Quiet mistake resolved pill
                if (block.name === "resolve_mistake" && res && !res.isError) {
                    const d = (res.details ?? {}) as { topic?: string; cue?: string };
                    parts.push(`
                        <div class="lh-mistake-pill lh-mistake-pill--resolved">
                            ${ICON.check}<span>Resolved mistake: ${escapeHtml(d.cue || d.topic || "Marked fixed")}</span>
                        </div>
                    `);
                    continue;
                }

                // Quiet Auto mode switch indicator
                if (block.name === "switch_mode" && res && !res.isError) {
                    const targetMode = String(block.arguments?.mode ?? "");
                    const modeTitle =
                        targetMode === "problem"
                            ? "Problem mode"
                            : targetMode === "teach"
                              ? "Teach mode"
                              : targetMode === "practice"
                                ? "Practice mode"
                                : "Assistant mode";
                    parts.push(`
                        <div class="lh-mode-switch-pill">
                            ${ICON.orb}<span>Switched to ${escapeHtml(modeTitle)}</span>
                        </div>
                    `);
                    continue;
                }

                // Collapsed diagnostic assessment status pill
                if (block.name === "probe_done") {
                    const assessment = (block.arguments?.assessment ?? {}) as Partial<ProbeAssessment>;
                    const strands = Array.isArray(assessment.strands) ? assessment.strands : [];
                    const summaryText = typeof assessment.summary === "string" ? assessment.summary.trim() : "";
                    const pillLabel =
                        strands.length > 0
                            ? `Assessed understanding (${strands.length} strand${strands.length === 1 ? "" : "s"})`
                            : "Assessed understanding";
                    const bodyParts: string[] = [];
                    if (summaryText) {
                        bodyParts.push(`<div class="b3-typography">${renderMarkdown(summaryText)}</div>`);
                    }
                    if (strands.length > 0) {
                        const itemsHtml = strands
                            .map((s) => {
                                const name = typeof s?.strand === "string" ? s.strand.trim() : "";
                                const detail = typeof s?.assessment === "string" ? s.assessment.trim() : "";
                                if (!name && !detail) return "";
                                return `<li>${name ? `<strong>${escapeHtml(name)}</strong>` : ""}${name && detail ? ": " : ""}${detail ? renderInlineMarkdown(detail) : ""}</li>`;
                            })
                            .filter(Boolean)
                            .join("");
                        if (itemsHtml) {
                            bodyParts.push(`<ul class="lh-subtle-pill__list">${itemsHtml}</ul>`);
                        }
                    }
                    parts.push(`
                        <details class="lh-subtle-pill">
                            <summary>${ICON.target}<span>${escapeHtml(pillLabel)}</span></summary>
                            ${
                                bodyParts.length > 0
                                    ? `<div class="lh-subtle-pill__body lh-subtle-pill__body--rich">${bodyParts.join("")}</div>`
                                    : ""
                            }
                        </details>
                    `);
                    continue;
                }

                // Collapsed lesson plan status pill
                if (block.name === "plan_init") {
                    if (res?.isError) continue;
                    const tree = (res?.details as { tree?: PlanTree } | undefined)?.tree;
                    const nodes = tree?.nodes ?? [];
                    let isUpdate = false;
                    outerPlanScan: for (const msg of chat.messages) {
                        if (msg.role !== "assistant") continue;
                        for (const b of msg.content) {
                            if (b.type !== "toolCall" || b.name !== "plan_init") continue;
                            if (b.id === block.id) break outerPlanScan;
                            const prevRes = resultsByCallId.get(b.id);
                            if (prevRes && !prevRes.isError) {
                                isUpdate = true;
                                break outerPlanScan;
                            }
                        }
                    }
                    const stepSuffix = nodes.length > 0 ? ` (${nodes.length} step${nodes.length === 1 ? "" : "s"})` : "";
                    const pillLabel = `${isUpdate ? "Updated lesson plan" : "Lesson plan ready"}${stepSuffix}`;
                    const listHtml =
                        nodes.length > 0
                            ? `<ol class="lh-subtle-pill__list lh-subtle-pill__list--ordered">${nodes
                                  .map((n) => `<li>${escapeHtml(n.title || n.id)}</li>`)
                                  .join("")}</ol>`
                            : "";
                    parts.push(`
                        <details class="lh-subtle-pill">
                            <summary>${ICON.plan}<span>${escapeHtml(pillLabel)}</span></summary>
                            ${
                                listHtml
                                    ? `<div class="lh-subtle-pill__body lh-subtle-pill__body--rich">${listHtml}</div>`
                                    : ""
                            }
                        </details>
                    `);
                    continue;
                }

                // Answered question summary in the chat history
                if (["probe", "recall", "quiz", "explain", "ask_user_question"].includes(block.name)) {
                    if (block.id === pendingQuestionCallId) {
                        continue; // Active at the bottom of the chat stream
                    }
                    if (res && !res.isError && res.details) {
                        parts.push(this.renderAnsweredQuestionBubble(res.details as QuestionAnswerData));
                    }
                    continue;
                }

                // Practice Problem
                if (block.name === "problem") {
                    if (block.id === activeProblemCallId) continue;
                    const stmt = String(block.arguments?.statement ?? "");
                    parts.push(`
                        <div class="lh-inline-card">
                            <div class="lh-inline-card__label">Problem</div>
                            <div class="b3-typography">${renderMarkdown(stmt)}</div>
                        </div>
                    `);
                    continue;
                }

                // Practice Conclude
                if (block.name === "conclude" && res && !res.isError) {
                    const verdict = String(block.arguments?.verdict ?? "");
                    const probInput = problemInputForConclude(chat.messages, block.id);
                    const modelSolution =
                        typeof probInput?.modelSolution === "string" ? probInput.modelSolution : "";
                    parts.push(`
                        <div class="lh-inline-card">
                            ${verdict ? `<div class="b3-typography">${renderMarkdown(verdict)}</div>` : ""}
                            ${
                                modelSolution
                                    ? `<details class="lh-subtle-pill" open><summary>Solution</summary><div class="b3-typography">${renderMarkdown(
                                          modelSolution,
                                      )}</div></details>`
                                    : ""
                            }
                        </div>
                    `);
                }
            }
        }

        if (parts.length === 0) return "";
        const hasProse = m.content.some((b) => b.type === "text" && b.text.trim().length > 0);
        const hasLinkableCard = m.content.some(
            (b) => b.type === "toolCall" && (b.name === "conclude" || b.name === "problem"),
        );
        if (hasProse || hasLinkableCard) {
            parts.push(`
                <div class="lh-msg__meta lh-msg__meta--assistant">
                    ${
                        hasProse
                            ? `<button type="button" class="lh-msg-action-btn" data-action="copy-assistant-msg" data-msg-id="${escapeHtml(m.id)}" title="Copy message as Markdown" aria-label="Copy message as Markdown">${ICON.copy}</button>
                    <button type="button" class="lh-msg-action-btn" data-action="insert-assistant-msg" data-msg-id="${escapeHtml(m.id)}" title="Insert full message into active note at cursor" aria-label="Insert full message into active note">${ICON.insert}</button>`
                            : ""
                    }
                    <button type="button" class="lh-msg-action-btn" data-action="insert-assistant-ref" data-msg-id="${escapeHtml(m.id)}" title="Insert link to this response at cursor" aria-label="Insert link to this response at cursor">${ICON.link}</button>
                </div>
            `);
        }
        return `<div class="lh-msg lh-msg--assistant" data-msg-id="${escapeHtml(m.id)}">${parts.join("\n")}</div>`;
    }

    private describeReadToolCall(name: string, args: Record<string, unknown>): string {
        if (name === "siyuan_get_active_note") {
            return "Read active SiYuan note";
        }
        if (name === "siyuan_find_notes") {
            return `Searched notes: "${String(args.query ?? "") || "recent"}"`;
        }
        if (name === "siyuan_grep_notes") {
            return `Searched blocks: "${String(args.query ?? "")}"`;
        }
        if (name === "siyuan_read_note") {
            return `Read SiYuan note (${String(args.id ?? "").slice(0, 14)}...)`;
        }
        if (name === "siyuan_view_image") {
            return `Inspected image (${String(args.path ?? "").split("/").pop() || "image"})`;
        }
        if (name === "siyuan_view_drawing") {
            const bid = String(args.blockId ?? "").trim();
            return bid ? `Inspected freehand canvas (${bid.slice(-6)})` : "Inspected freehand canvas(es) in active note";
        }
        if (name === "siyuan_list_notebooks") {
            return "Checked SiYuan notebooks";
        }
        if (name === "inspect_topic_mindset") {
            return `Checked topic mindset: "${String(args.query ?? "")}"`;
        }
        if (name === "search_mistakes") {
            const q = String(args.query ?? "").trim();
            return q ? `Checked mistake history: "${q}"` : "Checked top active mistakes";
        }
        return "Checked Knowledge Graph";
    }

    private renderAnsweredQuestionBubble(ans: QuestionAnswerData): string {
        if (ans.dismissed) {
            return `
                <div class="lh-qa-history lh-qa-history--skipped">
                    <div class="lh-qa-history__q b3-typography">${renderMarkdown(ans.questionText)}</div>
                    <div class="lh-qa-history__a">Skipped</div>
                </div>
            `;
        }

        const selectedText =
            ans.answers && ans.answers.length > 0
                ? ans.answers.map((a) => a.label).join("; ")
                : ans.text || ans.other || (ans.dontKnow ? "I don't know" : "");

        const badge =
            ans.correct === true ? "✓ " : ans.correct === false ? "✗ " : "";
        const statusMod =
            ans.correct === true
                ? "lh-qa-history--correct"
                : ans.correct === false
                  ? "lh-qa-history--wrong"
                  : "";

        return `
            <div class="lh-qa-history ${statusMod}">
                <div class="lh-qa-history__q b3-typography">${renderMarkdown(ans.questionText)}</div>
                <div class="lh-qa-history__a b3-typography"><strong>${badge}You:</strong> ${renderInlineMarkdown(selectedText)}</div>
                ${
                    ans.explanation
                        ? `<div class="lh-qa-history__exp b3-typography">${renderMarkdown(ans.explanation)}</div>`
                        : ""
                }
            </div>
        `;
    }

    private renderStreamingSlot(): void {
        if (!this.activeChatId) {
            if (this.streamingSlotEl.childElementCount > 0) {
                cleanupVisuals(this.streamingSlotEl);
                this.streamingSlotEl.innerHTML = "";
            }
            return;
        }
        const st = this.runner.getState(this.activeChatId);
        if (!st.busy && !st.error) {
            if (this.streamingSlotEl.childElementCount > 0) {
                cleanupVisuals(this.streamingSlotEl);
                this.streamingSlotEl.innerHTML = "";
            }
            return;
        }

        // Maintain stable child hosts so completed visual blocks (3D iframes/diagrams)
        // are NEVER torn down while subsequent text tokens stream in underneath.
        let wrap = this.streamingSlotEl.querySelector<HTMLElement>(".lh-stream-wrap");
        if (!wrap) {
            this.streamingSlotEl.innerHTML = `
                <div class="lh-msg lh-msg--assistant lh-stream-wrap">
                    <div class="lh-assistant-prose b3-typography lh-stream-prose-host"></div>
                    <div class="lh-stream-status-host"></div>
                </div>
            `;
            wrap = this.streamingSlotEl.querySelector<HTMLElement>(".lh-stream-wrap")!;
        }

        const proseHost = wrap.querySelector<HTMLElement>(".lh-stream-prose-host")!;
        const statusHost = wrap.querySelector<HTMLElement>(".lh-stream-status-host")!;

        const textParts: string[] = [];
        if (st.streamingMessage) {
            for (const b of st.streamingMessage.content) {
                if (b.type === "text" && b.text) {
                    textParts.push(b.text);
                }
            }
        }
        const combinedText = textParts.join("\n\n");
        if (combinedText) {
            proseHost.classList.remove("fn__none");
            patchStreamingMarkdown(proseHost, combinedText);
        } else {
            if (proseHost.childElementCount > 0) {
                cleanupVisuals(proseHost);
                proseHost.innerHTML = "";
            }
            proseHost.classList.add("fn__none");
        }

        const statusParts: string[] = [];
        if (st.activeToolStatus) {
            statusParts.push(
                `<div class="lh-typing-indicator"><span class="lh-typing-dots"><span></span><span></span><span></span></span><span>${escapeHtml(st.activeToolStatus)}</span></div>`,
            );
        } else if (st.busy && !combinedText) {
            statusParts.push(
                `<div class="lh-typing-indicator"><span class="lh-typing-dots"><span></span><span></span><span></span></span><span>Thinking</span></div>`,
            );
        }
        if (st.error) {
            statusParts.push(`<div class="lh-error-banner">${escapeHtml(st.error)}</div>`);
        }
        const statusHtml = statusParts.join("\n");
        if (statusHost.dataset.lastHtml !== statusHtml) {
            statusHost.dataset.lastHtml = statusHtml;
            statusHost.innerHTML = statusHtml;
        }
        this.syncScrollDownButton();
    }

    private renderQuestionCard(force = false): void {
        const chat = this.peekActiveChat();
        if (!chat) {
            if (this.renderedQuestionKey !== "none") {
                this.destroyQuestionMiniEditors();
                cleanupVisuals(this.questionSlotEl);
                this.questionSlotEl.innerHTML = "";
                this.renderedQuestionKey = "none";
            }
            return;
        }

        const st = this.runner.getState(chat.id);
        if (st.busy) {
            if (this.renderedQuestionKey !== "busy") {
                this.destroyQuestionMiniEditors();
                cleanupVisuals(this.questionSlotEl);
                this.questionSlotEl.innerHTML = "";
                this.renderedQuestionKey = "busy";
            }
            return;
        }

        const pendingQ = danglingQuestionOf(chat.messages);
        const activeProb = activeProblemOf(chat.messages);
        const isPracticeMode = effectiveChatMode(chat) === "practice";
        const hasPracticeHistory =
            isPracticeMode &&
            chat.messages.some(
                (m) =>
                    m.role === "assistant" &&
                    m.content.some((b) => b.type === "toolCall" && b.name === "problem"),
            );
        const scribbleFlag =
            this.questionDraft && pendingQ && this.questionDraft.toolCallId === pendingQ.toolCallId
                ? `${this.questionDraft.scribbleOpen ? 1 : 0}:${this.questionDraft.scribbleExpanded ? 1 : 0}:${this.questionDraft.scribbleSnapshot ? 1 : 0}`
                : "0";
        const nextKey = pendingQ
            ? `q:${chat.id}:${pendingQ.toolCallId}:${this.pausedQuestionToolCallId === pendingQ.toolCallId ? "paused" : "open"}:${scribbleFlag}`
            : isPracticeMode && activeProb
              ? `prob:${chat.id}:${activeProb.toolCallId}`
              : hasPracticeHistory && !activeProb
                ? `next:${chat.id}`
                : `idle:${chat.id}`;

        if (!force && nextKey === this.renderedQuestionKey) {
            return;
        }
        this.renderedQuestionKey = nextKey;

        this.destroyQuestionMiniEditors();
        cleanupVisuals(this.questionSlotEl);

        // 1. Active Question Card (inline at the bottom of the chat stream)
        if (pendingQ) {
            if (this.pausedQuestionToolCallId === pendingQ.toolCallId) {
                const qd = buildQuestionDataFromToolCall(pendingQ.toolCallId, pendingQ.tool, pendingQ.input);
                const snippet = qd.question.replace(/\s+/g, " ").trim().slice(0, 72);
                this.questionSlotEl.innerHTML = `
                    <div class="lh-paused-question-bar">
                        <div class="lh-paused-question-bar__info">
                            <span class="lh-paused-question-bar__eyebrow">Question paused</span>
                            <span class="lh-paused-question-bar__snippet">${escapeHtml(snippet)}${qd.question.length > 72 ? "…" : ""}</span>
                        </div>
                        <button type="button" class="lh-q-btn lh-q-btn--primary" data-action="resume-question">Resume</button>
                    </div>
                `;
                this.syncScrollDownButton();
                return;
            }
            const qd = buildQuestionDataFromToolCall(pendingQ.toolCallId, pendingQ.tool, pendingQ.input);
            if (!this.questionDraft || this.questionDraft.toolCallId !== pendingQ.toolCallId) {
                this.questionDraft = {
                    toolCallId: pendingQ.toolCallId,
                    selectedValues: new Set<string>(),
                    otherSelected: false,
                    otherText: "",
                    freeText: "",
                    thinking: "",
                    confidenceIndex: DEFAULT_CONFIDENCE_INDEX,
                    scribbleOpen: false,
                    scribbleExpanded: false,
                    scribbleState: "",
                };
            }
            const draft = this.questionDraft;
            const confValue = CONFIDENCE_STOPS[draft.confidenceIndex] ?? 50;
            const showConfidence = qd.kind !== "ask";
            const kindLabel =
                pendingQ.tool === "probe" || pendingQ.tool === "recall"
                    ? "Diagnostic Probe"
                    : pendingQ.tool === "quiz" || pendingQ.tool === "explain"
                      ? "Check Understanding"
                      : "Question";

            this.questionSlotEl.innerHTML = `
                <div class="lh-question-card">
                    <div class="lh-question-card__eyebrow">${kindLabel}</div>
                    <div class="lh-question-card__q b3-typography">${renderMarkdown(qd.question)}</div>
                    ${qd.context ? `<div class="lh-question-card__ctx b3-typography">${renderMarkdown(qd.context)}</div>` : ""}

                    ${
                        qd.mode === "text"
                            ? `<div class="lh-q-freetext-host"></div>`
                            : `
                        <div class="lh-question-card__options">
                            ${qd.options
                                .map((opt, idx) => {
                                    const isSel = draft.selectedValues.has(opt.value);
                                    const cleanLabel = opt.label.replace(/\s*\(recommended\)\s*$/i, "").trim();
                                    return `
                                        <div class="lh-opt ${isSel ? "lh-opt--selected" : ""}" data-action="toggle-option" data-opt-value="${escapeHtml(
                                        opt.value,
                                    )}">
                                            <span class="lh-opt__key">${idx + 1}</span>
                                            <div class="lh-opt__body b3-typography">${renderInlineMarkdown(cleanLabel)}</div>
                                        </div>
                                    `;
                                })
                                .join("")}
                            ${
                                qd.kind === "ask"
                                    ? `
                                <div class="lh-opt lh-opt--other ${draft.otherSelected ? "lh-opt--selected" : ""}" data-action="toggle-other">
                                    <span class="lh-opt__key">+</span>
                                    <input type="text" class="lh-q-other" placeholder="Other..." value="${escapeHtml(
                                        draft.otherText,
                                    )}" />
                                </div>
                            `
                                    : ""
                            }
                        </div>
                    `
                    }

                    <div class="lh-q-thinking-wrap">
                        <label class="lh-q-thinking-label">Thinking <span class="lh-q-thinking-opt">(optional)</span></label>
                        <div class="lh-q-thinking-host"></div>
                        ${
                            draft.scribbleOpen
                                ? `<div class="lh-freehand-frame ${draft.scribbleExpanded ? "lh-freehand-frame--expanded" : ""}">
                                    <iframe class="lh-freehand-iframe" src="/plugins/siyuan-learnharness/freehand/app.html" title="Perfect Freehand Scribble Pad"></iframe>
                                   </div>`
                                : ""
                        }
                    </div>

                    ${
                        showConfidence
                            ? `
                        <div class="lh-conf-bar">
                            <span>Confidence</span>
                            <div class="lh-conf-bar__stops">
                                ${CONFIDENCE_STOPS.map(
                                    (stop, sIdx) => `
                                    <button class="lh-conf-chip ${
                                        sIdx === draft.confidenceIndex ? "lh-conf-chip--active" : ""
                                    }" type="button" data-action="set-confidence" data-conf-idx="${sIdx}">${stop}%</button>
                                `,
                                ).join("")}
                            </div>
                        </div>
                    `
                            : ""
                    }

                    <div class="lh-question-card__actions">
                        <button class="lh-q-btn lh-q-btn--primary" type="button" data-action="submit-question-answer">
                            Submit${showConfidence ? ` · ${confValue}%` : ""}
                        </button>
                        <button class="lh-q-btn lh-q-btn--ghost" type="button" data-action="submit-dont-know">I don't know</button>
                        <button class="lh-q-btn lh-q-btn--subtle" type="button" data-action="skip-question">Skip</button>
                    </div>
                </div>
            `;

            const submitCurrentQuestion = () => {
                void this.submitActiveQuestionDraft(false);
            };

            const ftHost = this.questionSlotEl.querySelector(".lh-q-freetext-host") as HTMLElement | null;
            if (ftHost) {
                this.questionMiniEditors.push(
                    new SiYuanMiniEditor(ftHost, {
                        app: this.callbacks.app,
                        placeholder: "Type your answer... (/ for blocks, (( to reference notes)",
                        initialText: draft.freeText,
                        enableVoice: true,
                        getSttModelId: () => this.stores.settingsStore.get().sttModel || "oido_v2a",
                        onChange: (val) => {
                            draft.freeText = val;
                        },
                        onSubmit: submitCurrentQuestion,
                    }),
                );
            }

            const thinkingHost = this.questionSlotEl.querySelector(".lh-q-thinking-host") as HTMLElement | null;
            if (thinkingHost) {
                const scribbleActionsHtml = `
                    ${
                        draft.scribbleOpen
                            ? `<button type="button" class="lh-composer-icon-btn lh-q-mini-btn" data-action="toggle-question-scribble-expand" title="${
                                  draft.scribbleExpanded ? "Compact canvas" : "Expand canvas"
                              }" aria-label="${
                                  draft.scribbleExpanded ? "Compact canvas" : "Expand canvas"
                              }">${draft.scribbleExpanded ? ICON.collapse : ICON.expand}</button>`
                            : ""
                    }
                    <button type="button" class="lh-composer-icon-btn lh-q-mini-btn lh-q-scribble-toggle ${
                        draft.scribbleOpen ? "lh-q-icon-btn--active" : ""
                    } ${
                        draft.scribbleState && draft.scribbleState !== "[]"
                            ? "lh-q-scribble-toggle--has-ink"
                            : ""
                    }" data-action="toggle-question-scribble" title="Scribble pad" aria-label="Scribble pad">${ICON.scribble}</button>
                `;
                this.questionMiniEditors.push(
                    new SiYuanMiniEditor(thinkingHost, {
                        app: this.callbacks.app,
                        placeholder: "Share your reasoning, hunches, or where you're unsure...",
                        initialText: draft.thinking,
                        enableVoice: true,
                        extraActionsHtml: scribbleActionsHtml,
                        getSttModelId: () => this.stores.settingsStore.get().sttModel || "oido_v2a",
                        onChange: (val) => {
                            draft.thinking = val;
                        },
                        onSubmit: submitCurrentQuestion,
                    }),
                );
            }

            this.questionFreehandIframe = this.questionSlotEl.querySelector(
                ".lh-freehand-iframe",
            ) as HTMLIFrameElement | null;

            const otherEl = this.questionSlotEl.querySelector(".lh-q-other") as HTMLInputElement | null;
            otherEl?.addEventListener("input", () => {
                draft.otherText = otherEl.value;
                draft.otherSelected = true;
            });
            hydrateVisuals(this.questionSlotEl);
            this.syncScrollDownButton();
            return;
        }

        // 2. Active Practice Problem Card
        if (isPracticeMode && activeProb) {
            const stmt = String(activeProb.input?.statement ?? "");
            this.questionSlotEl.innerHTML = `
                <div class="lh-question-card">
                    <div class="lh-question-card__q b3-typography">${renderMarkdown(stmt)}</div>
                    <div class="lh-question-card__actions">
                        <span class="lh-muted-hint">Reply in the chat box below with your work or solution</span>
                        <button class="b3-button b3-button--cancel" type="button" data-action="dismiss-problem">Give Up</button>
                    </div>
                </div>
            `;
            hydrateVisuals(this.questionSlotEl);
            return;
        }

        // 3. Practice between-problem Next button
        if (hasPracticeHistory && !activeProb) {
            this.questionSlotEl.innerHTML = `
                <div class="lh-next-problem-bar">
                    <button class="b3-button" type="button" data-action="next-problem">Next Problem →</button>
                </div>
            `;
            return;
        }

        this.questionSlotEl.innerHTML = "";
    }

    private syncComposerState(): void {
        const chat = this.peekActiveChat();
        const busy = chat ? this.runner.getState(chat.id).busy : false;
        const pending = chat && !busy ? danglingQuestionOf(chat.messages) : null;
        const hasActiveQuestion = Boolean(pending && this.pausedQuestionToolCallId !== pending.toolCallId);
        this.blockInput?.setBusy(busy, hasActiveQuestion);
        this.blockInput?.refreshPills();
    }

    private async attachSiyuanContextForId(chat: ChatRecord, blockId: string, passive = false): Promise<boolean> {
        let title = blockId;
        let hPath = blockId;
        let rawMarkdown = "";
        let fullExcerpt = "";
        let isDocBlock = false;
        try {
            const match = await getBlockById(blockId);
            if (match) {
                isDocBlock = match.type === "d" || match.id === match.rootId;
                const cleanTitle = (match.content || "").trim();
                title = (cleanTitle || (/<iframe\b/i.test(match.markdown || "") ? "Freehand Drawing" : match.hPath || blockId)).slice(0, 80);
                hPath = match.hPath || blockId;
                rawMarkdown = match.markdown || match.content || "";
                fullExcerpt = rawMarkdown;
            }
            const exported = await readNoteMarkdown(blockId);
            if (exported.content) {
                rawMarkdown = exported.content;
                fullExcerpt = exported.content.slice(0, 6000);
                if (exported.hPath) hPath = exported.hPath;
            }
        } catch {
            // Use block markdown from SQLite if exportMdContent fails on a leaf block
        }

        // Capture live freehand / whiteboard canvas snapshots from the referenced block or open document
        const capturedDrawings: NoteImageAttachment[] = [];
        const singleDrawing = await captureBlockDrawingSnapshot(blockId, "freehand-ref");
        if (singleDrawing) {
            capturedDrawings.push(singleDrawing);
        } else if (isDocBlock || !rawMarkdown) {
            const docDrawings = await captureAllEditorDrawingSnapshots(blockId, 4);
            for (const d of docDrawings) {
                capturedDrawings.push({ path: d.path, dataUrl: d.dataUrl });
            }
        }

        if (capturedDrawings.length > 0) {
            const cleanedExcerpt = fullExcerpt.replace(/<iframe[\s\S]*?<\/iframe>/gi, "").trim();
            const drawingNote = `[Handwritten freehand drawing(s) attached as image: ${capturedDrawings.map((d) => d.path).join(", ")}]`;
            fullExcerpt = cleanedExcerpt ? `${cleanedExcerpt}\n\n${drawingNote}` : drawingNote;
            if (title === blockId) title = "Freehand Drawing";
        }

        // Also load embedded asset images for single-block references (up to 4 total images)
        const remainingSlots = Math.max(0, 4 - capturedDrawings.length);
        const assetPaths = !isDocBlock && remainingSlots > 0 ? extractAssetImagePaths(fullExcerpt).slice(0, remainingSlots) : [];
        const assetImages = assetPaths.length > 0 ? await readSiyuanImages(assetPaths, remainingSlots) : [];
        const allImages = [...capturedDrawings, ...assetImages];

        if (!fullExcerpt && allImages.length === 0) return false;

        if (!chat.linkedDocId) {
            chat.linkedDocId = blockId;
            chat.linkedDocTitle = title;
        }

        chat.messages.push(
            newSiyuanNoteContextMessage({
                docId: blockId,
                title,
                hPath,
                markdownExcerpt: fullExcerpt,
                passive,
                images: allImages.length > 0 ? allImages : undefined,
            }),
        );
        return true;
    }

    private async handleUserSubmit(payload: {
        displayMarkdown: string;
        referencedBlockIds: string[];
        imagePaths?: string[];
        uploadedImages?: NoteImageAttachment[];
        uploadedFiles?: UploadedFileAttachment[];
    }): Promise<void> {
        const chat = this.getActiveChat();
        if (!chat) return;

        let attachedAny = false;

        // If the user explicitly referenced any SiYuan blocks inside the mini Protyle editor (via [[ / (( or Attach),
        // attach their read-only content so the Prober / Teacher knows the exact block contents.
        // Active open tabs are NOT auto-attached; the agent can call `siyuan_get_active_note` on demand if needed.
        if (payload.referencedBlockIds.length > 0) {
            for (const blockId of payload.referencedBlockIds) {
                if (await this.attachSiyuanContextForId(chat, blockId, false)) {
                    attachedAny = true;
                }
            }
        }

        if (attachedAny) {
            this.stores.chatStore.saveChat(chat);
        }

        const userImagePaths = Array.from(
            new Set([...(payload.imagePaths ?? []), ...extractAssetImagePaths(payload.displayMarkdown)]),
        );
        const siyuanImages = userImagePaths.length > 0 ? await readSiyuanImages(userImagePaths, 12) : [];
        const allImages = [...(payload.uploadedImages ?? []), ...siyuanImages];
        const allFiles = payload.uploadedFiles ?? [];

        // If we're in an active practice problem, route the message as practice thinking/solution
        const activeProb = activeProblemOf(chat.messages);
        if (effectiveChatMode(chat) === "practice" && activeProb) {
            await this.runner.submitPracticeThinking(
                chat.id,
                payload.displayMarkdown,
                allImages.length > 0 ? allImages : undefined,
            );
            return;
        }

        await this.runner.sendUserMessage(
            chat.id,
            payload.displayMarkdown,
            allImages.length > 0 ? allImages : undefined,
            allFiles.length > 0 ? allFiles : undefined,
        );
    }

    private bindEvents(): void {
        this.boundDocKeydownListener = (ev: KeyboardEvent) => {
            if (ev.key === "Escape") {
                if (this.sideAgentOpen) {
                    this.toggleSideAgent();
                    return;
                }
                if (this.viewMode === "chats") {
                    this.viewMode = "chat";
                    this.syncViewMode();
                }
                this.hideSelectionBar();
            }
        };
        document.addEventListener("keydown", this.boundDocKeydownListener);

        this.sessionSearchEl?.addEventListener("input", () => {
            this.historySearchQuery = this.sessionSearchEl.value;
            this.renderHeaderSelect();
        });

        // Hover preview for SiYuan block references (`data-block-ref-id` or Protyle `data-type="block-ref"`)
        this.rootElement.addEventListener("mouseover", (e) => {
            const refEl = (e.target as HTMLElement).closest(
                '[data-block-ref-id], [data-type="block-ref"]',
            ) as HTMLElement | null;
            if (!refEl) return;
            const blockId = refEl.dataset.blockRefId || refEl.getAttribute("data-id");
            if (blockId && this.callbacks.onPreviewSiyuanBlock) {
                this.callbacks.onPreviewSiyuanBlock(blockId, refEl);
            }
        });

        // Click actions
        this.rootElement.addEventListener("click", (e) => {
            const delBtn = (e.target as HTMLElement).closest("[data-delete-id]") as HTMLElement | null;
            if (delBtn) {
                e.preventDefault();
                e.stopPropagation();
                const deleteId = delBtn.dataset.deleteId;
                if (deleteId) {
                    this.runner.abortTurn(deleteId);
                    const wasActive = this.activeChatId === deleteId;
                    this.stores.chatStore.deleteChat(deleteId);
                    if (wasActive) {
                        this.questionDraft = null;
                        this.pausedQuestionToolCallId = null;
                        const remaining = this.stores.chatStore.listChats();
                        if (remaining.length > 0) {
                            this.activeChatId = remaining[0]!.id;
                            this.chatViewDirty = true;
                            if (this.viewMode === "chats") {
                                this.renderHeaderSelect();
                            } else {
                                this.renderAllChat();
                            }
                        } else {
                            const created = this.stores.chatStore.createChat({ title: "New Chat", kind: "auto" });
                            this.activeChatId = created.id;
                            this.chatViewDirty = true;
                            if (this.viewMode === "chats") {
                                this.renderHeaderSelect();
                            } else {
                                this.renderAllChat();
                            }
                        }
                    }
                    showMessage("Chat deleted", 1800, "info");
                }
                return;
            }

            const chatItem = (e.target as HTMLElement).closest("[data-chat-id]") as HTMLElement | null;
            if (chatItem) {
                const chatId = chatItem.dataset.chatId;
                if (chatId) {
                    this.selectChat(chatId);
                }
                return;
            }
            const target = (e.target as HTMLElement).closest("[data-action]") as HTMLElement | null;
            if (!target) return;
            const action = target.dataset.action;

            if (action === "toggle-chats-view") {
                if (this.viewMode === "chat") {
                    this.historySearchQuery = "";
                    if (this.sessionSearchEl) this.sessionSearchEl.value = "";
                    this.viewMode = "chats";
                } else {
                    this.viewMode = "chat";
                }
                this.syncViewMode();
                return;
            } else if (action === "insert-chat-ref") {
                const chat = this.peekActiveChat();
                if (!chat) {
                    showMessage("Open or start a chat first.", 2000, "info");
                    return;
                }
                this.insertRegionReference({ chatId: chat.id }, chat.title || "LearnHarness Chat", target, ICON.link);
            } else if (action === "new-chat") {
                const created = this.stores.chatStore.createChat({ title: "New Chat", kind: "auto" });
                this.selectChat(created.id);
            } else if (action === "toggle-graph") {
                this.viewMode = this.viewMode === "graph" ? "chat" : "graph";
                this.syncViewMode();
            } else if (action === "toggle-mistakes") {
                this.viewMode = this.viewMode === "mistakes" ? "chat" : "mistakes";
                this.syncViewMode();
            } else if (action === "undo-mistake") {
                const mistakeId = target.dataset.mistakeId || "";
                const prevCount = Number(target.dataset.prevCount ?? 0);
                if (mistakeId && this.stores.mistakeStore.undoLog(mistakeId, prevCount)) {
                    target.outerHTML = `<span class="lh-mistake-pill__undone">Undone</span>`;
                    showMessage("Mistake log undone.", 1800, "info");
                }
            } else if (action === "delete-chat") {
                if (!this.activeChatId) return;
                this.runner.abortTurn(this.activeChatId);
                this.questionDraft = null;
                this.pausedQuestionToolCallId = null;
                this.stores.chatStore.deleteChat(this.activeChatId);
                const remaining = this.stores.chatStore.listChats();
                if (remaining.length > 0) {
                    this.activeChatId = remaining[0]!.id;
                } else {
                    const created = this.stores.chatStore.createChat({ title: "New Chat", kind: "auto" });
                    this.activeChatId = created.id;
                }
                this.renderAllChat();
            } else if (action === "open-settings") {
                this.callbacks.onOpenSettings();
            } else if (action === "toggle-plan-strip") {
                this.planExpanded = !this.planExpanded;
                this.renderPlanStrip();
            } else if (action === "open-siyuan-doc") {
                const docId = target.dataset.docId;
                if (docId) this.callbacks.onOpenSiyuanDoc(docId);
            } else if (action === "copy-user-msg") {
                const msgId = target.dataset.msgId;
                const chat = this.peekActiveChat();
                if (!msgId || !chat) return;
                const msg = chat.messages.find((m) => m.id === msgId);
                if (!msg) return;
                const rawText =
                    msg.role === "custom" && msg.customType === "practice-thinking"
                        ? String((msg.details as { text?: string } | undefined)?.text ?? msg.content ?? "")
                        : msg.role === "user"
                          ? msg.content
                          : "";
                if (!rawText) return;
                void this.copyTextToClipboard(rawText).then((ok) => {
                    if (ok) {
                        target.innerHTML = ICON.check;
                        target.classList.add("lh-msg-action-btn--done");
                        setTimeout(() => {
                            target.innerHTML = ICON.copy;
                            target.classList.remove("lh-msg-action-btn--done");
                        }, 1400);
                    }
                });
            } else if (action === "undo-user-msg") {
                const msgId = target.dataset.msgId;
                if (msgId) this.undoUserMessage(msgId);
            } else if (action === "insert-assistant-ref") {
                const msgId = target.dataset.msgId;
                const chat = this.peekActiveChat();
                if (!msgId || !chat) return;
                const msg = chat.messages.find((m) => m.id === msgId);
                if (!msg || msg.role !== "assistant") return;
                const rawText = msg.content
                    .filter((b): b is { type: "text"; text: string } => b.type === "text" && b.text.trim().length > 0)
                    .map((b) => b.text)
                    .join("\n\n");
                const isConclude = msg.content.some((b) => b.type === "toolCall" && b.name === "conclude");
                const fallback = chat.title || "LearnHarness";
                const label = isConclude
                    ? `Solution: ${chat.title || "Problem"}`
                    : extractReadableRefLabel(rawText, fallback);
                this.insertRegionReference({ chatId: chat.id, messageId: msgId }, label, target, ICON.link);
            } else if (action === "copy-assistant-msg" || action === "insert-assistant-msg") {
                const msgId = target.dataset.msgId;
                const chat = this.peekActiveChat();
                if (!msgId || !chat) return;
                const msg = chat.messages.find((m) => m.id === msgId);
                if (!msg || msg.role !== "assistant") return;
                const rawMd = msg.content
                    .filter((b): b is { type: "text"; text: string } => b.type === "text" && b.text.trim().length > 0)
                    .map((b) => b.text.trim())
                    .join("\n\n");
                if (!rawMd) return;

                if (action === "copy-assistant-msg") {
                    void this.copyTextToClipboard(rawMd).then((ok) => {
                        if (ok) {
                            target.innerHTML = ICON.check;
                            target.classList.add("lh-msg-action-btn--done");
                            setTimeout(() => {
                                target.innerHTML = ICON.copy;
                                target.classList.remove("lh-msg-action-btn--done");
                            }, 1400);
                        }
                    });
                } else {
                    const res = insertMarkdownAtCursor(rawMd);
                    if (res.ok) {
                        target.innerHTML = ICON.check;
                        target.classList.add("lh-msg-action-btn--done");
                        setTimeout(() => {
                            target.innerHTML = ICON.insert;
                            target.classList.remove("lh-msg-action-btn--done");
                        }, 1400);
                        showMessage("Inserted full message at cursor", 1800, "info");
                    } else {
                        showMessage(res.reason || "Could not insert into active note.", 3000, "info");
                    }
                }
            } else if (action === "toggle-option") {
                const val = target.dataset.optValue;
                const chat = this.getActiveChat();
                if (!val || !chat || !this.questionDraft) return;
                const pending = danglingQuestionOf(chat.messages);
                if (!pending) return;
                const qd = buildQuestionDataFromToolCall(pending.toolCallId, pending.tool, pending.input);
                if (qd.mode === "multi-select") {
                    if (this.questionDraft.selectedValues.has(val)) this.questionDraft.selectedValues.delete(val);
                    else this.questionDraft.selectedValues.add(val);
                } else {
                    this.questionDraft.selectedValues = new Set([val]);
                    this.questionDraft.otherSelected = false;
                }
                this.syncQuestionCardSelectionInPlace();
            } else if (action === "toggle-other") {
                if (!this.questionDraft) return;
                this.questionDraft.otherSelected = !this.questionDraft.otherSelected;
                this.syncQuestionCardSelectionInPlace();
            } else if (action === "set-confidence") {
                const idx = Number(target.dataset.confIdx ?? DEFAULT_CONFIDENCE_INDEX);
                if (this.questionDraft && !Number.isNaN(idx)) {
                    this.questionDraft.confidenceIndex = idx;
                    this.syncQuestionCardConfidenceInPlace();
                }
            } else if (action === "toggle-thinking-mic") {
                if (!this.questionDraft || target.classList.contains("lh-mic-btn--busy")) return;
                const draft = this.questionDraft;
                const voiceBar = this.questionSlotEl.querySelector(".lh-voice-bar--question") as HTMLElement | null;
                const voiceCanvas = voiceBar?.querySelector(".lh-voice-waveform") as HTMLCanvasElement | null;
                const voiceStatus = voiceBar?.querySelector(".lh-voice-status") as HTMLElement | null;

                if (localStt.isRecording()) {
                    target.classList.remove("lh-mic-btn--recording");
                    target.classList.add("lh-mic-btn--busy");
                    target.textContent = "Finishing...";
                    if (voiceStatus) voiceStatus.textContent = "Finishing...";
                    void (async () => {
                        try {
                            await localStt.stopLiveSession();
                        } catch (err: any) {
                            showMessage(`Voice error: ${err?.message ?? String(err)}`, 4000, "error");
                        } finally {
                            target.classList.remove("lh-mic-btn--busy");
                            target.innerHTML = `${ICON.mic}<span>Speak</span>`;
                            voiceBar?.classList.add("fn__none");
                        }
                    })();
                } else {
                    voiceBar?.classList.remove("fn__none");
                    if (voiceStatus) voiceStatus.textContent = "Loading Oído...";
                    const modelId = this.stores.settingsStore.get().sttModel || "oido_v2a";
                    const baseThinking = draft.thinking.trimEnd();
                    const applyLive = (text: string) => {
                        const clean = text.trim();
                        if (!clean) return;
                        draft.thinking = baseThinking ? `${baseThinking} ${clean}` : clean;
                        const ta = this.questionSlotEl.querySelector(".lh-q-thinking") as HTMLTextAreaElement | null;
                        if (ta) {
                            ta.value = draft.thinking;
                            ta.scrollTop = ta.scrollHeight;
                        }
                    };
                    void localStt
                        .startLiveSession({
                            modelId,
                            canvas: voiceCanvas,
                            onPartial: applyLive,
                            onFinal: applyLive,
                            onStatus: (st) => {
                                if (st.message && voiceStatus) voiceStatus.textContent = st.message;
                            },
                            onError: (err) => {
                                showMessage(`Voice error: ${err.message}`, 4000, "error");
                            },
                        })
                        .then(() => {
                            target.classList.add("lh-mic-btn--recording");
                            target.textContent = "⏹ Stop";
                        })
                        .catch((err: any) => {
                            voiceBar?.classList.add("fn__none");
                            showMessage(`Microphone error: ${err?.message ?? String(err)}`, 4000, "error");
                        });
                }
            } else if (action === "resume-question") {
                this.pausedQuestionToolCallId = null;
                this.renderQuestionCard();
                this.syncComposerState();
            } else if (action === "toggle-question-scribble") {
                if (!this.questionDraft) return;
                const draft = this.questionDraft;
                if (draft.scribbleOpen && this.questionFreehandIframe) {
                    const iframe = this.questionFreehandIframe;
                    void captureIframeDrawingSnapshot(iframe, `scribble-thinking-${Date.now().toString(36)}.png`).then(
                        (snap) => {
                            if (this.questionDraft === draft) {
                                draft.scribbleSnapshot = snap ?? undefined;
                                draft.scribbleOpen = false;
                                this.renderQuestionCard();
                            }
                        },
                    );
                } else {
                    draft.scribbleOpen = !draft.scribbleOpen;
                    this.renderQuestionCard();
                }
            } else if (action === "toggle-question-scribble-expand") {
                if (!this.questionDraft) return;
                this.questionDraft.scribbleExpanded = !this.questionDraft.scribbleExpanded;
                const frame = this.questionSlotEl.querySelector(".lh-freehand-frame");
                frame?.classList.toggle("lh-freehand-frame--expanded", this.questionDraft.scribbleExpanded);
                target.innerHTML = this.questionDraft.scribbleExpanded ? ICON.collapse : ICON.expand;
                target.title = this.questionDraft.scribbleExpanded ? "Compact canvas" : "Expand canvas";
            } else if (action === "submit-question-answer") {
                void this.submitActiveQuestionDraft(false);
            } else if (action === "submit-dont-know") {
                void this.submitActiveQuestionDraft(true);
            } else if (action === "skip-question") {
                if (!this.activeChatId) return;
                this.questionDraft = null;
                this.runner.dismissQuestion(this.activeChatId);
            } else if (action === "dismiss-problem") {
                if (this.activeChatId) this.runner.dismissActiveProblem(this.activeChatId);
            } else if (action === "next-problem") {
                if (this.activeChatId) void this.runner.requestNextProblem(this.activeChatId);
            } else if (action === "side-agent-close") {
                this.sideAgentOpen = false;
                this.sideAgentPopoverEl?.classList.add("fn__none");
                this.syncSideAgentButton();
            } else if (action === "side-agent-clear") {
                if (this.activeChatId) {
                    this.runner.clearSideAgent(this.activeChatId);
                    this.renderSideAgentPopover();
                }
            } else if (action === "side-agent-chip") {
                const prompt = target.dataset.prompt;
                if (prompt && this.activeChatId) {
                    void this.runner.askSideAgent(this.activeChatId, prompt);
                }
            } else if (action === "scroll-to-bottom") {
                if (this.streamEl) {
                    this.streamEl.scrollTop = this.streamEl.scrollHeight;
                    this.syncScrollDownButton();
                }
            } else if (action === "starter-prompt") {
                const prompt = target.dataset.prompt;
                if (prompt) {
                    void this.handleUserSubmit({ displayMarkdown: prompt, referencedBlockIds: [] });
                }
            }
        });

        // Side Agent form submit / stop
        const sideAgentForm = this.sideAgentPopoverEl?.querySelector(".lh-side-agent__form") as HTMLFormElement | null;
        sideAgentForm?.addEventListener("submit", (ev) => {
            ev.preventDefault();
            if (!this.activeChatId) return;
            const st = this.runner.getSideAgentState(this.activeChatId);
            if (st.busy) {
                this.runner.abortSideAgent(this.activeChatId);
                return;
            }
            const q = this.sideAgentInputEl?.value.trim() ?? "";
            if (!q) return;
            if (this.sideAgentInputEl) this.sideAgentInputEl.value = "";
            void this.runner.askSideAgent(this.activeChatId, q);
        });

        this.bindSelectionBarEvents();
        this.bindLatexCopyHandler();
        this.bindChatContextMenu();
        this.bindSideNoteEvents();
    }

    private syncScrollDownButton(): void {
        if (!this.streamEl || !this.scrollBottomBtnEl) return;
        const distanceFromBottom =
            this.streamEl.scrollHeight - this.streamEl.scrollTop - this.streamEl.clientHeight;
        if (distanceFromBottom > 32) {
            this.scrollBottomBtnEl.classList.remove("fn__none");
        } else {
            this.scrollBottomBtnEl.classList.add("fn__none");
        }
    }

    private hideSelectionBar(): void {
        this.currentSelectionQuote = "";
        this.currentSelectionMarkdown = "";
        this.currentSelectionAnchor = null;
        this.streamEl?.classList.remove("lh-has-selection");
        this.selectionBarEl?.classList.add("fn__none");
    }

    private extractLatexAwareText(range: Range, preserveNewlines: boolean): { text: string; hasMath: boolean } {
        const ancestorEl =
            range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
                ? (range.commonAncestorContainer as HTMLElement)
                : range.commonAncestorContainer.parentElement;

        // Case 1: Entire selection is inside a single rendered KaTeX equation
        const enclosingKatex = ancestorEl?.closest(".katex");
        if (enclosingKatex) {
            const ann = enclosingKatex.querySelector('annotation[encoding="application/x-tex"]');
            if (ann?.textContent) {
                const isDisplay = Boolean(enclosingKatex.closest(".lh-math-block, .katex-display"));
                const tex = ann.textContent.trim();
                return { text: isDisplay ? `$$${tex}$$` : `$${tex}$`, hasMath: true };
            }
        }

        const wrapper = document.createElement("div");
        wrapper.appendChild(range.cloneContents());
        wrapper.querySelectorAll(".lh-block-actions").forEach((el) => el.remove());

        let hasMath = false;
        wrapper.querySelectorAll(".katex").forEach((katexEl) => {
            const ann = katexEl.querySelector('annotation[encoding="application/x-tex"]');
            if (ann?.textContent) {
                hasMath = true;
                const isDisplay = Boolean(katexEl.closest(".lh-math-block, .katex-display"));
                const tex = ann.textContent.trim();
                katexEl.replaceWith(document.createTextNode(isDisplay ? `$$${tex}$$` : `$${tex}$`));
            } else {
                katexEl.querySelectorAll(".katex-mathml").forEach((m) => m.remove());
            }
        });
        wrapper.querySelectorAll(".katex-mathml").forEach((m) => m.remove());

        if (!preserveNewlines) {
            return { text: (wrapper.textContent ?? "").replace(/\s+/g, " ").trim(), hasMath };
        }

        // Preserve paragraph/block line breaks when copying to clipboard
        const chunks: string[] = [];
        const blockTags = new Set(["P", "DIV", "LI", "H1", "H2", "H3", "H4", "H5", "H6", "PRE", "BLOCKQUOTE", "TR"]);
        const walk = (node: Node) => {
            if (node.nodeType === Node.TEXT_NODE) {
                chunks.push(node.textContent ?? "");
                return;
            }
            if (node.nodeType !== Node.ELEMENT_NODE) return;
            const el = node as HTMLElement;
            if (el.tagName === "BR") {
                chunks.push("\n");
                return;
            }
            const isBlock = blockTags.has(el.tagName);
            if (isBlock && chunks.length > 0 && !chunks[chunks.length - 1]!.endsWith("\n")) {
                chunks.push("\n");
            }
            for (const child of Array.from(el.childNodes)) {
                walk(child);
            }
            if (isBlock && chunks.length > 0 && !chunks[chunks.length - 1]!.endsWith("\n")) {
                chunks.push("\n");
            }
        };
        walk(wrapper);
        const text = chunks
            .join("")
            .replace(/\n{3,}/g, "\n\n")
            .trim();
        return { text, hasMath };
    }

    private extractCleanSelectionText(range: Range): string {
        return this.extractLatexAwareText(range, false).text;
    }

    private bindLatexCopyHandler(): void {
        const handleCopy = (container: HTMLElement) => (ev: ClipboardEvent) => {
            const sel = window.getSelection();
            if (!sel || sel.isCollapsed || sel.rangeCount === 0 || !ev.clipboardData) return;
            const range = sel.getRangeAt(0);
            const ancestorEl =
                range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
                    ? (range.commonAncestorContainer as HTMLElement)
                    : range.commonAncestorContainer.parentElement;
            if (!ancestorEl || !container.contains(ancestorEl)) return;

            const { text, hasMath } = this.extractLatexAwareText(range, true);
            if (!hasMath || !text) return;

            ev.preventDefault();
            ev.clipboardData.setData("text/plain", text);
        };
        this.streamEl.addEventListener("copy", handleCopy(this.streamEl));
        this.sideAgentMsgsEl?.addEventListener("copy", handleCopy(this.sideAgentMsgsEl));
    }

    private bindChatContextMenu(): void {
        const handleContextMenu = (container: HTMLElement) => (ev: MouseEvent) => {
            const sel = window.getSelection();
            if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;

            const range = sel.getRangeAt(0);
            const ancestorEl =
                range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
                    ? (range.commonAncestorContainer as HTMLElement)
                    : range.commonAncestorContainer.parentElement;
            if (!ancestorEl || !container.contains(ancestorEl)) return;

            // Don't hijack native input/textarea/Protyle editor context menus
            if (ancestorEl.closest("input, textarea, .protyle-wysiwyg")) return;

            const copyText = this.extractRangeMarkdown(range) || sel.toString();
            if (!copyText) return;

            ev.preventDefault();
            ev.stopPropagation();

            const menu = new Menu("lh-chat-selection-menu");
            menu.addItem({
                icon: "iconCopy",
                label: "Copy",
                click: () => {
                    void this.copyTextToClipboard(copyText).then((ok) => {
                        if (ok) showMessage("Copied", 1500, "info");
                    });
                },
            });
            menu.addItem({
                icon: "iconAdd",
                label: "Insert into note",
                click: () => {
                    const res = insertMarkdownAtCursor(copyText);
                    if (res.ok) {
                        showMessage("Inserted at cursor", 1800, "info");
                    } else {
                        showMessage(res.reason || "Could not insert into active note.", 3000, "info");
                    }
                },
            });
            menu.open({ x: ev.clientX, y: ev.clientY });
        };

        this.streamEl.addEventListener("contextmenu", handleContextMenu(this.streamEl));
        this.sideAgentMsgsEl?.addEventListener("contextmenu", handleContextMenu(this.sideAgentMsgsEl));
    }

    private updateSelectionBar(): void {
        if (this.viewMode !== "chat" || !this.streamEl || !this.selectionBarEl) {
            this.hideSelectionBar();
            return;
        }
        const sel = window.getSelection();
        if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
            this.hideSelectionBar();
            return;
        }

        const range = sel.getRangeAt(0);
        const anchorEl =
            range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
                ? (range.commonAncestorContainer as HTMLElement)
                : range.commonAncestorContainer.parentElement;

        if (!anchorEl || !this.streamEl.contains(anchorEl)) {
            this.hideSelectionBar();
            return;
        }

        // Suppress per-block hover toolbars while any text is selected in the chat stream
        this.streamEl.classList.add("lh-has-selection");

        // Only show on teacher/assistant prose or question statements
        const insideTeachable = anchorEl.closest(
            ".lh-assistant-prose, .lh-question-card__q, .lh-qa-history__q, .lh-qa-history__exp",
        );
        if (!insideTeachable) {
            this.hideSelectionBar();
            return;
        }

        const quote = this.extractCleanSelectionText(range);
        if (quote.length < 2) {
            this.hideSelectionBar();
            return;
        }

        const rect = range.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) {
            this.hideSelectionBar();
            return;
        }

        this.currentSelectionQuote = quote.length > 420 ? `${quote.slice(0, 417)}...` : quote;
        this.currentSelectionMarkdown = this.extractRangeMarkdown(range) || quote;

        // Capture block anchor if selection is inside a decorated assistant step block
        const stepBlock = anchorEl.closest(".lh-step-block") as HTMLElement | null;
        const msgWrap = anchorEl.closest(".lh-msg--assistant[data-msg-id]") as HTMLElement | null;
        const anyMsgWrap = msgWrap ?? (anchorEl.closest(".lh-msg[data-msg-id]") as HTMLElement | null);
        this.currentSelectionMessageId = anyMsgWrap?.dataset?.msgId ?? null;
        if (stepBlock && msgWrap && msgWrap.dataset.msgId) {
            const blockIndex = Number(stepBlock.dataset.blockIdx ?? "0");
            const prevBlock = this.findPreviousStepBlock(msgWrap, blockIndex);
            this.currentSelectionAnchor = {
                messageId: msgWrap.dataset.msgId,
                blockIndex: Number.isNaN(blockIndex) ? 0 : blockIndex,
                previousBlockText: prevBlock ? this.extractBlockLatexText(prevBlock) : undefined,
            };
        } else {
            this.currentSelectionAnchor = null;
        }

        this.selectionBarEl.classList.remove("fn__none");

        // Measure and position cleanly above (or below if near top) clamped to viewport
        const barRect = this.selectionBarEl.getBoundingClientRect();
        const pad = 8;
        let left = rect.left + rect.width / 2 - barRect.width / 2;
        left = Math.max(pad, Math.min(left, window.innerWidth - barRect.width - pad));

        let top = rect.top - barRect.height - 8;
        if (top < pad) {
            top = rect.bottom + 8;
        }
        top = Math.max(pad, Math.min(top, window.innerHeight - barRect.height - pad));

        this.selectionBarEl.style.left = `${Math.round(left)}px`;
        this.selectionBarEl.style.top = `${Math.round(top)}px`;
    }

    private bindSelectionBarEvents(): void {
        const scheduleUpdate = () => {
            window.setTimeout(() => this.updateSelectionBar(), 10);
        };

        this.streamEl.addEventListener("mouseup", scheduleUpdate);
        this.streamEl.addEventListener("keyup", scheduleUpdate);
        this.streamEl.addEventListener(
            "scroll",
            () => {
                this.hideSelectionBar();
                this.syncScrollDownButton();
            },
            { passive: true },
        );

        this.boundSelectionChangeListener = () => {
            const sel = window.getSelection();
            if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
                this.hideSelectionBar();
                return;
            }
            const anchorNode = sel.anchorNode;
            if (anchorNode && this.streamEl?.contains(anchorNode)) {
                this.streamEl.classList.add("lh-has-selection");
            }
        };
        document.addEventListener("selectionchange", this.boundSelectionChangeListener);

        this.boundDocMouseDownListener = (ev: MouseEvent) => {
            if (this.selectionBarEl && !this.selectionBarEl.contains(ev.target as Node)) {
                this.hideSelectionBar();
            }
        };
        document.addEventListener("mousedown", this.boundDocMouseDownListener);

        // Keep selection intact when clicking a toolbar button
        this.selectionBarEl.addEventListener("mousedown", (ev) => {
            ev.preventDefault();
        });

        this.selectionBarEl.addEventListener("click", (ev) => {
            const btn = (ev.target as HTMLElement).closest("[data-sel-action]") as HTMLElement | null;
            if (!btn) return;
            const rawAction = btn.dataset.selAction;
            const quote = this.currentSelectionQuote;
            const selectedMd = this.currentSelectionMarkdown || quote;
            const anchor = this.currentSelectionAnchor;
            const selMsgId = this.currentSelectionMessageId;
            this.hideSelectionBar();
            window.getSelection()?.removeAllRanges();

            if (!quote || !rawAction) return;

            if (rawAction === "insert-cursor") {
                const res = insertMarkdownAtCursor(selectedMd);
                if (res.ok) {
                    showMessage("Inserted at cursor", 1800, "info");
                } else {
                    showMessage(res.reason || "Could not insert into active note.", 3000, "info");
                }
                return;
            }

            if (rawAction === "insert-ref") {
                if (!this.activeChatId) return;
                const refAnchor: LearnHarnessAnchor = anchor
                    ? { chatId: this.activeChatId, messageId: anchor.messageId, blockIndex: anchor.blockIndex }
                    : { chatId: this.activeChatId, messageId: selMsgId ?? undefined };
                this.insertRegionReference(refAnchor, quote);
                return;
            }

            if (!this.activeChatId) return;
            const action = rawAction as SideNoteIntent;

            // Prefer non-polluting inline side-note when selection is anchored to an assistant block
            if (anchor) {
                if (action === "custom") {
                    const threadId = this.runner.openCustomSideNote({
                        chatId: this.activeChatId,
                        messageId: anchor.messageId,
                        blockIndex: anchor.blockIndex,
                        quote,
                    });
                    if (threadId) this.focusSideNoteInput(threadId);
                    return;
                }
                void this.runner.askSideNote({
                    chatId: this.activeChatId,
                    messageId: anchor.messageId,
                    blockIndex: anchor.blockIndex,
                    intent: action,
                    quote,
                    previousBlockText: anchor.previousBlockText,
                });
                return;
            }

            if (this.runner.getState(this.activeChatId).busy) {
                showMessage("Wait for the current response to finish or click Stop first.", 2500, "info");
                return;
            }

            const prompts: Record<string, string> = {
                explain: `> "${quote}"\n\nI don't follow this statement. Can you break it down more simply?`,
                bridge: `> "${quote}"\n\nI don't see how this follows from the previous step. Can you show the logical bridge?`,
                relevance: `> "${quote}"\n\nI don't see the relevance of this statement—why does it matter here and how does it connect to our goal?`,
                example: `> "${quote}"\n\nCan you give me a concrete example or intuition for this?`,
            };
            const prompt = prompts[action];
            if (!prompt) return;

            void this.runner.sendUserMessage(this.activeChatId, prompt);
        });
    }

    // ─── Per-Block Hover Actions & Inline Side-Note Drawers ─────────────────────

    private extractBlockLatexText(blockEl: HTMLElement): string {
        const clone = blockEl.cloneNode(true) as HTMLElement;
        clone.querySelectorAll(".lh-block-actions, .lh-sidenote-slot").forEach((el) => el.remove());
        clone.querySelectorAll(".katex").forEach((katexEl) => {
            const ann = katexEl.querySelector('annotation[encoding="application/x-tex"]');
            if (ann?.textContent) {
                const isDisplay = Boolean(katexEl.closest(".lh-math-block, .katex-display"));
                const tex = ann.textContent.trim();
                katexEl.replaceWith(document.createTextNode(isDisplay ? `$$${tex}$$` : `$${tex}$`));
            } else {
                katexEl.querySelectorAll(".katex-mathml").forEach((m) => m.remove());
            }
        });
        clone.querySelectorAll(".katex-mathml").forEach((m) => m.remove());
        return (clone.textContent ?? "").replace(/\s+/g, " ").trim();
    }

    private findPreviousStepBlock(msgWrap: HTMLElement, blockIndex: number): HTMLElement | null {
        if (blockIndex <= 0) return null;
        return msgWrap.querySelector(`.lh-step-block[data-block-idx="${blockIndex - 1}"]`) as HTMLElement | null;
    }

    private syncQuestionCardSelectionInPlace(): void {
        if (!this.questionDraft) return;
        const draft = this.questionDraft;
        this.questionSlotEl.querySelectorAll<HTMLElement>(".lh-opt[data-opt-value]").forEach((optEl) => {
            const v = optEl.dataset.optValue ?? "";
            optEl.classList.toggle("lh-opt--selected", draft.selectedValues.has(v));
        });
        const otherEl = this.questionSlotEl.querySelector<HTMLElement>(".lh-opt--other");
        if (otherEl) {
            otherEl.classList.toggle("lh-opt--selected", draft.otherSelected);
        }
    }

    private syncQuestionCardConfidenceInPlace(): void {
        if (!this.questionDraft) return;
        const idx = this.questionDraft.confidenceIndex;
        const confValue = CONFIDENCE_STOPS[idx] ?? 50;
        this.questionSlotEl.querySelectorAll<HTMLElement>(".lh-conf-chip[data-conf-idx]").forEach((chip) => {
            chip.classList.toggle("lh-conf-chip--active", Number(chip.dataset.confIdx) === idx);
        });
        const submitBtn = this.questionSlotEl.querySelector<HTMLButtonElement>(
            '[data-action="submit-question-answer"]',
        );
        if (submitBtn && submitBtn.textContent?.includes("·")) {
            submitBtn.textContent = `Submit · ${confValue}%`;
        }
    }

    private groupSideNotesByAnchor(chat: Readonly<ChatRecord>): Map<string, SideNoteThread[]> {
        const notesByKey = new Map<string, SideNoteThread[]>();
        for (const sn of chat.sideNotes ?? []) {
            const key = `${sn.messageId}:${sn.blockIndex}`;
            const list = notesByKey.get(key) ?? [];
            list.push(sn);
            notesByKey.set(key, list);
        }
        return notesByKey;
    }

    private decorateSingleAssistantMessage(
        msgEl: HTMLElement,
        notesByKey: Map<string, SideNoteThread[]>,
    ): void {
        const messageId = msgEl.dataset.msgId;
        if (!messageId) return;

        const proseBlocks = msgEl.querySelectorAll<HTMLElement>(".lh-assistant-prose");
        let blockIndex = 0;

        proseBlocks.forEach((proseEl) => {
            // Wrap bare <table> elements in a relative wrapper so the floating hover toolbar renders cleanly
            proseEl.querySelectorAll<HTMLTableElement>("table").forEach((tableEl) => {
                if (tableEl.parentElement?.classList.contains("lh-table-wrap")) return;
                const wrap = document.createElement("div");
                wrap.className = "lh-table-wrap";
                tableEl.parentNode?.insertBefore(wrap, tableEl);
                wrap.appendChild(tableEl);
            });

            const selector =
                "p, li, .lh-math-block, .lh-callout, blockquote, .lh-table-wrap, pre, h1, h2, h3, h4, h5, h6";
            const candidates = Array.from(proseEl.querySelectorAll<HTMLElement>(selector)).filter((el) => {
                // Skip anything inside a visual card (interactive visual toolbars/errors)
                if (el.closest(".lh-visual-mount")) return false;
                // Avoid double-decorating elements nested inside another matched step block (e.g. <p> inside <li>, .lh-callout, or <td>)
                const parentMatch = el.parentElement?.closest(selector);
                if (parentMatch && proseEl.contains(parentMatch)) return false;
                // Skip tiny empty paragraphs
                if (
                    !el.classList.contains("lh-math-block") &&
                    !el.classList.contains("lh-table-wrap") &&
                    !el.classList.contains("lh-callout") &&
                    !(el.textContent ?? "").trim()
                ) {
                    return false;
                }
                return true;
            });

            for (const blockEl of candidates) {
                const idx = blockIndex++;
                blockEl.classList.add("lh-step-block");
                blockEl.dataset.blockIdx = String(idx);

                const actions = document.createElement("span");
                actions.className = "lh-block-actions";
                actions.setAttribute("contenteditable", "false");
                actions.innerHTML = `
                    <button type="button" class="lh-block-actions__btn" data-block-action="explain" title="Don't follow — break this down">${ICON.help}</button>
                    <button type="button" class="lh-block-actions__btn" data-block-action="bridge" title="How does this follow from the previous step?">${ICON.bridge}</button>
                    <button type="button" class="lh-block-actions__btn" data-block-action="relevance" title="Why does this matter here?">${ICON.target}</button>
                    <button type="button" class="lh-block-actions__btn" data-block-action="example" title="Give an example or intuition">${ICON.spark}</button>
                    <button type="button" class="lh-block-actions__btn" data-block-action="custom" title="Ask a custom question about this block">${ICON.ask}</button>
                    <button type="button" class="lh-block-actions__btn" data-block-action="insert-cursor" title="Insert into active note at cursor">${ICON.insert}</button>
                    <button type="button" class="lh-block-actions__btn" data-block-action="insert-ref" title="Insert link to this step at cursor">${ICON.link}</button>
                `;
                blockEl.appendChild(actions);

                const anchored = notesByKey.get(`${messageId}:${idx}`);
                if (anchored && anchored.length > 0) {
                    const slot = document.createElement("div");
                    slot.className = "lh-sidenote-slot";
                    slot.innerHTML = anchored.map((sn) => this.renderSideNoteHtml(sn)).join("\n");
                    if (blockEl.tagName === "LI") {
                        blockEl.appendChild(slot);
                    } else {
                        blockEl.insertAdjacentElement("afterend", slot);
                    }
                }
            }
        });
    }

    private renderSideNoteHtml(sn: SideNoteThread): string {
        const stream = this.runner.getSideNoteStream(sn.id);
        const intentLabels: Record<SideNoteIntent, string> = {
            explain: `${ICON.help}<span>Don't follow</span>`,
            bridge: `${ICON.bridge}<span>Why it follows</span>`,
            relevance: `${ICON.target}<span>Relevance</span>`,
            example: `${ICON.spark}<span>Example</span>`,
            custom: `${ICON.ask}<span>Side-note</span>`,
        };
        const badgeHtml = intentLabels[sn.intent] ?? `${ICON.ask}<span>Side-note</span>`;
        const quoteHtml = renderInlineMarkdown(sn.quote);
        const replyCount = sn.entries.filter((e) => e.role === "assistant").length;

        if (sn.collapsed && !stream?.busy) {
            return `
                <div class="lh-sidenote lh-sidenote--collapsed" data-sidenote-id="${escapeHtml(sn.id)}">
                    <button type="button" class="lh-sidenote__pill" data-sidenote-toggle="${escapeHtml(sn.id)}" title="Expand side-note">
                        <span class="lh-sidenote__badge">${badgeHtml}</span>
                        <span class="lh-sidenote__pill-quote">"${quoteHtml}"</span>
                        <span class="lh-sidenote__pill-count">${replyCount} ${replyCount === 1 ? "reply" : "replies"} ▸</span>
                    </button>
                    <button type="button" class="lh-sidenote__icon-btn" data-sidenote-delete="${escapeHtml(sn.id)}" title="Dismiss side-note">×</button>
                </div>
            `;
        }

        const entriesHtml = sn.entries
            .map((entry, idx) => {
                // Skip displaying the auto-generated first user prompt verbatim since the intent badge already shows it
                if (idx === 0 && entry.role === "user" && sn.intent !== "custom") {
                    return "";
                }
                if (entry.role === "user") {
                    return `<div class="lh-sidenote__user b3-typography">${renderInlineMarkdown(entry.text)}</div>`;
                }
                return `<div class="lh-sidenote__reply b3-typography">${renderMarkdown(entry.text)}</div>`;
            })
            .filter(Boolean)
            .join("\n");

        const streamHtml = stream
            ? stream.error
                ? `<div class="lh-sidenote__error">${escapeHtml(stream.error)}</div>`
                : stream.text
                  ? `<div class="lh-sidenote__reply lh-sidenote__reply--streaming b3-typography">${renderMarkdown(stream.text)}</div>`
                  : `<div class="lh-sidenote__thinking">Thinking...</div>`
            : "";

        const hasBody = Boolean(entriesHtml || streamHtml);
        const inputPlaceholder =
            sn.entries.length === 0 ? "Ask anything about this step..." : "Ask a quick follow-up on this step...";

        return `
            <div class="lh-sidenote" data-sidenote-id="${escapeHtml(sn.id)}">
                <div class="lh-sidenote__header">
                    <button type="button" class="lh-sidenote__header-toggle" data-sidenote-toggle="${escapeHtml(sn.id)}" title="Collapse side-note">
                        <span class="lh-sidenote__badge">${badgeHtml}</span>
                        <span class="lh-sidenote__quote">"${quoteHtml}"</span>
                        <span class="lh-sidenote__chev">▾</span>
                    </button>
                    <div class="lh-sidenote__header-actions">
                        ${
                            stream?.busy
                                ? `<button type="button" class="lh-sidenote__mini-btn" data-sidenote-stop="${escapeHtml(sn.id)}" title="Stop generating">Stop</button>`
                                : sn.entries.length > 0
                                  ? `<button type="button" class="lh-sidenote__mini-btn" data-sidenote-promote="${escapeHtml(sn.id)}" title="Move this question to the main chat">→ Chat</button>`
                                  : ""
                        }
                        <button type="button" class="lh-sidenote__icon-btn" data-sidenote-delete="${escapeHtml(sn.id)}" title="Dismiss side-note">×</button>
                    </div>
                </div>
                <div class="lh-sidenote__body${hasBody ? "" : " fn__none"}">
                    ${entriesHtml}
                    <div class="lh-sidenote__stream">${streamHtml}</div>
                </div>
                <form class="lh-sidenote__form" data-sidenote-form="${escapeHtml(sn.id)}">
                    <input type="text" class="lh-sidenote__input" placeholder="${inputPlaceholder}" ${
                        stream?.busy ? "disabled" : ""
                    } />
                    <button type="submit" class="lh-sidenote__send" ${stream?.busy ? "disabled" : ""} title="Send question">↵</button>
                </form>
            </div>
        `;
    }

    private focusSideNoteInput(threadId: string): void {
        window.requestAnimationFrame(() => {
            const card = this.streamEl.querySelector(
                `.lh-sidenote[data-sidenote-id="${threadId}"]`,
            ) as HTMLElement | null;
            const input = card?.querySelector(".lh-sidenote__input") as HTMLInputElement | null;
            if (!input || !card) return;
            // Focus without browser jump-scrolling the transcript
            input.focus({ preventScroll: true });
            // Only nudge scroll gently if the input is actually clipped below the viewport
            const streamRect = this.streamEl.getBoundingClientRect();
            const cardRect = card.getBoundingClientRect();
            if (cardRect.bottom > streamRect.bottom - 12) {
                this.streamEl.scrollTop += cardRect.bottom - streamRect.bottom + 20;
            }
        });
    }

    private updateSideNoteInPlace(threadId: string): void {
        const chat = this.peekActiveChat();
        if (!chat) return;
        const thread = chat.sideNotes?.find((t) => t.id === threadId);
        const existingEl = this.streamEl.querySelector(`.lh-sidenote[data-sidenote-id="${threadId}"]`) as HTMLElement | null;
        if (!thread) {
            if (existingEl) {
                const parentSlot = existingEl.parentElement;
                cleanupVisuals(existingEl);
                existingEl.remove();
                if (parentSlot?.classList.contains("lh-sidenote-slot") && parentSlot.childElementCount === 0) {
                    parentSlot.remove();
                }
            }
            return;
        }
        if (!existingEl) {
            // Insert directly under the anchor block in place — zero full-transcript refresh!
            const msgEl = this.streamEl.querySelector(
                `.lh-msg--assistant[data-msg-id="${thread.messageId}"]`,
            ) as HTMLElement | null;
            const blockEl = msgEl?.querySelector(
                `.lh-step-block[data-block-idx="${thread.blockIndex}"]`,
            ) as HTMLElement | null;
            if (!blockEl) return;

            let slot: HTMLElement | null = null;
            if (blockEl.tagName === "LI") {
                slot = blockEl.querySelector(":scope > .lh-sidenote-slot") as HTMLElement | null;
                if (!slot) {
                    slot = document.createElement("div");
                    slot.className = "lh-sidenote-slot";
                    blockEl.appendChild(slot);
                }
            } else {
                const nextSib = blockEl.nextElementSibling as HTMLElement | null;
                if (nextSib?.classList.contains("lh-sidenote-slot")) {
                    slot = nextSib;
                } else {
                    slot = document.createElement("div");
                    slot.className = "lh-sidenote-slot";
                    blockEl.insertAdjacentElement("afterend", slot);
                }
            }

            const tmp = document.createElement("div");
            tmp.innerHTML = this.renderSideNoteHtml(thread).trim();
            const card = tmp.firstElementChild as HTMLElement | null;
            if (card) {
                slot.appendChild(card);
                hydrateVisuals(card);
            }
            this.syncScrollDownButton();
            return;
        }

        const stream = this.runner.getSideNoteStream(threadId);
        // While streaming tokens, patch ONLY the streaming slot without disturbing scroll, focus, or visuals
        if (stream?.busy) {
            const bodyEl = existingEl.querySelector(".lh-sidenote__body") as HTMLElement | null;
            bodyEl?.classList.remove("fn__none");
            const streamSlot = existingEl.querySelector(".lh-sidenote__stream") as HTMLElement | null;
            if (streamSlot) {
                if (stream.text) {
                    let replyHost = streamSlot.querySelector<HTMLElement>(".lh-sidenote__reply--streaming");
                    if (!replyHost) {
                        streamSlot.innerHTML = `<div class="lh-sidenote__reply lh-sidenote__reply--streaming b3-typography"></div>`;
                        replyHost = streamSlot.querySelector<HTMLElement>(".lh-sidenote__reply--streaming")!;
                    }
                    patchStreamingMarkdown(replyHost, stream.text);
                } else if (!streamSlot.querySelector(".lh-sidenote__thinking")) {
                    cleanupVisuals(streamSlot);
                    streamSlot.innerHTML = `<div class="lh-sidenote__thinking">Thinking...</div>`;
                }
                this.syncScrollDownButton();
                return;
            }
        }

        // Settled or collapsed state changed: replace just this card
        cleanupVisuals(existingEl);
        const tmp = document.createElement("div");
        tmp.innerHTML = this.renderSideNoteHtml(thread).trim();
        const replacement = tmp.firstElementChild;
        if (replacement) {
            existingEl.replaceWith(replacement);
            hydrateVisuals(replacement as HTMLElement);
        }
        this.syncScrollDownButton();
    }

    private bindSideNoteEvents(): void {
        this.streamEl.addEventListener("click", (ev) => {
            const target = ev.target as HTMLElement;

            // 1. Block-level hover action buttons (?, ↳, 🎯, 💡, ⬇ insert)
            const blockBtn = target.closest("[data-block-action]") as HTMLElement | null;
            if (blockBtn) {
                ev.preventDefault();
                ev.stopPropagation();
                const rawAction = blockBtn.dataset.blockAction;
                const blockEl = blockBtn.closest(".lh-step-block") as HTMLElement | null;
                if (!rawAction || !blockEl) return;

                if (rawAction === "insert-cursor") {
                    const md = this.extractBlockMarkdown(blockEl);
                    if (!md) return;
                    const res = insertMarkdownAtCursor(md);
                    if (res.ok) {
                        blockBtn.innerHTML = ICON.check;
                        setTimeout(() => {
                            blockBtn.innerHTML = ICON.insert;
                        }, 1200);
                        showMessage("Inserted at cursor", 1800, "info");
                    } else {
                        showMessage(res.reason || "Could not insert into active note.", 3000, "info");
                    }
                    return;
                }

                if (rawAction === "insert-ref") {
                    if (!this.activeChatId) return;
                    const msgEl = blockBtn.closest(".lh-msg--assistant[data-msg-id]") as HTMLElement | null;
                    if (!msgEl?.dataset.msgId) return;
                    const blockIndex = Number(blockEl.dataset.blockIdx ?? "0");
                    const label =
                        this.extractBlockLatexText(blockEl) ||
                        this.peekActiveChat()?.title ||
                        "LearnHarness";
                    this.insertRegionReference(
                        {
                            chatId: this.activeChatId,
                            messageId: msgEl.dataset.msgId,
                            blockIndex: Number.isNaN(blockIndex) ? 0 : blockIndex,
                        },
                        label,
                        blockBtn,
                        ICON.link,
                    );
                    return;
                }

                if (!this.activeChatId) return;
                const intent = rawAction as SideNoteIntent;
                const msgEl = blockBtn.closest(".lh-msg--assistant[data-msg-id]") as HTMLElement | null;
                if (!msgEl?.dataset.msgId) return;

                const blockIndex = Number(blockEl.dataset.blockIdx ?? "0");
                const rawQuote = this.extractBlockLatexText(blockEl);
                if (!rawQuote) return;
                const quote = rawQuote.length > 420 ? `${rawQuote.slice(0, 417)}...` : rawQuote;

                if (intent === "custom") {
                    const threadId = this.runner.openCustomSideNote({
                        chatId: this.activeChatId,
                        messageId: msgEl.dataset.msgId,
                        blockIndex: Number.isNaN(blockIndex) ? 0 : blockIndex,
                        quote,
                    });
                    if (threadId) this.focusSideNoteInput(threadId);
                    return;
                }

                const prevBlock = this.findPreviousStepBlock(msgEl, blockIndex);
                const previousBlockText = prevBlock ? this.extractBlockLatexText(prevBlock) : undefined;

                void this.runner.askSideNote({
                    chatId: this.activeChatId,
                    messageId: msgEl.dataset.msgId,
                    blockIndex: Number.isNaN(blockIndex) ? 0 : blockIndex,
                    intent,
                    quote,
                    previousBlockText,
                });
                return;
            }

            // 2. Collapse / expand side-note
            const toggleBtn = target.closest("[data-sidenote-toggle]") as HTMLElement | null;
            if (toggleBtn && this.activeChatId) {
                ev.stopPropagation();
                const threadId = toggleBtn.dataset.sidenoteToggle;
                if (threadId) this.runner.toggleSideNoteCollapsed(this.activeChatId, threadId);
                return;
            }

            // 3. Stop streaming side-note
            const stopBtn = target.closest("[data-sidenote-stop]") as HTMLElement | null;
            if (stopBtn) {
                ev.stopPropagation();
                const threadId = stopBtn.dataset.sidenoteStop;
                if (threadId) this.runner.abortSideNote(threadId);
                return;
            }

            // 4. Delete / dismiss side-note
            const delBtn = target.closest("[data-sidenote-delete]") as HTMLElement | null;
            if (delBtn && this.activeChatId) {
                ev.stopPropagation();
                const threadId = delBtn.dataset.sidenoteDelete;
                if (threadId) this.runner.deleteSideNote(this.activeChatId, threadId);
                return;
            }

            // 5. Promote side-note to main chat
            const promoteBtn = target.closest("[data-sidenote-promote]") as HTMLElement | null;
            if (promoteBtn && this.activeChatId) {
                ev.stopPropagation();
                const threadId = promoteBtn.dataset.sidenotePromote;
                const chat = this.getActiveChat();
                const sn = chat?.sideNotes?.find((t) => t.id === threadId);
                if (!sn) return;
                if (this.runner.getState(this.activeChatId).busy) {
                    showMessage("Wait for the current response to finish or click Stop first.", 2500, "info");
                    return;
                }
                const lastUserQ =
                    [...sn.entries].reverse().find((e) => e.role === "user")?.text ??
                    "Can we go deeper into this step in the main lesson?";
                const prompt = `> "${sn.quote}"\n\n${lastUserQ}`;
                void this.runner.sendUserMessage(this.activeChatId, prompt);
                return;
            }
        });

        // 6. Side-note follow-up form submit
        this.streamEl.addEventListener("submit", (ev) => {
            const form = (ev.target as HTMLElement).closest("[data-sidenote-form]") as HTMLFormElement | null;
            if (!form || !this.activeChatId) return;
            ev.preventDefault();
            const threadId = form.dataset.sidenoteForm;
            const input = form.querySelector(".lh-sidenote__input") as HTMLInputElement | null;
            const text = input?.value.trim() ?? "";
            if (!threadId || !text) return;

            const chat = this.getActiveChat();
            const sn = chat?.sideNotes?.find((t) => t.id === threadId);
            if (!sn) return;

            if (input) input.value = "";
            const msgEl = form.closest(".lh-msg--assistant[data-msg-id]") as HTMLElement | null;
            const prevBlock = msgEl ? this.findPreviousStepBlock(msgEl, sn.blockIndex) : null;
            const previousBlockText = prevBlock ? this.extractBlockLatexText(prevBlock) : undefined;
            void this.runner.askSideNote({
                chatId: this.activeChatId,
                messageId: sn.messageId,
                blockIndex: sn.blockIndex,
                intent: sn.intent,
                quote: sn.quote,
                previousBlockText,
                customQuestion: text,
                threadId: sn.id,
            });
        });
    }

    private toggleSideAgent(): void {
        this.sideAgentOpen = !this.sideAgentOpen;
        this.sideAgentPopoverEl?.classList.toggle("fn__none", !this.sideAgentOpen);
        this.syncSideAgentButton();
        if (this.sideAgentOpen) {
            this.renderSideAgentPopover();
            window.requestAnimationFrame(() => this.sideAgentInputEl?.focus());
        }
    }

    private syncSideAgentButton(): void {
        if (!this.activeChatId) {
            this.blockInput?.setSideAgentState(this.sideAgentOpen, false, false);
            return;
        }
        const st = this.runner.getSideAgentState(this.activeChatId);
        this.blockInput?.setSideAgentState(this.sideAgentOpen, st.entries.length > 0, st.busy);
    }

    private renderSideAgentPopover(): void {
        if (!this.sideAgentPopoverEl || !this.sideAgentMsgsEl || !this.activeChatId) return;

        const st = this.runner.getSideAgentState(this.activeChatId);
        const mainState = this.runner.getState(this.activeChatId);
        const hasContent = st.entries.length > 0 || st.busy || Boolean(st.error);

        const clearBtn = this.sideAgentPopoverEl.querySelector('[data-action="side-agent-clear"]');
        clearBtn?.classList.toggle("fn__none", st.entries.length === 0 && !st.error);

        if (this.sideAgentStatusEl) {
            if (mainState.busy) {
                this.sideAgentStatusEl.textContent = mainState.activeToolStatus || "Generating…";
                this.sideAgentStatusEl.classList.add("lh-side-agent__status--live");
            } else {
                this.sideAgentStatusEl.textContent = "";
                this.sideAgentStatusEl.classList.remove("lh-side-agent__status--live");
            }
        }

        if (this.sideAgentSendBtnEl) {
            if (st.busy) {
                this.sideAgentSendBtnEl.innerHTML = `<svg viewBox="0 0 24 24" width="10" height="10" fill="currentColor"><rect x="4" y="4" width="16" height="16" rx="2"/></svg>`;
                this.sideAgentSendBtnEl.title = "Stop";
                this.sideAgentSendBtnEl.classList.add("lh-side-agent__send-btn--stop");
            } else {
                this.sideAgentSendBtnEl.innerHTML = `<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>`;
                this.sideAgentSendBtnEl.title = "Send";
                this.sideAgentSendBtnEl.classList.remove("lh-side-agent__send-btn--stop");
            }
        }

        if (!hasContent) {
            this.sideAgentMsgsEl.classList.add("fn__none");
            if (this.sideAgentMsgsEl.childElementCount > 0) {
                cleanupVisuals(this.sideAgentMsgsEl);
                this.sideAgentMsgsEl.innerHTML = "";
            }
            this.renderedSideAgentChatId = this.activeChatId;
            this.renderedSideAgentCount = 0;
            return;
        }

        this.sideAgentMsgsEl.classList.remove("fn__none");

        // Remember if user was near the bottom so we never hijack scroll when they're inspecting a diagram
        const distFromBottom =
            this.sideAgentMsgsEl.scrollHeight -
            this.sideAgentMsgsEl.scrollTop -
            this.sideAgentMsgsEl.clientHeight;
        const wasNearBottom = distFromBottom < 80;

        let historyEl = this.sideAgentMsgsEl.querySelector<HTMLElement>(".lh-side-agent__history");
        let liveEl = this.sideAgentMsgsEl.querySelector<HTMLElement>(".lh-side-agent__live");

        if (
            !historyEl ||
            !liveEl ||
            this.renderedSideAgentChatId !== this.activeChatId ||
            st.entries.length < this.renderedSideAgentCount
        ) {
            cleanupVisuals(this.sideAgentMsgsEl);
            this.sideAgentMsgsEl.innerHTML = `<div class="lh-side-agent__history"></div><div class="lh-side-agent__live"></div>`;
            historyEl = this.sideAgentMsgsEl.querySelector<HTMLElement>(".lh-side-agent__history")!;
            liveEl = this.sideAgentMsgsEl.querySelector<HTMLElement>(".lh-side-agent__live")!;
            this.renderedSideAgentChatId = this.activeChatId;
            this.renderedSideAgentCount = 0;
        }

        // Append ONLY newly committed side-agent messages so previous 3D visuals stay intact
        if (st.entries.length > this.renderedSideAgentCount) {
            for (let i = this.renderedSideAgentCount; i < st.entries.length; i++) {
                const entry = st.entries[i]!;
                const div = document.createElement("div");
                if (entry.role === "user") {
                    div.className = "lh-side-agent__msg lh-side-agent__msg--user";
                    div.textContent = entry.text;
                } else {
                    div.className = "lh-side-agent__msg lh-side-agent__msg--assistant b3-typography";
                    div.innerHTML = renderMarkdown(entry.text);
                    hydrateVisuals(div);
                }
                historyEl.appendChild(div);
            }
            this.renderedSideAgentCount = st.entries.length;
        }

        // Patch live streaming / thinking / error slot incrementally
        if (st.busy) {
            if (st.streamingText) {
                let msgHost = liveEl.querySelector<HTMLElement>(".lh-side-agent__stream-prose");
                if (!msgHost) {
                    cleanupVisuals(liveEl);
                    liveEl.innerHTML = `<div class="lh-side-agent__msg lh-side-agent__msg--assistant b3-typography lh-side-agent__stream-prose"></div>`;
                    msgHost = liveEl.querySelector<HTMLElement>(".lh-side-agent__stream-prose")!;
                }
                patchStreamingMarkdown(msgHost, st.streamingText);
            } else if (!liveEl.querySelector(".lh-side-agent__thinking")) {
                cleanupVisuals(liveEl);
                liveEl.innerHTML = `<div class="lh-side-agent__thinking"><span class="lh-typing-dots"><span></span><span></span><span></span></span></div>`;
            }
        } else if (st.error) {
            cleanupVisuals(liveEl);
            liveEl.innerHTML = `<div class="lh-side-agent__error">${escapeHtml(st.error)}</div>`;
        } else if (liveEl.childElementCount > 0) {
            cleanupVisuals(liveEl);
            liveEl.innerHTML = "";
        }

        if (wasNearBottom) {
            this.sideAgentMsgsEl.scrollTop = this.sideAgentMsgsEl.scrollHeight;
        }
    }

    private async submitActiveQuestionDraft(dontKnow: boolean): Promise<void> {
        if (!this.activeChatId || !this.questionDraft) return;
        const chatId = this.activeChatId;
        const draft = this.questionDraft;
        const conf = CONFIDENCE_STOPS[draft.confidenceIndex] ?? 50;
        const iframe = this.questionFreehandIframe;
        this.questionDraft = null;

        let scribbleImage: NoteImageAttachment | undefined = draft.scribbleSnapshot;
        if (iframe) {
            const liveSnap = await captureIframeDrawingSnapshot(
                iframe,
                `scribble-thinking-${Date.now().toString(36)}.png`,
            );
            if (liveSnap) scribbleImage = liveSnap;
        }

        if (dontKnow) {
            await this.runner.submitQuestionAnswer(
                chatId,
                {
                    dontKnow: true,
                    thinking: draft.thinking || undefined,
                },
                scribbleImage,
            );
            return;
        }

        await this.runner.submitQuestionAnswer(
            chatId,
            {
                dontKnow: false,
                values: Array.from(draft.selectedValues),
                other: draft.otherSelected ? draft.otherText : undefined,
                text: draft.freeText,
                thinking: draft.thinking,
                confidence: conf,
            },
            scribbleImage,
        );
    }

    /** Convert a DOM subtree into clean GFM Markdown (preserving lists, tables, KaTeX, headings, code, quotes). */
    private domToMarkdown(root: Node): string {
        const BLOCK_TAGS = new Set([
            "P",
            "DIV",
            "H1",
            "H2",
            "H3",
            "H4",
            "H5",
            "H6",
            "UL",
            "OL",
            "BLOCKQUOTE",
            "PRE",
            "TABLE",
            "HR",
        ]);

        const serializeList = (listEl: HTMLElement, depth: number): string => {
            const ordered = listEl.tagName === "OL";
            const startAttr = ordered ? Number(listEl.getAttribute("start") ?? "1") : 1;
            const startNum = Number.isFinite(startAttr) && startAttr > 0 ? startAttr : 1;
            const items = Array.from(listEl.children).filter((c): c is HTMLElement => c.tagName === "LI");
            return items
                .map((li, i) => serializeListItem(li, depth, ordered ? `${startNum + i}. ` : "- "))
                .filter(Boolean)
                .join("\n");
        };

        const serializeListItem = (li: HTMLElement, depth: number, marker: string): string => {
            const indent = "  ".repeat(depth);
            const inlineParts: string[] = [];
            const nestedLists: string[] = [];

            for (const child of Array.from(li.childNodes)) {
                if (child.nodeType === Node.ELEMENT_NODE) {
                    const childEl = child as HTMLElement;
                    if (childEl.tagName === "UL" || childEl.tagName === "OL") {
                        const sub = serializeList(childEl, depth + 1);
                        if (sub) nestedLists.push(sub);
                        continue;
                    }
                    if (childEl.tagName === "P") {
                        const pMd = Array.from(childEl.childNodes).map((c) => toMd(c, depth)).join("").trim();
                        if (pMd) inlineParts.push(pMd);
                        continue;
                    }
                }
                inlineParts.push(toMd(child, depth));
            }

            const mainText = inlineParts.join("").replace(/\n{2,}/g, "\n").trim();
            const firstLine = `${indent}${marker}${mainText}`;
            return nestedLists.length > 0 ? `${firstLine}\n${nestedLists.join("\n")}` : firstLine;
        };

        const serializeTable = (tableEl: HTMLElement): string => {
            const rows: HTMLTableRowElement[] = [];
            const thead = tableEl.querySelector("thead");
            if (thead) {
                rows.push(...Array.from(thead.querySelectorAll("tr")));
            }
            const tbodies = Array.from(tableEl.querySelectorAll("tbody"));
            if (tbodies.length > 0) {
                for (const tb of tbodies) {
                    rows.push(...Array.from(tb.querySelectorAll("tr")));
                }
            } else if (!thead) {
                rows.push(...Array.from(tableEl.querySelectorAll("tr")));
            }
            if (rows.length === 0) return "";

            const matrix = rows.map((tr) =>
                Array.from(tr.children)
                    .filter((c): c is HTMLElement => c.tagName === "TH" || c.tagName === "TD")
                    .map((cell) =>
                        Array.from(cell.childNodes)
                            .map((c) => toMd(c, 0))
                            .join("")
                            .replace(/\r?\n/g, "<br>")
                            .replace(/\|/g, "\\|")
                            .trim(),
                    ),
            );
            const colCount = Math.max(...matrix.map((r) => r.length), 0);
            if (colCount === 0) return "";

            const padRow = (r: string[]) => {
                const padded = [...r];
                while (padded.length < colCount) padded.push("");
                return `| ${padded.join(" | ")} |`;
            };

            const header = padRow(matrix[0]!);
            const sep = `| ${Array(colCount).fill("---").join(" | ")} |`;
            const body = matrix.slice(1).map(padRow);
            return [header, sep, ...body].join("\n");
        };

        const joinChildren = (el: HTMLElement, depth: number): string => {
            const hasBlockChild = Array.from(el.children).some(
                (c) => BLOCK_TAGS.has(c.tagName) || c.classList.contains("lh-math-block"),
            );
            if (!hasBlockChild) {
                return Array.from(el.childNodes).map((c) => toMd(c, depth)).join("");
            }
            const chunks: string[] = [];
            let inlineBuf = "";
            const flushInline = () => {
                const trimmed = inlineBuf.trim();
                if (trimmed) chunks.push(trimmed);
                inlineBuf = "";
            };
            for (const child of Array.from(el.childNodes)) {
                if (
                    child.nodeType === Node.ELEMENT_NODE &&
                    (BLOCK_TAGS.has((child as HTMLElement).tagName) ||
                        (child as HTMLElement).classList.contains("lh-math-block"))
                ) {
                    flushInline();
                    const blockMd = toMd(child, depth).trim();
                    if (blockMd) chunks.push(blockMd);
                } else {
                    inlineBuf += toMd(child, depth);
                }
            }
            flushInline();
            return chunks.join("\n\n");
        };

        const toMd = (node: Node, depth: number): string => {
            if (node.nodeType === Node.TEXT_NODE) {
                return node.textContent ?? "";
            }
            if (node.nodeType !== Node.ELEMENT_NODE) return "";
            const el = node as HTMLElement;
            const tag = el.tagName;

            if (el.classList.contains("katex-mathml")) return "";
            if (el.classList.contains("katex")) {
                const ann = el.querySelector('annotation[encoding="application/x-tex"]');
                if (ann?.textContent) {
                    const tex = ann.textContent.trim();
                    const isDisplay = Boolean(el.closest(".lh-math-block, .katex-display"));
                    return isDisplay ? `$$\n${tex}\n$$` : `$${tex}$`;
                }
            }
            if (el.classList.contains("lh-math-block")) {
                const ann = el.querySelector('annotation[encoding="application/x-tex"]');
                if (ann?.textContent) {
                    return `$$\n${ann.textContent.trim()}\n$$`;
                }
            }
            if (tag === "BR") return "\n";
            if (tag === "HR") return "---";
            if (tag === "PRE") {
                const codeEl = el.querySelector("code");
                const langMatch = codeEl?.className.match(/language-([a-zA-Z0-9_+-]+)/);
                const lang = langMatch ? langMatch[1] : "";
                const code = (codeEl?.textContent ?? el.textContent ?? "").replace(/\n$/, "");
                return `\`\`\`${lang}\n${code}\n\`\`\``;
            }
            if (tag === "CODE") {
                return `\`${el.textContent ?? ""}\``;
            }
            if (tag === "TABLE") {
                return serializeTable(el);
            }
            if (tag === "UL" || tag === "OL") {
                return serializeList(el, depth);
            }
            if (tag === "LI") {
                return serializeListItem(el, depth, "- ");
            }
            if (tag === "P" || tag === "DIV") {
                return joinChildren(el, depth);
            }

            const inner = Array.from(el.childNodes).map((c) => toMd(c, depth)).join("");
            if (tag === "STRONG" || tag === "B") return inner ? `**${inner}**` : "";
            if (tag === "EM" || tag === "I") return inner ? `*${inner}*` : "";
            if (tag === "DEL" || tag === "S") return inner ? `~~${inner}~~` : "";
            if (tag === "A") {
                const href = el.getAttribute("href");
                return href ? `[${inner}](${href})` : inner;
            }
            if (/^H[1-6]$/.test(tag)) {
                const level = Number(tag.slice(1));
                return `${"#".repeat(level)} ${inner.trim()}`;
            }
            if (tag === "BLOCKQUOTE") {
                return inner
                    .trim()
                    .split("\n")
                    .map((line) => `> ${line}`)
                    .join("\n");
            }
            return inner;
        };

        return toMd(root, 0)
            .replace(/\n{3,}/g, "\n\n")
            .trim();
    }

    /** Convert a rendered assistant step block back into clean Markdown (preserving lists, tables, KaTeX, formatting, code). */
    private extractBlockMarkdown(blockEl: HTMLElement): string {
        const clone = blockEl.cloneNode(true) as HTMLElement;
        clone.querySelectorAll(".lh-block-actions, .lh-sidenote-slot, .lh-sidenote").forEach((el) => el.remove());

        // If inserting a single <li>, preserve its list marker (- or 1.) based on its parent list
        if (blockEl.tagName === "LI") {
            const parentList = blockEl.parentElement;
            if (parentList?.tagName === "OL") {
                const siblings = Array.from(parentList.children).filter((c) => c.tagName === "LI");
                const idx = siblings.indexOf(blockEl);
                const startAttr = Number(parentList.getAttribute("start") ?? "1");
                const startNum = Number.isFinite(startAttr) && startAttr > 0 ? startAttr : 1;
                const ol = document.createElement("ol");
                ol.setAttribute("start", String(startNum + (idx >= 0 ? idx : 0)));
                ol.appendChild(clone);
                return this.domToMarkdown(ol);
            }
            const ul = document.createElement("ul");
            ul.appendChild(clone);
            return this.domToMarkdown(ul);
        }

        return this.domToMarkdown(clone);
    }

    /** Convert a user DOM selection Range into clean Markdown (preserving multi-block structure, lists, tables, KaTeX). */
    private extractRangeMarkdown(range: Range): string {
        const ancestorEl =
            range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
                ? (range.commonAncestorContainer as HTMLElement)
                : range.commonAncestorContainer.parentElement;

        // Entire selection inside a single rendered KaTeX equation
        const enclosingKatex = ancestorEl?.closest(".katex");
        if (enclosingKatex) {
            const ann = enclosingKatex.querySelector('annotation[encoding="application/x-tex"]');
            if (ann?.textContent) {
                const tex = ann.textContent.trim();
                const isDisplay = Boolean(enclosingKatex.closest(".lh-math-block, .katex-display"));
                return isDisplay ? `$$\n${tex}\n$$` : `$${tex}$`;
            }
        }

        const wrapper = document.createElement("div");
        wrapper.appendChild(range.cloneContents());
        wrapper.querySelectorAll(".lh-block-actions, .lh-sidenote-slot, .lh-sidenote").forEach((el) => el.remove());

        const childTags = Array.from(wrapper.children).map((c) => c.tagName);

        // If selection spanned <li> items inside a <ul>/<ol>, wrap them so bullets/numbers are preserved
        if (childTags.length > 0 && childTags.every((t) => t === "LI")) {
            const parentList = ancestorEl?.closest("ol, ul");
            const listEl = document.createElement(parentList?.tagName === "OL" ? "ol" : "ul");
            while (wrapper.firstChild) listEl.appendChild(wrapper.firstChild);
            return this.domToMarkdown(listEl);
        }

        // If selection spanned table rows/sections without enclosing <table>, wrap in <table>
        if (
            childTags.length > 0 &&
            childTags.every((t) => t === "TR" || t === "THEAD" || t === "TBODY" || t === "TH" || t === "TD")
        ) {
            const tableEl = document.createElement("table");
            if (childTags.every((t) => t === "TH" || t === "TD")) {
                const tr = document.createElement("tr");
                while (wrapper.firstChild) tr.appendChild(wrapper.firstChild);
                tableEl.appendChild(tr);
            } else {
                while (wrapper.firstChild) tableEl.appendChild(wrapper.firstChild);
            }
            return this.domToMarkdown(tableEl);
        }

        return this.domToMarkdown(wrapper);
    }

    private async copyTextToClipboard(text: string): Promise<boolean> {
        try {
            if (navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(text);
                return true;
            }
        } catch {
            // Fallback below
        }
        try {
            const ta = document.createElement("textarea");
            ta.value = text;
            ta.style.position = "fixed";
            ta.style.opacity = "0";
            document.body.appendChild(ta);
            ta.select();
            const ok = document.execCommand("copy");
            ta.remove();
            return ok;
        } catch {
            return false;
        }
    }

    /** Revert conversation to right before the given user message and restore it into the composer. */
    private undoUserMessage(msgId: string): void {
        const chat = this.getActiveChat();
        if (!chat) return;
        const idx = chat.messages.findIndex((m) => m.id === msgId);
        if (idx === -1) return;

        const targetMsg = chat.messages[idx]!;
        const restoredText =
            targetMsg.role === "custom" && targetMsg.customType === "practice-thinking"
                ? String((targetMsg.details as { text?: string } | undefined)?.text ?? targetMsg.content ?? "")
                : targetMsg.role === "user"
                  ? targetMsg.content
                  : "";
        const restoredImages = targetMsg.role === "user" ? targetMsg.images : undefined;
        const restoredFiles = targetMsg.role === "user" ? targetMsg.files : undefined;

        this.runner.abortTurn(chat.id);

        // Also drop any siyuan-note-context custom messages immediately attached for this same turn
        let cutIdx = idx;
        while (
            cutIdx > 0 &&
            chat.messages[cutIdx - 1]?.role === "custom" &&
            (chat.messages[cutIdx - 1] as { customType?: string }).customType === "siyuan-note-context" &&
            Math.abs((chat.messages[cutIdx - 1]?.timestamp ?? 0) - (targetMsg.timestamp ?? 0)) < 3000
        ) {
            cutIdx--;
        }

        chat.messages = chat.messages.slice(0, cutIdx);
        const remainingIds = new Set(chat.messages.map((m) => m.id));
        if (chat.sideNotes) {
            chat.sideNotes = chat.sideNotes.filter((sn) => remainingIds.has(sn.messageId));
        }

        this.questionDraft = null;
        this.stores.chatStore.saveChat(chat);
        this.blockInput.setDraft({
            text: restoredText,
            images: restoredImages,
            files: restoredFiles,
        });
        showMessage("Reverted to message", 2000, "info");
    }
}
