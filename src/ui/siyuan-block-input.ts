/**
 * Mini SiYuan Note Chat Input (`SiYuanBlockInput`).
 *
 * Mounts a real standalone SiYuan `Protyle` editor (`lite: true`) inside an elevated,
 * shadow-floated composer card that inherits SiYuan's background grid and matches
 * modern AI chat interfaces.
 */

import {
    BookOpen,
    Check,
    ChevronDown,
    Compass,
    createElement,
    Dumbbell,
    FileText,
    ListChecks,
    Maximize2,
    MessageSquareText,
    Mic,
    Minimize2,
    Paperclip,
    PenTool,
    Send,
    Settings,
    Sparkles,
    Square,
    Zap,
} from "lucide";
import { Protyle, showMessage, type App } from "siyuan";
import type {
    ActiveChatMode,
    ChatMode,
    NoteImageAttachment,
    UploadedFileAttachment,
} from "../core/contracts";
import { captureIframeDrawingSnapshot } from "../siyuan/client";
import { localStt } from "./local-stt";
import { escapeHtml } from "./markdown";

export interface ComposerPillsState {
    mode: ChatMode;
    resolvedMode?: ActiveChatMode;
    modelLabel: string;
    mechanicLabel: string;
}

export interface ModelPickerItem {
    id: string;
    label: string;
}

export interface ModelPickerGroup {
    providerId: string;
    providerLabel: string;
    models: Array<string | ModelPickerItem>;
    activeProviderId: string;
    activeModelId: string;
}

export interface SiYuanBlockInputOptions {
    app: App;
    placeholder?: string;
    getPillsState?: () => ComposerPillsState;
    getModelGroups?: () => ModelPickerGroup[];
    getSttModelId?: () => string;
    onSelectModel?: (providerId: string, modelId: string) => void;
    onSelectMode?: (mode: ChatMode) => void;
    onOpenSettings?: () => void;
    onToggleMode?: () => void;
    onCycleModel?: () => void;
    onToggleMechanic?: () => void;
    onToggleSideAgent?: () => void;
    onAttachActiveNote?: () => void;
    onSubmit: (payload: {
        displayMarkdown: string;
        referencedBlockIds: string[];
        imagePaths: string[];
        uploadedImages: NoteImageAttachment[];
        uploadedFiles: UploadedFileAttachment[];
    }) => void;
    onStop: () => void;
}

// Official Lucide icons rendered directly via Lucide's createElement
// Enforce fill: none !important so SiYuan theme CSS doesn't accidentally fill outline strokes
const svgOpts = (size = 15) => ({
    width: size,
    height: size,
    "stroke-width": 1.8,
    style: "fill: none !important; stroke: currentColor !important;",
});

const PAPER_PLANE_SVG = createElement(Send, svgOpts(14)).outerHTML;

const STOP_SQUARE_SVG = createElement(Square, {
    width: 12,
    height: 12,
    "stroke-width": 1.8,
    fill: "currentColor",
    style: "fill: currentColor !important; stroke: none !important;",
}).outerHTML;

const ATTACH_FILE_SVG = createElement(Paperclip, svgOpts(15)).outerHTML;
const SCRIBBLE_ICON_SVG = createElement(PenTool, svgOpts(15)).outerHTML;
const EXPAND_ICON_SVG = createElement(Maximize2, svgOpts(14)).outerHTML;
const COLLAPSE_ICON_SVG = createElement(Minimize2, svgOpts(14)).outerHTML;
const FILE_CHIP_SVG = createElement(FileText, svgOpts(13)).outerHTML;
const AUTO_ICON_SVG = createElement(Sparkles, svgOpts(13)).outerHTML;
const ASSISTANT_ICON_SVG = createElement(Zap, svgOpts(13)).outerHTML;
const PROBLEM_ICON_SVG = createElement(Compass, svgOpts(13)).outerHTML;
const TEACH_ICON_SVG = createElement(BookOpen, svgOpts(13)).outerHTML;
const PRACTICE_ICON_SVG = createElement(Dumbbell, svgOpts(13)).outerHTML;
const QUIZ_ICON_SVG = createElement(ListChecks, svgOpts(15)).outerHTML;
const EXPLAIN_ICON_SVG = createElement(MessageSquareText, svgOpts(15)).outerHTML;
const MIC_ICON_SVG = createElement(Mic, svgOpts(15)).outerHTML;
const CHEVRON_DOWN_SVG = createElement(ChevronDown, svgOpts(12)).outerHTML;
const CHECK_SVG = createElement(Check, svgOpts(13)).outerHTML;
const SETTINGS_SVG = createElement(Settings, svgOpts(13)).outerHTML;
const SIDE_AGENT_SVG = `<svg viewBox="0 0 24 24" width="15" height="15" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" style="fill: none !important; stroke: currentColor !important;"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`;

export class SiYuanBlockInput {
    private container: HTMLElement;
    private opts: SiYuanBlockInputOptions;
    private protyleInstance: Protyle | null = null;
    private busy = false;
    private stoppable = false;
    private lastIsEmpty = true;

    private cardEl!: HTMLElement;
    private protyleHostEl!: HTMLElement;
    private attachmentsEl!: HTMLElement;
    private scribbleHostEl!: HTMLElement;
    private scribbleBtnEl!: HTMLButtonElement;
    private scribbleExpandBtnEl!: HTMLButtonElement;
    private scribbleIframe: HTMLIFrameElement | null = null;
    private scribbleOpen = false;
    private scribbleExpanded = false;
    private scribbleState = "";
    private scribbleSnapshot: NoteImageAttachment | null = null;
    private submitting = false;
    private fileInputEl!: HTMLInputElement;
    private pendingImages: NoteImageAttachment[] = [];
    private pendingFiles: UploadedFileAttachment[] = [];
    private modeBtnEl!: HTMLButtonElement;
    private modeIconEl!: HTMLElement;
    private modeLabelEl!: HTMLElement;
    private modeMenuEl!: HTMLElement;
    private modelBtnEl!: HTMLButtonElement;
    private modelPillTextEl!: HTMLElement;
    private mechanicBtnEl!: HTMLButtonElement;
    private sideAgentBtnEl!: HTMLButtonElement;
    private modelMenuEl!: HTMLElement;
    private micBtnEl!: HTMLButtonElement;
    private voiceBarEl!: HTMLElement;
    private voiceCanvasEl!: HTMLCanvasElement;
    private voiceStatusEl!: HTMLElement;
    private liveVoiceTextNode: Text | null = null;
    private liveVoicePrefix = "";
    private actionBtnEl!: HTMLButtonElement;
    private boundDocClick: ((e: MouseEvent) => void) | null = null;
    private boundDocKeydown: ((e: KeyboardEvent) => void) | null = null;
    private boundScribbleMessage: ((e: MessageEvent) => void) | null = null;
    private mutationObserver: MutationObserver | null = null;

    constructor(container: HTMLElement, opts: SiYuanBlockInputOptions) {
        this.container = container;
        this.opts = opts;
        this.mount();
    }

    public destroy(): void {
        this.mutationObserver?.disconnect();
        this.mutationObserver = null;
        if (this.boundDocClick) {
            document.removeEventListener("click", this.boundDocClick);
            this.boundDocClick = null;
        }
        if (this.boundDocKeydown) {
            document.removeEventListener("keydown", this.boundDocKeydown);
            this.boundDocKeydown = null;
        }
        if (this.boundScribbleMessage) {
            window.removeEventListener("message", this.boundScribbleMessage);
            this.boundScribbleMessage = null;
        }
        this.scribbleIframe = null;
        try {
            this.protyleInstance?.destroy();
        } catch {
            // ignore
        }
        this.protyleInstance = null;
    }

    private newNodeId(): string {
        const win = window as any;
        if (win.Lute && typeof win.Lute.NewNodeID === "function") {
            return win.Lute.NewNodeID();
        }
        const now = new Date();
        const pad = (n: number) => String(n).padStart(2, "0");
        const ts = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}${pad(now.getHours())}${pad(
            now.getMinutes(),
        )}${pad(now.getSeconds())}`;
        const rand = Math.random().toString(36).slice(2, 9).padEnd(7, "a");
        return `${ts}-${rand}`;
    }

    private createEmptyParagraphHtml(): string {
        const id = this.newNodeId();
        return `<div data-node-id="${id}" data-type="NodeParagraph" class="p"><div contenteditable="true" spellcheck="false"></div><div class="protyle-attr" contenteditable="false">\u200B</div></div>`;
    }

    private mount(): void {
        const pills: ComposerPillsState = this.opts.getPillsState?.() ?? {
            mode: "auto",
            modelLabel: "No AI model",
            mechanicLabel: "Quiz",
        };

        this.cardEl = document.createElement("div");
        this.cardEl.className = "lh-composer-card";
        this.cardEl.innerHTML = `
            <input type="file" class="lh-image-file-input fn__none" multiple />
            <div class="lh-composer-attachments fn__none"></div>
            <div class="lh-composer-scribble-host fn__none"></div>
            <div class="lh-composer-card__editor" data-placeholder="${escapeHtml(
                this.opts.placeholder ?? "Write a note or question... (/ for blocks, (( to reference notes)",
            )}"></div>
            <div class="lh-voice-bar fn__none">
                <canvas class="lh-voice-waveform"></canvas>
                <span class="lh-voice-status">Listening...</span>
            </div>
            <div class="lh-composer-card__footer">
                <div class="lh-composer-card__left">
                    <button class="lh-composer-icon-btn" type="button" data-composer-action="attach-file" title="Attach files or images (or paste / drag & drop)">
                        ${ATTACH_FILE_SVG}
                    </button>
                    <button class="lh-composer-icon-btn lh-scribble-btn" type="button" data-composer-action="toggle-scribble" title="Attach freehand scribble">
                        ${SCRIBBLE_ICON_SVG}
                    </button>
                    <button class="lh-composer-icon-btn lh-scribble-expand-btn fn__none" type="button" data-composer-action="toggle-scribble-expand" title="Expand canvas">
                        ${EXPAND_ICON_SVG}
                    </button>
                    <button class="lh-composer-icon-btn lh-mic-btn" type="button" data-composer-action="toggle-mic" title="Voice input (local)">
                        ${MIC_ICON_SVG}
                    </button>
                    <span class="lh-composer-sep" aria-hidden="true"></span>
                    <button class="lh-mode-trigger" type="button" data-composer-action="toggle-mode-menu" title="Choose mode">
                        <span class="lh-mode-trigger__icon">${AUTO_ICON_SVG}</span>
                        <span class="lh-mode-trigger__label">Auto</span>
                        <span class="lh-mode-trigger__chev">${CHEVRON_DOWN_SVG}</span>
                    </button>
                    <button class="lh-composer-icon-btn lh-mechanic-btn" type="button" data-composer-action="toggle-mechanic" title="Quizzing: ${escapeHtml(pills.mechanicLabel)} (click to toggle)">
                        ${QUIZ_ICON_SVG}
                    </button>
                    <button class="lh-composer-icon-btn lh-side-agent-btn" type="button" data-composer-action="toggle-side-agent" title="Side Agent — ask about current state or clarify a question">
                        ${SIDE_AGENT_SVG}
                    </button>
                </div>
                <div class="lh-composer-card__right">
                    <button class="lh-model-trigger" type="button" data-composer-action="cycle-model" title="Choose model">
                        <span class="lh-pill-model-text">${escapeHtml(pills.modelLabel)}</span>
                        <span class="lh-model-trigger__chev">${CHEVRON_DOWN_SVG}</span>
                    </button>
                    <button class="lh-send-plane-btn lh-send-plane-btn--empty" type="button" title="Send (Enter)">
                        ${PAPER_PLANE_SVG}
                    </button>
                </div>
            </div>
        `;
        this.modeMenuEl = document.createElement("div");
        this.modeMenuEl.className = "lh-mode-menu fn__none";
        this.modelMenuEl = document.createElement("div");
        this.modelMenuEl.className = "lh-model-menu fn__none";

        this.container.innerHTML = "";
        this.container.appendChild(this.modeMenuEl);
        this.container.appendChild(this.modelMenuEl);
        this.container.appendChild(this.cardEl);
        this.protyleHostEl = this.cardEl.querySelector(".lh-composer-card__editor") as HTMLElement;
        this.attachmentsEl = this.cardEl.querySelector(".lh-composer-attachments") as HTMLElement;
        this.scribbleHostEl = this.cardEl.querySelector(".lh-composer-scribble-host") as HTMLElement;
        this.scribbleBtnEl = this.cardEl.querySelector(".lh-scribble-btn") as HTMLButtonElement;
        this.scribbleExpandBtnEl = this.cardEl.querySelector(".lh-scribble-expand-btn") as HTMLButtonElement;
        this.fileInputEl = this.cardEl.querySelector(".lh-image-file-input") as HTMLInputElement;
        this.micBtnEl = this.cardEl.querySelector(".lh-mic-btn") as HTMLButtonElement;
        this.voiceBarEl = this.cardEl.querySelector(".lh-voice-bar") as HTMLElement;
        this.voiceCanvasEl = this.cardEl.querySelector(".lh-voice-waveform") as HTMLCanvasElement;
        this.voiceStatusEl = this.cardEl.querySelector(".lh-voice-status") as HTMLElement;
        this.modeBtnEl = this.cardEl.querySelector(".lh-mode-trigger") as HTMLButtonElement;
        this.modeIconEl = this.cardEl.querySelector(".lh-mode-trigger__icon") as HTMLElement;
        this.modeLabelEl = this.cardEl.querySelector(".lh-mode-trigger__label") as HTMLElement;
        this.mechanicBtnEl = this.cardEl.querySelector(".lh-mechanic-btn") as HTMLButtonElement;
        this.sideAgentBtnEl = this.cardEl.querySelector(".lh-side-agent-btn") as HTMLButtonElement;
        this.modelBtnEl = this.cardEl.querySelector(".lh-model-trigger") as HTMLButtonElement;
        this.modelPillTextEl = this.cardEl.querySelector(".lh-pill-model-text") as HTMLElement;
        this.actionBtnEl = this.cardEl.querySelector(".lh-send-plane-btn") as HTMLButtonElement;

        this.refreshPills();
        this.initProtyle();
        this.syncBackgroundGridFromWorkspace();
        this.bindEvents();
    }

    public refreshPills(): void {
        const pills = this.opts.getPillsState?.();
        if (!pills) return;
        const mode = pills.mode ?? "auto";
        const resolved = pills.resolvedMode;
        const isExplain = pills.mechanicLabel.toLowerCase().includes("explain");

        if (this.modeBtnEl) {
            let iconSvg = AUTO_ICON_SVG;
            let label = "Auto";
            let isTinted = false;
            let title = "Mode: Auto (infers Assistant, Problem, Teach, or Practice)";

            if (mode === "auto") {
                iconSvg = AUTO_ICON_SVG;
                if (resolved === "problem") {
                    label = "Auto · Problem";
                    isTinted = true;
                    title = "Mode: Auto (currently Problem — click to change)";
                } else if (resolved === "teach") {
                    label = "Auto · Teach";
                    isTinted = true;
                    title = "Mode: Auto (currently Teach — click to change)";
                } else if (resolved === "practice") {
                    label = "Auto · Practice";
                    isTinted = true;
                    title = "Mode: Auto (currently Practice — click to change)";
                } else {
                    label = "Auto";
                    title = "Mode: Auto (defaults to Assistant — click to change)";
                }
            } else if (mode === "assistant") {
                iconSvg = ASSISTANT_ICON_SVG;
                label = "Assistant";
                title = "Mode: Assistant (direct help with all tools — click to change)";
            } else if (mode === "problem") {
                iconSvg = PROBLEM_ICON_SVG;
                label = "Problem";
                isTinted = true;
                title = "Mode: Problem (concept radar, flow graph & collapsible solution — click to change)";
            } else if (mode === "teach") {
                iconSvg = TEACH_ICON_SVG;
                label = "Teach";
                isTinted = true;
                title = "Mode: Teach (probe, plan & guided mastery — click to change)";
            } else if (mode === "practice") {
                iconSvg = PRACTICE_ICON_SVG;
                label = "Practice";
                isTinted = true;
                title = "Mode: Practice (targeted problems & hints — click to change)";
            }

            if (this.modeIconEl) this.modeIconEl.innerHTML = iconSvg;
            if (this.modeLabelEl) this.modeLabelEl.textContent = label;
            this.modeBtnEl.classList.toggle("lh-mode-trigger--active", isTinted);
            this.modeBtnEl.title = title;
        }
        if (this.mechanicBtnEl) {
            const showMechanic =
                mode === "teach" || (mode === "auto" && resolved !== "practice" && resolved !== "problem");
            this.mechanicBtnEl.classList.toggle("fn__none", !showMechanic);
            this.mechanicBtnEl.innerHTML = isExplain ? EXPLAIN_ICON_SVG : QUIZ_ICON_SVG;
            this.mechanicBtnEl.classList.toggle("lh-composer-icon-btn--active", isExplain);
            this.mechanicBtnEl.title = isExplain
                ? "Free-Recall / Explain (click to switch to Quiz)"
                : "Multiple-Choice Quiz (click to switch to Explain)";
        }
        if (this.modelPillTextEl) {
            this.modelPillTextEl.textContent = pills.modelLabel;
        }
    }

    /**
     * Inherit any background-image grid applied by SiYuan's background grid plugin
     * only if our inner Protyle doesn't already have it via CSS.
     */
    public syncBackgroundGridFromWorkspace(): void {
        try {
            const innerElements = Array.from(
                this.protyleHostEl.querySelectorAll(".protyle, .protyle-content, .protyle-wysiwyg"),
            ) as HTMLElement[];

            for (const inner of innerElements) {
                const innerCs = window.getComputedStyle(inner);
                if (innerCs.backgroundImage && innerCs.backgroundImage !== "none") {
                    // The background grid plugin already applies its grid directly to our inner Protyle!
                    return;
                }
            }

            const targetEl = this.getWysiwygElement() ?? this.protyleHostEl;
            const candidates = Array.from(
                document.querySelectorAll(
                    ".layout__center .protyle-wysiwyg, .layout__center .protyle-content, .layout__center .protyle",
                ),
            ) as HTMLElement[];

            for (const el of candidates) {
                if (this.cardEl.contains(el)) continue;
                const cs = window.getComputedStyle(el);
                if (cs.backgroundImage && cs.backgroundImage !== "none") {
                    targetEl.style.backgroundImage = cs.backgroundImage;
                    targetEl.style.backgroundSize = cs.backgroundSize;
                    targetEl.style.backgroundPosition = cs.backgroundPosition;
                    targetEl.style.backgroundRepeat = cs.backgroundRepeat;
                    return;
                }
            }
        } catch {
            // ignore
        }
    }

    private initProtyle(): void {
        try {
            const rootId = this.newNodeId();
            this.protyleInstance = new Protyle(this.opts.app, this.protyleHostEl, {
                blockId: "",
                lite: true,
                mode: "wysiwyg",
                action: [],
                render: {
                    background: false,
                    title: false,
                    titleShowTop: false,
                    gutter: true,
                    scroll: false,
                    breadcrumb: false,
                    breadcrumbDocName: false,
                },
                after: (p) => {
                    this.ensureEditableProtyle(p, rootId);
                    this.syncBackgroundGridFromWorkspace();
                },
            });
            this.ensureEditableProtyle(this.protyleInstance, rootId);
        } catch {
            this.protyleHostEl.innerHTML = `<div class="protyle-wysiwyg">${this.createEmptyParagraphHtml()}</div>`;
        }
        this.syncEmptyState();
    }

    private ensureEditableProtyle(p: Protyle, rootId: string): void {
        try {
            p.enable();
        } catch {
            // ignore
        }
        const raw = p.protyle;
        if (!raw) return;
        raw.disabled = false;
        if (!raw.block) {
            raw.block = {
                id: rootId,
                rootID: rootId,
                showAll: true,
                mode: 0,
                blockCount: 1,
                action: [],
            };
        } else if (!raw.block.rootID) {
            raw.block.id = rootId;
            raw.block.rootID = rootId;
            raw.block.showAll = true;
        }

        const wysiwygEl = raw.wysiwyg?.element;
        if (wysiwygEl) {
            wysiwygEl.setAttribute("contenteditable", "true");
            if (!wysiwygEl.querySelector("[data-node-id]")) {
                wysiwygEl.innerHTML = this.createEmptyParagraphHtml();
            }
        }
    }

    private getWysiwygElement(): HTMLElement | null {
        return (
            this.protyleInstance?.protyle?.wysiwyg?.element ??
            (this.protyleHostEl.querySelector(".protyle-wysiwyg") as HTMLElement | null)
        );
    }

    private isHintPopupVisible(): boolean {
        const hintEl = this.protyleInstance?.protyle?.hint?.element;
        if (!hintEl) return false;
        return !hintEl.classList.contains("fn__none") && hintEl.innerHTML.trim().length > 0;
    }

    private isSelectionInsideMultilineBlock(): boolean {
        const sel = window.getSelection();
        if (!sel || sel.rangeCount === 0) return false;
        const node = sel.anchorNode;
        const el = node?.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node?.parentElement;
        if (!el) return false;
        return Boolean(
            el.closest(
                '[data-type="NodeCodeBlock"], [data-type="NodeMathBlock"], [data-type="NodeHTMLBlock"], .code-block, .table',
            ),
        );
    }

    public getPlainText(): string {
        const wysiwygEl = this.getWysiwygElement();
        if (!wysiwygEl) return "";
        return (wysiwygEl.innerText ?? wysiwygEl.textContent ?? "").replace(/\u200B/g, "").trim();
    }

    /** Extract clean Markdown + all referenced SiYuan block IDs + pasted image paths from the Protyle WYSIWYG DOM. */
    public extractContent(): { markdown: string; referencedBlockIds: string[]; imagePaths: string[] } {
        const wysiwygEl = this.getWysiwygElement();
        if (!wysiwygEl) return { markdown: "", referencedBlockIds: [], imagePaths: [] };

        const refIds = new Set<string>();
        const imgPaths = new Set<string>();
        const clone = wysiwygEl.cloneNode(true) as HTMLElement;

        clone.querySelectorAll("img").forEach((img) => {
            const raw = img.getAttribute("data-src") || img.getAttribute("src") || "";
            if (raw.trim()) imgPaths.add(raw.trim());
        });

        clone.querySelectorAll('[data-type="block-ref"]').forEach((el) => {
            const id = el.getAttribute("data-id") || "";
            const label = (el.textContent || id).replace(/\u200B/g, "").trim().replace(/"/g, "'");
            if (/^\d{14}-[a-z0-9]{7}$/i.test(id)) {
                refIds.add(id);
                el.replaceWith(document.createTextNode(`((${id} "${label}"))`));
            }
        });

        clone.querySelectorAll(".protyle-attr, .protyle-action__drag").forEach((el) => el.remove());

        let md = "";
        const lute = this.protyleInstance?.protyle?.lute ?? (window as any)?.Lute?.New?.();
        if (lute && typeof lute.BlockDOM2StdMd === "function") {
            try {
                md = String(lute.BlockDOM2StdMd(clone.innerHTML) ?? "").trim();
            } catch {
                md = "";
            }
        }
        if (!md) {
            md = (clone.innerText ?? clone.textContent ?? "").replace(/\u200B/g, "").trim();
        }

        for (const m of md.matchAll(/\(\((\d{14}-[a-z0-9]{7})(?:\s+(?:"[^"]*"|'[^']*'))?\)\)/gi)) {
            if (m[1]) refIds.add(m[1]);
        }
        for (const m of md.matchAll(/siyuan:\/\/blocks\/(\d{14}-[a-z0-9]{7})/gi)) {
            if (m[1]) refIds.add(m[1]);
        }

        return {
            markdown: md,
            referencedBlockIds: Array.from(refIds),
            imagePaths: Array.from(imgPaths),
        };
    }

    public clear(): void {
        const wysiwygEl = this.getWysiwygElement();
        if (wysiwygEl) {
            wysiwygEl.innerHTML = this.createEmptyParagraphHtml();
        }
        try {
            this.protyleInstance?.clearStack();
        } catch {
            // ignore
        }
        this.pendingImages = [];
        this.pendingFiles = [];
        this.resetScribble();
        this.renderPendingAttachments();
        this.syncEmptyState();
    }

    private hasScribbleInk(): boolean {
        return Boolean(this.scribbleSnapshot) || (this.scribbleState.length > 4 && this.scribbleState !== "[]");
    }

    private syncScribbleControls(): void {
        if (this.scribbleBtnEl) {
            this.scribbleBtnEl.classList.toggle("lh-composer-icon-btn--active", this.scribbleOpen);
            this.scribbleBtnEl.classList.toggle("lh-scribble-btn--has-ink", this.hasScribbleInk());
            this.scribbleBtnEl.title = this.scribbleOpen ? "Hide freehand scribble pad" : "Attach freehand scribble";
        }
        if (this.scribbleExpandBtnEl) {
            this.scribbleExpandBtnEl.classList.toggle("fn__none", !this.scribbleOpen);
            this.scribbleExpandBtnEl.innerHTML = this.scribbleExpanded ? COLLAPSE_ICON_SVG : EXPAND_ICON_SVG;
            this.scribbleExpandBtnEl.title = this.scribbleExpanded ? "Compact canvas" : "Expand canvas";
        }
    }

    private resetScribble(): void {
        this.scribbleOpen = false;
        this.scribbleExpanded = false;
        this.scribbleState = "";
        this.scribbleSnapshot = null;
        this.scribbleIframe = null;
        if (this.scribbleHostEl) {
            this.scribbleHostEl.classList.add("fn__none");
            this.scribbleHostEl.innerHTML = "";
        }
        this.syncScribbleControls();
    }

    private async toggleScribble(): Promise<void> {
        if (this.scribbleOpen) {
            if (this.scribbleIframe && this.hasScribbleInk()) {
                const snap = await captureIframeDrawingSnapshot(
                    this.scribbleIframe,
                    `scribble-${Date.now().toString(36)}.png`,
                );
                this.scribbleSnapshot = snap ?? this.scribbleSnapshot;
            } else if (!this.hasScribbleInk()) {
                this.scribbleSnapshot = null;
            }
            this.scribbleOpen = false;
            this.scribbleIframe = null;
            this.scribbleHostEl.classList.add("fn__none");
            this.scribbleHostEl.innerHTML = "";
            this.syncScribbleControls();
            this.syncEmptyState();
            return;
        }

        this.scribbleOpen = true;
        this.scribbleHostEl.classList.remove("fn__none");
        this.scribbleHostEl.innerHTML = `
            <div class="lh-freehand-frame lh-freehand-frame--composer ${
                this.scribbleExpanded ? "lh-freehand-frame--expanded" : ""
            }">
                <iframe class="lh-freehand-iframe" src="/plugins/siyuan-learnharness/freehand/app.html" title="Freehand Scribble Pad"></iframe>
            </div>
        `;
        this.scribbleIframe = this.scribbleHostEl.querySelector(".lh-freehand-iframe") as HTMLIFrameElement | null;
        this.syncScribbleControls();
        this.syncEmptyState();
    }

    private toggleScribbleExpand(): void {
        if (!this.scribbleOpen) return;
        this.scribbleExpanded = !this.scribbleExpanded;
        const frame = this.scribbleHostEl.querySelector(".lh-freehand-frame");
        frame?.classList.toggle("lh-freehand-frame--expanded", this.scribbleExpanded);
        this.syncScribbleControls();
    }

    /** Replace composer contents and attachments with a restored draft (used by Undo). */
    public setDraft(draft: {
        text?: string;
        images?: NoteImageAttachment[];
        files?: UploadedFileAttachment[];
    }): void {
        this.clear();
        const wysiwygEl = this.getWysiwygElement();
        const text = (draft.text ?? "").replace(/\r\n/g, "\n");
        if (wysiwygEl && text.length > 0) {
            const lines = text.split("\n");
            wysiwygEl.innerHTML = lines
                .map((line) => {
                    const id = this.newNodeId();
                    return `<div data-node-id="${id}" data-type="NodeParagraph" class="p"><div contenteditable="true" spellcheck="false">${escapeHtml(line)}</div><div class="protyle-attr" contenteditable="false">\u200B</div></div>`;
                })
                .join("");
        }
        if (draft.images && draft.images.length > 0) {
            this.pendingImages = draft.images.map((img) => ({ ...img }));
        }
        if (draft.files && draft.files.length > 0) {
            this.pendingFiles = draft.files.map((f) => ({ ...f }));
        }
        this.renderPendingAttachments();
        this.syncEmptyState();
        this.focus();
        // Move caret to end of last paragraph
        if (wysiwygEl) {
            const editables = wysiwygEl.querySelectorAll('[contenteditable="true"]');
            const lastEditable = editables.length > 0 ? (editables[editables.length - 1] as HTMLElement) : null;
            if (lastEditable) {
                const range = document.createRange();
                range.selectNodeContents(lastEditable);
                range.collapse(false);
                const sel = window.getSelection();
                sel?.removeAllRanges();
                sel?.addRange(range);
            }
        }
    }

    public focus(): void {
        const wysiwygEl = this.getWysiwygElement();
        const editable =
            (wysiwygEl?.querySelector('[contenteditable="true"]') as HTMLElement | null) ?? wysiwygEl;
        editable?.focus();
    }

    public setSideAgentState(open: boolean, hasMessages: boolean, busy = false): void {
        if (!this.sideAgentBtnEl) return;
        this.sideAgentBtnEl.classList.toggle("lh-side-agent-btn--open", open);
        this.sideAgentBtnEl.classList.toggle("lh-side-agent-btn--has-msgs", hasMessages && !open);
        this.sideAgentBtnEl.classList.toggle("lh-side-agent-btn--busy", busy);
    }

    public setBusy(busy: boolean, hasPendingQuestion = false): void {
        this.busy = busy;
        this.stoppable = hasPendingQuestion;
        this.syncActionButton(this.lastIsEmpty);
    }

    private syncActionButton(isEmpty: boolean): void {
        const showStop = this.busy || (this.stoppable && isEmpty);
        if (showStop) {
            this.actionBtnEl.innerHTML = STOP_SQUARE_SVG;
            this.actionBtnEl.classList.add("lh-send-plane-btn--stop");
            this.actionBtnEl.classList.remove("lh-send-plane-btn--empty");
            this.actionBtnEl.title = this.busy ? "Stop generating" : "Stop / dismiss question";
        } else {
            this.actionBtnEl.innerHTML = PAPER_PLANE_SVG;
            this.actionBtnEl.classList.remove("lh-send-plane-btn--stop");
            this.actionBtnEl.title = "Send (Enter)";
            if (isEmpty) {
                this.actionBtnEl.classList.add("lh-send-plane-btn--empty");
            } else {
                this.actionBtnEl.classList.remove("lh-send-plane-btn--empty");
            }
        }
    }

    public async submit(): Promise<void> {
        if (this.busy || this.submitting) return;
        const { markdown, referencedBlockIds, imagePaths } = this.extractContent();
        const uploadedImages = [...this.pendingImages];
        const uploadedFiles = [...this.pendingFiles];
        const hasScribble = this.hasScribbleInk();
        if (
            !markdown &&
            referencedBlockIds.length === 0 &&
            imagePaths.length === 0 &&
            uploadedImages.length === 0 &&
            uploadedFiles.length === 0 &&
            !hasScribble
        ) {
            return;
        }

        this.submitting = true;
        try {
            if (this.scribbleOpen && this.scribbleIframe && hasScribble) {
                const snap = await captureIframeDrawingSnapshot(
                    this.scribbleIframe,
                    `scribble-${Date.now().toString(36)}.png`,
                );
                if (snap) {
                    uploadedImages.push(snap);
                } else if (this.scribbleSnapshot) {
                    uploadedImages.push(this.scribbleSnapshot);
                }
            } else if (this.scribbleSnapshot) {
                uploadedImages.push(this.scribbleSnapshot);
            }

            if (
                !markdown &&
                referencedBlockIds.length === 0 &&
                imagePaths.length === 0 &&
                uploadedImages.length === 0 &&
                uploadedFiles.length === 0
            ) {
                return;
            }

            this.clear();
            this.opts.onSubmit({
                displayMarkdown: markdown,
                referencedBlockIds,
                imagePaths,
                uploadedImages,
                uploadedFiles,
            });
        } finally {
            this.submitting = false;
        }
    }

    private formatBytes(bytes: number): string {
        if (bytes < 1024) return `${bytes} B`;
        if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
        return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    }

    private isTextLikeFile(file: File): boolean {
        if (file.type.startsWith("text/")) return true;
        if (
            [
                "application/json",
                "application/xml",
                "application/javascript",
                "application/typescript",
                "application/x-tex",
                "application/x-sh",
            ].includes(file.type)
        ) {
            return true;
        }
        return /\.(md|markdown|txt|csv|tsv|json|ya?ml|toml|ini|xml|html?|css|scss|less|js|mjs|cjs|jsx|ts|tsx|py|rb|go|rs|java|kt|c|cc|cpp|h|hpp|cs|php|sh|bash|ps1|sql|tex|bib|r|m|jl|lua|swift|dart|vue|svelte|log)$/i.test(
            file.name,
        );
    }

    private renderPendingAttachments(): void {
        if (!this.attachmentsEl) return;
        if (this.pendingImages.length === 0 && this.pendingFiles.length === 0) {
            this.attachmentsEl.classList.add("fn__none");
            this.attachmentsEl.innerHTML = "";
            return;
        }
        this.attachmentsEl.classList.remove("fn__none");
        const imgHtml = this.pendingImages
            .map(
                (img, idx) => `
                <div class="lh-composer-thumb" title="${escapeHtml(img.path)}">
                    <img src="${escapeHtml(img.dataUrl)}" alt="${escapeHtml(img.path)}" />
                    <button type="button" class="lh-composer-thumb__rm" data-remove-img="${idx}" title="Remove image">×</button>
                </div>
            `,
            )
            .join("");

        const fileHtml = this.pendingFiles
            .map(
                (f, idx) => `
                <div class="lh-composer-file-chip" title="${escapeHtml(f.name)} (${this.formatBytes(f.size)})">
                    ${FILE_CHIP_SVG}
                    <span class="lh-composer-file-chip__name">${escapeHtml(f.name)}</span>
                    <span class="lh-composer-file-chip__size">${this.formatBytes(f.size)}</span>
                    <button type="button" class="lh-composer-file-chip__rm" data-remove-file="${idx}" title="Remove file">×</button>
                </div>
            `,
            )
            .join("");

        this.attachmentsEl.innerHTML = `${imgHtml}${fileHtml}`;
    }

    private async addAttachedFiles(files: FileList | File[]): Promise<void> {
        const MAX_TOTAL = 8;
        const MAX_BYTES = 16 * 1024 * 1024;
        const MAX_TEXT_CHARS = 28000;
        const list = Array.from(files);
        if (list.length === 0) return;

        for (const file of list) {
            if (this.pendingImages.length + this.pendingFiles.length >= MAX_TOTAL) {
                showMessage(`Maximum ${MAX_TOTAL} attachments per message.`, 2500, "info");
                break;
            }
            if (file.size > MAX_BYTES) {
                showMessage(`File "${file.name}" is larger than 16 MB.`, 3000, "error");
                continue;
            }

            if (file.type.startsWith("image/")) {
                const dataUrl = await new Promise<string | null>((resolve) => {
                    const reader = new FileReader();
                    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : null);
                    reader.onerror = () => resolve(null);
                    reader.readAsDataURL(file);
                });
                if (dataUrl) {
                    this.pendingImages.push({
                        path: file.name || `image-${Date.now()}.png`,
                        dataUrl,
                    });
                }
                continue;
            }

            if (this.isTextLikeFile(file)) {
                try {
                    let textContent = await file.text();
                    if (textContent.length > MAX_TEXT_CHARS) {
                        textContent = `${textContent.slice(0, MAX_TEXT_CHARS)}\n... [truncated at ${MAX_TEXT_CHARS} chars]`;
                    }
                    this.pendingFiles.push({
                        name: file.name,
                        mimeType: file.type || "text/plain",
                        size: file.size,
                        textContent,
                    });
                } catch {
                    showMessage(`Could not read "${file.name}".`, 3000, "error");
                }
                continue;
            }

            // PDF or other binary document: read as dataUrl
            const dataUrl = await new Promise<string | null>((resolve) => {
                const reader = new FileReader();
                reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : null);
                reader.onerror = () => resolve(null);
                reader.readAsDataURL(file);
            });
            this.pendingFiles.push({
                name: file.name,
                mimeType: file.type || "application/octet-stream",
                size: file.size,
                ...(dataUrl ? { dataUrl } : {}),
            });
        }

        this.renderPendingAttachments();
        this.syncEmptyState();
    }

    /** Insert a SiYuan block reference `((id "title"))` directly into the Protyle editor. */
    public insertBlockReference(blockId: string, label?: string): void {
        const cleanId = blockId.trim();
        if (!cleanId) return;
        const text = (label || cleanId).replace(/\s+/g, " ").slice(0, 60);
        const wysiwygEl = this.getWysiwygElement();
        if (!wysiwygEl) return;

        let targetEditable = wysiwygEl.querySelector('[contenteditable="true"]') as HTMLElement | null;
        if (!targetEditable) {
            wysiwygEl.innerHTML = this.createEmptyParagraphHtml();
            targetEditable = wysiwygEl.querySelector('[contenteditable="true"]') as HTMLElement | null;
        }
        if (targetEditable) {
            const span = document.createElement("span");
            span.setAttribute("data-type", "block-ref");
            span.setAttribute("data-id", cleanId);
            span.setAttribute("data-subtype", "s");
            span.textContent = text;
            targetEditable.appendChild(span);
            targetEditable.appendChild(document.createTextNode(" "));
        }
        this.syncEmptyState();
        this.focus();
    }

    /** Append dictated plain text into the Protyle editor. */
    public insertPlainText(text: string): void {
        const clean = text.trim();
        if (!clean) return;
        const wysiwygEl = this.getWysiwygElement();
        if (!wysiwygEl) return;

        const editables = wysiwygEl.querySelectorAll('[contenteditable="true"]');
        let targetEditable = (editables.length > 0 ? editables[editables.length - 1] : null) as HTMLElement | null;
        if (!targetEditable) {
            wysiwygEl.innerHTML = this.createEmptyParagraphHtml();
            targetEditable = wysiwygEl.querySelector('[contenteditable="true"]') as HTMLElement | null;
        }
        if (targetEditable) {
            const existing = (targetEditable.textContent ?? "").replace(/\u200B/g, "");
            const prefix = existing.length > 0 && !/\s$/.test(existing) ? " " : "";
            targetEditable.appendChild(document.createTextNode(`${prefix}${clean}`));
        }
        this.syncEmptyState();
        this.protyleHostEl.scrollTop = this.protyleHostEl.scrollHeight;
    }

    private updateLiveVoiceText(text: string): void {
        const clean = text.trim();
        if (!clean) return;
        const wysiwygEl = this.getWysiwygElement();
        if (!wysiwygEl) return;

        if (!this.liveVoiceTextNode || !wysiwygEl.contains(this.liveVoiceTextNode)) {
            const editables = wysiwygEl.querySelectorAll('[contenteditable="true"]');
            let targetEditable = (editables.length > 0 ? editables[editables.length - 1] : null) as HTMLElement | null;
            if (!targetEditable) {
                wysiwygEl.innerHTML = this.createEmptyParagraphHtml();
                targetEditable = wysiwygEl.querySelector('[contenteditable="true"]') as HTMLElement | null;
            }
            if (!targetEditable) return;
            const existing = (targetEditable.textContent ?? "").replace(/\u200B/g, "");
            this.liveVoicePrefix = existing.length > 0 && !/\s$/.test(existing) ? " " : "";
            this.liveVoiceTextNode = document.createTextNode(`${this.liveVoicePrefix}${clean}`);
            targetEditable.appendChild(this.liveVoiceTextNode);
        } else {
            this.liveVoiceTextNode.data = `${this.liveVoicePrefix}${clean}`;
        }
        this.syncEmptyState();
        this.protyleHostEl.scrollTop = this.protyleHostEl.scrollHeight;
    }

    private async handleMicClick(): Promise<void> {
        if (this.micBtnEl.classList.contains("lh-mic-btn--busy")) return;
        if (localStt.isRecording()) {
            this.micBtnEl.classList.remove("lh-mic-btn--recording");
            this.micBtnEl.classList.add("lh-mic-btn--busy");
            this.voiceStatusEl.textContent = "Finishing...";
            try {
                await localStt.stopLiveSession();
            } catch (err: any) {
                showMessage(`Voice error: ${err?.message ?? String(err)}`, 4000, "error");
            } finally {
                this.liveVoiceTextNode = null;
                this.liveVoicePrefix = "";
                this.micBtnEl.classList.remove("lh-mic-btn--busy");
                this.micBtnEl.title = "Voice input (Oído WASM)";
                this.voiceBarEl.classList.add("fn__none");
            }
        } else {
            try {
                this.liveVoiceTextNode = null;
                this.liveVoicePrefix = "";
                this.voiceBarEl.classList.remove("fn__none");
                this.voiceStatusEl.textContent = "Loading Oído...";
                await localStt.startLiveSession({
                    modelId: this.opts.getSttModelId?.(),
                    canvas: this.voiceCanvasEl,
                    onPartial: (text) => {
                        this.updateLiveVoiceText(text);
                    },
                    onFinal: (text) => {
                        this.updateLiveVoiceText(text);
                    },
                    onStatus: (st) => {
                        if (st.message) this.voiceStatusEl.textContent = st.message;
                    },
                    onError: (err) => {
                        showMessage(`Voice error: ${err.message}`, 4000, "error");
                    },
                });
                this.micBtnEl.classList.add("lh-mic-btn--recording");
                this.micBtnEl.title = "Stop recording";
            } catch (err: any) {
                this.liveVoiceTextNode = null;
                this.voiceBarEl.classList.add("fn__none");
                showMessage(`Voice error: ${err?.message ?? String(err)}`, 4000, "error");
            }
        }
    }

    private syncEmptyState(): void {
        const wysiwygEl = this.getWysiwygElement();
        if (!wysiwygEl) return;
        const hasBlockRef = Boolean(wysiwygEl.querySelector('[data-type="block-ref"]'));
        const hasImage = Boolean(wysiwygEl.querySelector("img"));
        const hasNonParagraphBlock = Boolean(
            wysiwygEl.querySelector(
                '[data-type="NodeCodeBlock"], [data-type="NodeMathBlock"], [data-type="NodeList"], [data-type="NodeBlockquote"], [data-type="NodeHeading"], [data-type="NodeTable"]',
            ),
        );
        const hasText = this.getPlainText().length > 0;
        const hasPendingAttachments =
            this.pendingImages.length > 0 || this.pendingFiles.length > 0 || this.hasScribbleInk();
        const isEmpty = !hasText && !hasBlockRef && !hasImage && !hasNonParagraphBlock && !hasPendingAttachments;
        this.lastIsEmpty = isEmpty;

        if (isEmpty) {
            this.protyleHostEl.classList.add("lh-composer-card__editor--empty");
        } else {
            this.protyleHostEl.classList.remove("lh-composer-card__editor--empty");
        }
        this.syncActionButton(isEmpty);
    }

    private closeModeMenu(): void {
        this.modeMenuEl?.classList.add("fn__none");
        this.modeBtnEl?.classList.remove("lh-mode-trigger--open");
    }

    private closeModelMenu(): void {
        this.modelMenuEl?.classList.add("fn__none");
        this.modelBtnEl?.classList.remove("lh-model-trigger--open");
    }

    private closeAllMenus(): void {
        this.closeModeMenu();
        this.closeModelMenu();
    }

    private toggleModeMenu(): void {
        const isOpen = !this.modeMenuEl.classList.contains("fn__none");
        if (isOpen) {
            this.closeModeMenu();
            return;
        }
        this.closeModelMenu();

        const pills = this.opts.getPillsState?.();
        const activeMode: ChatMode = pills?.mode ?? "auto";
        const resolved = pills?.resolvedMode;

        const modeOptions: Array<{
            id: ChatMode;
            label: string;
            desc: string;
            icon: string;
            badge?: string;
        }> = [
            {
                id: "auto",
                label: "Auto",
                desc: "Infers Assistant, Problem, Teach, or Practice from your message",
                icon: AUTO_ICON_SVG,
                badge:
                    activeMode === "auto" && resolved
                        ? resolved === "problem"
                            ? "Problem"
                            : resolved === "teach"
                              ? "Teach"
                              : resolved === "practice"
                                ? "Practice"
                                : "Assistant"
                        : undefined,
            },
            {
                id: "assistant",
                label: "Assistant",
                desc: "Direct help with all tools, no larger learning goal",
                icon: ASSISTANT_ICON_SVG,
            },
            {
                id: "problem",
                label: "Problem",
                desc: "Concept radar, high-level flow graph, and collapsible solution",
                icon: PROBLEM_ICON_SVG,
            },
            {
                id: "teach",
                label: "Teach",
                desc: "Diagnostic probe, structured plan, and guided mastery",
                icon: TEACH_ICON_SVG,
            },
            {
                id: "practice",
                label: "Practice",
                desc: "Targeted problems, hint ladder, and worked solutions",
                icon: PRACTICE_ICON_SVG,
            },
        ];

        this.modeMenuEl.innerHTML = `
            <div class="lh-mode-menu__list">
                ${modeOptions
                    .map((opt) => {
                        const isActive = opt.id === activeMode;
                        return `
                            <button type="button" class="lh-mode-menu__item ${
                                isActive ? "lh-mode-menu__item--active" : ""
                            }" data-mode-id="${opt.id}">
                                <span class="lh-mode-menu__icon">${opt.icon}</span>
                                <span class="lh-mode-menu__body">
                                    <span class="lh-mode-menu__head">
                                        <span class="lh-mode-menu__name">${escapeHtml(opt.label)}</span>
                                        ${
                                            opt.badge
                                                ? `<span class="lh-mode-menu__badge">${escapeHtml(opt.badge)}</span>`
                                                : ""
                                        }
                                    </span>
                                    <span class="lh-mode-menu__desc">${escapeHtml(opt.desc)}</span>
                                </span>
                                <span class="lh-mode-menu__check">${isActive ? CHECK_SVG : ""}</span>
                            </button>
                        `;
                    })
                    .join("")}
            </div>
        `;
        this.modeMenuEl.classList.remove("fn__none");
        this.modeBtnEl?.classList.add("lh-mode-trigger--open");
    }

    private toggleModelMenu(): void {
        if (!this.opts.getModelGroups) {
            this.opts.onCycleModel?.();
            this.refreshPills();
            return;
        }
        const isOpen = !this.modelMenuEl.classList.contains("fn__none");
        if (isOpen) {
            this.closeModelMenu();
            return;
        }
        this.closeModeMenu();
        const groups = this.opts.getModelGroups();
        const groupsHtml = groups
            .filter((g) => g.models.length > 0)
            .map(
                (g) => `
                <div class="lh-model-menu__group">
                    <div class="lh-model-menu__group-label">${escapeHtml(g.providerLabel)}</div>
                    ${g.models
                        .map((m) => {
                            const id = typeof m === "string" ? m : m.id;
                            const label = typeof m === "string" ? m : m.label;
                            const isActive = g.providerId === g.activeProviderId && id === g.activeModelId;
                            return `
                            <button type="button" class="lh-model-menu__item ${
                                isActive ? "lh-model-menu__item--active" : ""
                            }" data-model-provider="${escapeHtml(g.providerId)}" data-model-id="${escapeHtml(id)}">
                                <span class="lh-model-menu__name">${escapeHtml(label)}</span>
                                <span class="lh-model-menu__check">${isActive ? CHECK_SVG : ""}</span>
                            </button>
                        `;
                        })
                        .join("")}
                </div>
            `,
            )
            .join("");

        this.modelMenuEl.innerHTML = `
            <div class="lh-model-menu__list">
                ${groupsHtml || `<div class="lh-model-menu__empty">No AI providers configured in SiYuan Settings → AI.</div>`}
            </div>
            <div class="lh-model-menu__footer">
                <button type="button" class="lh-model-menu__config-btn" data-model-action="open-settings">${SETTINGS_SVG}<span>SiYuan AI Settings</span></button>
            </div>
        `;
        this.modelMenuEl.classList.remove("fn__none");
        this.modelBtnEl?.classList.add("lh-model-trigger--open");
    }

    private bindEvents(): void {
        this.boundDocClick = (e: MouseEvent) => {
            if (!this.container.contains(e.target as Node)) {
                this.closeAllMenus();
            }
        };
        document.addEventListener("click", this.boundDocClick);

        this.boundDocKeydown = (e: KeyboardEvent) => {
            const modelOpen = !this.modelMenuEl.classList.contains("fn__none");
            const modeOpen = !this.modeMenuEl.classList.contains("fn__none");
            if (e.key === "Escape" && (modelOpen || modeOpen)) {
                e.preventDefault();
                e.stopPropagation();
                this.closeAllMenus();
            }
        };
        document.addEventListener("keydown", this.boundDocKeydown);

        this.modeMenuEl.addEventListener("click", (e) => {
            const target = e.target as HTMLElement;
            const itemBtn = target.closest("[data-mode-id]") as HTMLElement | null;
            if (!itemBtn) return;
            e.preventDefault();
            e.stopPropagation();
            const nextMode = itemBtn.dataset.modeId as ChatMode;
            this.closeModeMenu();
            this.opts.onSelectMode?.(nextMode);
            this.refreshPills();
        });

        this.modelMenuEl.addEventListener("click", (e) => {
            const target = e.target as HTMLElement;
            const cfgBtn = target.closest('[data-model-action="open-settings"]') as HTMLElement | null;
            if (cfgBtn) {
                e.preventDefault();
                e.stopPropagation();
                this.closeModelMenu();
                this.opts.onOpenSettings?.();
                return;
            }
            const itemBtn = target.closest("[data-model-provider][data-model-id]") as HTMLElement | null;
            if (itemBtn) {
                e.preventDefault();
                e.stopPropagation();
                const pid = itemBtn.dataset.modelProvider!;
                const mid = itemBtn.dataset.modelId!;
                this.closeModelMenu();
                this.opts.onSelectModel?.(pid, mid);
                this.refreshPills();
            }
        });

        // File picker change handler
        this.fileInputEl.addEventListener("change", () => {
            if (this.fileInputEl.files && this.fileInputEl.files.length > 0) {
                void this.addAttachedFiles(this.fileInputEl.files);
                this.fileInputEl.value = "";
            }
        });

        // Remove pending image thumbnail or file chip
        this.attachmentsEl.addEventListener("click", (e) => {
            const rmImg = (e.target as HTMLElement).closest("[data-remove-img]") as HTMLElement | null;
            if (rmImg) {
                e.preventDefault();
                e.stopPropagation();
                const idx = Number(rmImg.dataset.removeImg);
                if (!Number.isNaN(idx) && idx >= 0 && idx < this.pendingImages.length) {
                    this.pendingImages.splice(idx, 1);
                    this.renderPendingAttachments();
                    this.syncEmptyState();
                }
                return;
            }
            const rmFile = (e.target as HTMLElement).closest("[data-remove-file]") as HTMLElement | null;
            if (rmFile) {
                e.preventDefault();
                e.stopPropagation();
                const idx = Number(rmFile.dataset.removeFile);
                if (!Number.isNaN(idx) && idx >= 0 && idx < this.pendingFiles.length) {
                    this.pendingFiles.splice(idx, 1);
                    this.renderPendingAttachments();
                    this.syncEmptyState();
                }
            }
        });

        // Paste files or images directly into the composer
        this.cardEl.addEventListener(
            "paste",
            (e: ClipboardEvent) => {
                const items = e.clipboardData?.items;
                if (!items) return;
                const pastedFiles: File[] = [];
                for (const item of Array.from(items)) {
                    if (item.kind === "file") {
                        const f = item.getAsFile();
                        if (f) pastedFiles.push(f);
                    }
                }
                if (pastedFiles.length > 0) {
                    e.preventDefault();
                    e.stopPropagation();
                    void this.addAttachedFiles(pastedFiles);
                }
            },
            true,
        );

        // Drag & drop any files or images onto the composer card
        this.cardEl.addEventListener("dragover", (e: DragEvent) => {
            if (e.dataTransfer?.types?.includes("Files")) {
                e.preventDefault();
                this.cardEl.classList.add("lh-composer-card--dragover");
            }
        });
        this.cardEl.addEventListener("dragleave", (e: DragEvent) => {
            if (!this.cardEl.contains(e.relatedTarget as Node)) {
                this.cardEl.classList.remove("lh-composer-card--dragover");
            }
        });
        this.cardEl.addEventListener("drop", (e: DragEvent) => {
            this.cardEl.classList.remove("lh-composer-card--dragover");
            const files = e.dataTransfer?.files;
            if (!files || files.length === 0) return;
            e.preventDefault();
            e.stopPropagation();
            void this.addAttachedFiles(files);
        });

        // Footer pill and icon actions
        this.cardEl.addEventListener("click", (e) => {
            const btn = (e.target as HTMLElement).closest("[data-composer-action]") as HTMLElement | null;
            if (!btn) return;
            e.preventDefault();
            e.stopPropagation();
            const act = btn.dataset.composerAction;
            if (act === "attach-file") {
                this.closeAllMenus();
                this.fileInputEl?.click();
            } else if (act === "toggle-scribble") {
                this.closeAllMenus();
                void this.toggleScribble();
            } else if (act === "toggle-scribble-expand") {
                this.closeAllMenus();
                this.toggleScribbleExpand();
            } else if (act === "toggle-mic") {
                this.closeAllMenus();
                void this.handleMicClick();
            } else if (act === "toggle-mode-menu") {
                this.toggleModeMenu();
            } else if (act === "toggle-mode") {
                this.closeAllMenus();
                this.opts.onToggleMode?.();
                this.refreshPills();
            } else if (act === "cycle-model") {
                this.toggleModelMenu();
            } else if (act === "toggle-mechanic") {
                this.closeAllMenus();
                this.opts.onToggleMechanic?.();
                this.refreshPills();
            } else if (act === "toggle-side-agent") {
                this.closeAllMenus();
                this.opts.onToggleSideAgent?.();
            }
        });

        // Click on the paper-plane Send / Stop icon button
        this.actionBtnEl.addEventListener("click", (e) => {
            e.preventDefault();
            if (this.busy || (this.stoppable && this.lastIsEmpty)) {
                this.opts.onStop();
            } else {
                void this.submit();
            }
        });

        // Freehand scribble pad iframe message bridge (scoped strictly to this composer's iframe)
        this.boundScribbleMessage = (event: MessageEvent) => {
            const iframe = this.scribbleIframe;
            if (!iframe || !iframe.contentWindow || event.source !== iframe.contentWindow) return;
            if (!event.data || typeof event.data !== "object") return;

            if (event.data.type === "perfect-freehand-ready") {
                if (this.scribbleState) {
                    iframe.contentWindow.postMessage(
                        { type: "perfect-freehand-init", state: this.scribbleState },
                        "*",
                    );
                }
            } else if (event.data.type === "perfect-freehand-save" && typeof event.data.state === "string") {
                this.scribbleState = event.data.state;
                if (this.scribbleState.length <= 4 || this.scribbleState === "[]") {
                    this.scribbleSnapshot = null;
                }
                this.syncScribbleControls();
                this.syncEmptyState();
            }
        };
        window.addEventListener("message", this.boundScribbleMessage);

        this.protyleHostEl.addEventListener("focusin", () => {
            this.syncBackgroundGridFromWorkspace();
        });

        this.protyleHostEl.addEventListener("input", () => {
            const wysiwygEl = this.getWysiwygElement();
            if (wysiwygEl && !wysiwygEl.querySelector("[data-node-id]")) {
                wysiwygEl.innerHTML = this.createEmptyParagraphHtml();
            }
            this.syncEmptyState();
        });

        this.mutationObserver = new MutationObserver(() => {
            this.syncEmptyState();
        });
        this.mutationObserver.observe(this.protyleHostEl, { childList: true, subtree: true, characterData: true });

        this.protyleHostEl.addEventListener(
            "keydown",
            (e: KeyboardEvent) => {
                if ((e as any)._lhSyntheticEnter) {
                    return;
                }
                if (e.isComposing || e.keyCode === 229) {
                    return;
                }
                if (e.key !== "Enter") {
                    return;
                }

                if (this.isHintPopupVisible()) {
                    return;
                }

                if (e.ctrlKey || e.metaKey) {
                    e.preventDefault();
                    e.stopPropagation();
                    this.submit();
                    return;
                }

                if (this.isSelectionInsideMultilineBlock()) {
                    return;
                }

                if (e.shiftKey) {
                    e.preventDefault();
                    e.stopPropagation();
                    const wysiwygEl = this.getWysiwygElement();
                    if (wysiwygEl) {
                        const syn = new KeyboardEvent("keydown", {
                            key: "Enter",
                            code: "Enter",
                            keyCode: 13,
                            which: 13,
                            bubbles: true,
                            cancelable: true,
                        });
                        (syn as any)._lhSyntheticEnter = true;
                        wysiwygEl.dispatchEvent(syn);
                    }
                    return;
                }

                e.preventDefault();
                e.stopPropagation();
                this.submit();
            },
            true,
        );
    }
}

export interface SiYuanMiniEditorOptions {
    app: App;
    placeholder?: string;
    initialText?: string;
    enableVoice?: boolean;
    extraActionsHtml?: string;
    getSttModelId?: () => string;
    onChange?: (markdown: string) => void;
    onSubmit?: () => void;
}

/**
 * Compact, reusable SiYuan Protyle (`lite: true`) textbox for Question Card
 * Thinking & Free-Text inputs — same native SiYuan block feel, workspace grid,
 * `[[` / `((` / `/` support, and optional inline monochrome Mic icon button.
 */
export class SiYuanMiniEditor {
    private container: HTMLElement;
    private opts: SiYuanMiniEditorOptions;
    private protyleInstance: Protyle | null = null;
    private wrapEl!: HTMLElement;
    private editorHostEl!: HTMLElement;
    private micBtnEl: HTMLButtonElement | null = null;
    private voiceBarEl: HTMLElement | null = null;
    private voiceCanvasEl: HTMLCanvasElement | null = null;
    private voiceStatusEl: HTMLElement | null = null;
    private liveVoiceTextNode: Text | null = null;
    private liveVoicePrefix = "";
    private observer: MutationObserver | null = null;

    constructor(container: HTMLElement, opts: SiYuanMiniEditorOptions) {
        this.container = container;
        this.opts = opts;
        this.mount();
    }

    public destroy(): void {
        this.observer?.disconnect();
        this.observer = null;
        try {
            this.protyleInstance?.destroy();
        } catch {
            // ignore
        }
        this.protyleInstance = null;
    }

    private newNodeId(): string {
        const win = window as any;
        if (win.Lute && typeof win.Lute.NewNodeID === "function") {
            return win.Lute.NewNodeID();
        }
        return `${Date.now()}-${Math.random().toString(36).slice(2, 9).padEnd(7, "a")}`;
    }

    private createParagraphHtml(text = ""): string {
        const id = this.newNodeId();
        return `<div data-node-id="${id}" data-type="NodeParagraph" class="p"><div contenteditable="true" spellcheck="false">${escapeHtml(text)}</div><div class="protyle-attr" contenteditable="false">\u200B</div></div>`;
    }

    private getWysiwygEl(): HTMLElement | null {
        return (
            (this.protyleInstance?.protyle?.wysiwyg?.element as HTMLElement | undefined) ??
            (this.editorHostEl?.querySelector(".protyle-wysiwyg") as HTMLElement | null)
        );
    }

    public getValue(): string {
        const wysiwyg = this.getWysiwygEl();
        if (!wysiwyg) return "";
        const clone = wysiwyg.cloneNode(true) as HTMLElement;
        clone.querySelectorAll(".protyle-attr, .protyle-action").forEach((el) => el.remove());
        const win = window as any;
        if (win.Lute && typeof win.Lute.New === "function") {
            try {
                const lute = win.Lute.New();
                const md = String(lute.BlockDOM2StdMd(clone.innerHTML) ?? "").trim();
                if (md) return md;
            } catch {
                // fallback
            }
        }
        return (clone.innerText ?? clone.textContent ?? "").replace(/\u200B/g, "").trim();
    }

    private syncEmpty(): void {
        const hasText = this.getValue().length > 0;
        this.editorHostEl.classList.toggle("lh-mini-protyle__editor--empty", !hasText);
    }

    private syncWorkspaceGrid(): void {
        try {
            const inner = Array.from(
                this.editorHostEl.querySelectorAll(".protyle, .protyle-content, .protyle-wysiwyg"),
            ) as HTMLElement[];
            for (const el of inner) {
                const cs = window.getComputedStyle(el);
                if (cs.backgroundImage && cs.backgroundImage !== "none") return;
            }
            const target = this.getWysiwygEl() ?? this.editorHostEl;
            const candidates = Array.from(
                document.querySelectorAll(
                    ".layout__center .protyle-wysiwyg, .layout__center .protyle-content, .layout__center .protyle",
                ),
            ) as HTMLElement[];
            for (const el of candidates) {
                if (this.wrapEl.contains(el)) continue;
                const cs = window.getComputedStyle(el);
                if (cs.backgroundImage && cs.backgroundImage !== "none") {
                    target.style.backgroundImage = cs.backgroundImage;
                    target.style.backgroundSize = cs.backgroundSize;
                    target.style.backgroundPosition = cs.backgroundPosition;
                    target.style.backgroundRepeat = cs.backgroundRepeat;
                    return;
                }
            }
        } catch {
            // ignore
        }
    }

    private mount(): void {
        this.wrapEl = document.createElement("div");
        this.wrapEl.className = "lh-mini-protyle";
        this.wrapEl.innerHTML = `
            <div class="lh-mini-protyle__row">
                <div class="lh-mini-protyle__editor" data-placeholder="${escapeHtml(this.opts.placeholder ?? "")}"></div>
                <div class="lh-mini-protyle__actions">
                    ${this.opts.extraActionsHtml ?? ""}
                    ${
                        this.opts.enableVoice
                            ? `<button type="button" class="lh-composer-icon-btn lh-mini-protyle__mic" title="Voice input (local)">${MIC_ICON_SVG}</button>`
                            : ""
                    }
                </div>
            </div>
            ${
                this.opts.enableVoice
                    ? `
                <div class="lh-voice-bar lh-voice-bar--question fn__none">
                    <canvas class="lh-voice-waveform"></canvas>
                    <span class="lh-voice-status">Listening...</span>
                </div>
            `
                    : ""
            }
        `;
        this.container.innerHTML = "";
        this.container.appendChild(this.wrapEl);

        this.editorHostEl = this.wrapEl.querySelector(".lh-mini-protyle__editor") as HTMLElement;
        this.micBtnEl = this.wrapEl.querySelector(".lh-mini-protyle__mic") as HTMLButtonElement | null;
        this.voiceBarEl = this.wrapEl.querySelector(".lh-voice-bar") as HTMLElement | null;
        this.voiceCanvasEl = this.wrapEl.querySelector(".lh-voice-waveform") as HTMLCanvasElement | null;
        this.voiceStatusEl = this.wrapEl.querySelector(".lh-voice-status") as HTMLElement | null;

        const rootId = this.newNodeId();
        const setupEditable = (p: Protyle) => {
            try {
                p.enable();
            } catch {
                // ignore
            }
            const raw = p.protyle;
            if (!raw) return;
            raw.disabled = false;
            if (!raw.block) {
                raw.block = { id: rootId, rootID: rootId, showAll: true, mode: 0, blockCount: 1, action: [] };
            }
            const w = raw.wysiwyg?.element;
            if (w) {
                w.setAttribute("contenteditable", "true");
                if (!w.querySelector("[data-node-id]")) {
                    w.innerHTML = this.createParagraphHtml(this.opts.initialText ?? "");
                } else if (this.opts.initialText && !this.getValue()) {
                    w.innerHTML = this.createParagraphHtml(this.opts.initialText);
                }
            }
            this.syncWorkspaceGrid();
            this.syncEmpty();
        };

        try {
            this.protyleInstance = new Protyle(this.opts.app, this.editorHostEl, {
                blockId: "",
                lite: true,
                mode: "wysiwyg",
                action: [],
                render: {
                    background: false,
                    title: false,
                    titleShowTop: false,
                    gutter: false,
                    scroll: false,
                    breadcrumb: false,
                    breadcrumbDocName: false,
                },
                after: (p) => setupEditable(p),
            });
            setupEditable(this.protyleInstance);
        } catch {
            this.editorHostEl.innerHTML = `<div class="protyle-wysiwyg">${this.createParagraphHtml(this.opts.initialText ?? "")}</div>`;
            this.syncEmpty();
        }

        const emitChange = () => {
            this.syncEmpty();
            this.opts.onChange?.(this.getValue());
        };
        this.editorHostEl.addEventListener("input", emitChange);
        this.editorHostEl.addEventListener("focusin", () => this.syncWorkspaceGrid());
        this.observer = new MutationObserver(emitChange);
        this.observer.observe(this.editorHostEl, { childList: true, subtree: true, characterData: true });

        this.editorHostEl.addEventListener(
            "keydown",
            (e: KeyboardEvent) => {
                if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                    e.preventDefault();
                    e.stopPropagation();
                    this.opts.onSubmit?.();
                }
            },
            true,
        );

        this.micBtnEl?.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            void this.handleMicClick();
        });
    }

    private updateLiveVoice(text: string): void {
        const clean = text.trim();
        if (!clean) return;
        const w = this.getWysiwygEl();
        if (!w) return;
        if (!this.liveVoiceTextNode || !w.contains(this.liveVoiceTextNode)) {
            const editables = w.querySelectorAll('[contenteditable="true"]');
            let target = (editables.length > 0 ? editables[editables.length - 1] : null) as HTMLElement | null;
            if (!target) {
                w.innerHTML = this.createParagraphHtml("");
                target = w.querySelector('[contenteditable="true"]') as HTMLElement | null;
            }
            if (!target) return;
            const existing = (target.textContent ?? "").replace(/\u200B/g, "");
            this.liveVoicePrefix = existing.length > 0 && !/\s$/.test(existing) ? " " : "";
            this.liveVoiceTextNode = document.createTextNode(`${this.liveVoicePrefix}${clean}`);
            target.appendChild(this.liveVoiceTextNode);
        } else {
            this.liveVoiceTextNode.data = `${this.liveVoicePrefix}${clean}`;
        }
        this.syncEmpty();
        this.opts.onChange?.(this.getValue());
    }

    private async handleMicClick(): Promise<void> {
        if (!this.micBtnEl || this.micBtnEl.classList.contains("lh-mic-btn--busy")) return;
        if (localStt.isRecording()) {
            this.micBtnEl.classList.remove("lh-mic-btn--recording");
            this.micBtnEl.classList.add("lh-mic-btn--busy");
            if (this.voiceStatusEl) this.voiceStatusEl.textContent = "Finishing...";
            try {
                await localStt.stopLiveSession();
            } catch (err: any) {
                showMessage(`Voice error: ${err?.message ?? String(err)}`, 4000, "error");
            } finally {
                this.liveVoiceTextNode = null;
                this.liveVoicePrefix = "";
                this.micBtnEl.classList.remove("lh-mic-btn--busy");
                this.micBtnEl.title = "Voice input (local)";
                this.voiceBarEl?.classList.add("fn__none");
            }
        } else {
            try {
                this.liveVoiceTextNode = null;
                this.liveVoicePrefix = "";
                this.voiceBarEl?.classList.remove("fn__none");
                if (this.voiceStatusEl) this.voiceStatusEl.textContent = "Loading Oído...";
                await localStt.startLiveSession({
                    modelId: this.opts.getSttModelId?.(),
                    canvas: this.voiceCanvasEl,
                    onPartial: (t) => this.updateLiveVoice(t),
                    onFinal: (t) => this.updateLiveVoice(t),
                    onStatus: (st) => {
                        if (st.message && this.voiceStatusEl) this.voiceStatusEl.textContent = st.message;
                    },
                    onError: (err) => showMessage(`Voice error: ${err.message}`, 4000, "error"),
                });
                this.micBtnEl.classList.add("lh-mic-btn--recording");
                this.micBtnEl.title = "Stop recording";
            } catch (err: any) {
                this.liveVoiceTextNode = null;
                this.voiceBarEl?.classList.add("fn__none");
                showMessage(`Voice error: ${err?.message ?? String(err)}`, 4000, "error");
            }
        }
    }
}
