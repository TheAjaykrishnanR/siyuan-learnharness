/**
 * Universal Mistake Database View — filterable, frequency-sorted exam blindspot tracker.
 *
 * Features:
 *   - Search across topic, cue, mistake, rule, and tags
 *   - Filter by status (`active`, `resolved`, `all`) and failure category
 *   - 1-click "Drill Mistakes" to launch a targeted Practice session
 *   - 1-click "Export to Note" to drop a clean Markdown review sheet into the active SiYuan note
 *   - Mark Resolved / Reopen, Jump to Source Chat, Practice Single Mistake, or Delete
 */

import { showMessage } from "siyuan";
import type { MistakeCategory, MistakeEntry, MistakeStatus } from "../core/contracts";
import { insertMarkdownAtCursor } from "../siyuan/client";
import type { SiYuanHarnessStores } from "../store/siyuan-store";
import { escapeHtml, renderInlineMarkdown } from "./markdown";

export interface MistakesViewCallbacks {
    onOpenChat: (chatId: string) => void;
    onPracticeMistakes: (entries: MistakeEntry[]) => void;
}

export const MISTAKE_CATEGORY_META: Record<MistakeCategory, { label: string; color: string; bg: string }> = {
    recall_gap: { label: "Recall Gap", color: "#a78bfa", bg: "rgba(167, 139, 250, 0.15)" },
    misapplied_law: { label: "Misapplied Law", color: "#f87171", bg: "rgba(248, 113, 113, 0.15)" },
    setup_geometry: { label: "Setup / Geometry", color: "#38bdf8", bg: "rgba(56, 189, 248, 0.15)" },
    concept_trap: { label: "Concept Trap", color: "#fbbf24", bg: "rgba(251, 191, 36, 0.15)" },
    algebra_careless: { label: "Algebra / Slip", color: "#fb923c", bg: "rgba(251, 146, 60, 0.15)" },
};

const ALL_CATEGORIES: MistakeCategory[] = [
    "recall_gap",
    "misapplied_law",
    "setup_geometry",
    "concept_trap",
    "algebra_careless",
];

function formatShortDate(iso: string): string {
    const ts = Date.parse(iso);
    if (Number.isNaN(ts)) return "";
    const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 60) return "Just now";
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin}m ago`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr}h ago`;
    const diffDay = Math.floor(diffHr / 24);
    if (diffDay < 30) return `${diffDay}d ago`;
    return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export class MistakesView {
    private container: HTMLElement;
    private stores: SiYuanHarnessStores;
    private callbacks: MistakesViewCallbacks;

    private searchQuery = "";
    private statusFilter: MistakeStatus | "all" = "active";
    private categoryFilter: MistakeCategory | "all" = "all";

    private searchInputEl!: HTMLInputElement;
    private listEl!: HTMLElement;
    private statsEl!: HTMLElement;
    private filtersEl!: HTMLElement;
    private drillBtnEl!: HTMLButtonElement;

    constructor(container: HTMLElement, stores: SiYuanHarnessStores, callbacks: MistakesViewCallbacks) {
        this.container = container;
        this.stores = stores;
        this.callbacks = callbacks;
        this.mount();
    }

    private mount(): void {
        this.container.innerHTML = `
            <div class="lh-mistakes-layout">
                <div class="lh-mistakes-toolbar">
                    <div class="lh-mistakes-search">
                        <svg class="lh-svg-icon" viewBox="0 0 24 24" width="13" height="13"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
                        <input type="text" class="lh-mistakes-search__input" placeholder="Search mistakes, topics, cues..." autocomplete="off" />
                        <span class="lh-mistakes-stats"></span>
                    </div>
                    <div class="lh-mistakes-actions">
                        <button type="button" class="lh-mistakes-btn lh-mistakes-btn--primary" data-mact="drill-top" title="Launch a Practice session targeting your top active mistakes">
                            Drill Top Mistakes
                        </button>
                        <button type="button" class="lh-mistakes-btn" data-mact="export-note" title="Insert active mistakes review sheet into your open SiYuan note">
                            ＋ Export to Note
                        </button>
                    </div>
                </div>
                <div class="lh-mistakes-filters"></div>
                <div class="lh-mistakes-list"></div>
            </div>
        `;

        this.searchInputEl = this.container.querySelector(".lh-mistakes-search__input") as HTMLInputElement;
        this.listEl = this.container.querySelector(".lh-mistakes-list") as HTMLElement;
        this.statsEl = this.container.querySelector(".lh-mistakes-stats") as HTMLElement;
        this.filtersEl = this.container.querySelector(".lh-mistakes-filters") as HTMLElement;
        this.drillBtnEl = this.container.querySelector('[data-mact="drill-top"]') as HTMLButtonElement;

        this.bindEvents();
        this.refresh();
    }

    private bindEvents(): void {
        this.searchInputEl.addEventListener("input", () => {
            this.searchQuery = this.searchInputEl.value;
            this.renderList();
        });

        this.container.addEventListener("click", (e) => {
            const target = (e.target as HTMLElement).closest("[data-mact]") as HTMLElement | null;
            if (!target) return;
            const act = target.dataset.mact;
            const id = target.dataset.mistakeId || "";

            if (act === "filter-status") {
                const st = target.dataset.status as MistakeStatus | "all";
                if (st) {
                    this.statusFilter = st;
                    this.refresh();
                }
            } else if (act === "filter-category") {
                const cat = target.dataset.category as MistakeCategory | "all";
                if (cat) {
                    this.categoryFilter = this.categoryFilter === cat && cat !== "all" ? "all" : cat;
                    this.refresh();
                }
            } else if (act === "drill-top") {
                const active = this.stores.mistakeStore.list({ status: "active" }).slice(0, 6);
                if (active.length === 0) {
                    showMessage("No active mistakes to drill yet.", 2200, "info");
                    return;
                }
                this.callbacks.onPracticeMistakes(active);
            } else if (act === "export-note") {
                this.exportToActiveNote();
            } else if (act === "toggle-status" && id) {
                const entry = this.stores.mistakeStore.get(id);
                if (!entry) return;
                this.stores.mistakeStore.setStatus(id, entry.status === "active" ? "resolved" : "active");
                this.refresh();
            } else if (act === "practice-one" && id) {
                const entry = this.stores.mistakeStore.get(id);
                if (entry) this.callbacks.onPracticeMistakes([entry]);
            } else if (act === "open-chat") {
                const chatId = target.dataset.chatId || "";
                if (chatId) this.callbacks.onOpenChat(chatId);
            } else if (act === "delete" && id) {
                this.stores.mistakeStore.delete(id);
                this.refresh();
            }
        });
    }

    public refresh(): void {
        const all = this.stores.mistakeStore.list({ status: "all" });
        const activeCount = all.filter((m) => m.status === "active").length;
        const resolvedCount = all.length - activeCount;

        this.statsEl.textContent = `${activeCount} active`;
        this.statsEl.title = `${activeCount} active · ${resolvedCount} resolved`;
        this.drillBtnEl.disabled = activeCount === 0;

        this.renderFilters(activeCount, resolvedCount, all.length);
        this.renderList();
    }

    private renderFilters(activeCount: number, resolvedCount: number, totalCount: number): void {
        const statusPills = [
            { id: "active", label: `Active (${activeCount})` },
            { id: "resolved", label: `Resolved (${resolvedCount})` },
            { id: "all", label: `All (${totalCount})` },
        ]
            .map(
                (s) =>
                    `<button type="button" class="lh-mfilter-pill ${
                        this.statusFilter === s.id ? "lh-mfilter-pill--active" : ""
                    }" data-mact="filter-status" data-status="${s.id}">${s.label}</button>`,
            )
            .join("");

        const catPills = ALL_CATEGORIES.map((c) => {
            const meta = MISTAKE_CATEGORY_META[c];
            const active = this.categoryFilter === c;
            return `<button type="button" class="lh-mfilter-pill lh-mfilter-pill--cat ${
                active ? "lh-mfilter-pill--active" : ""
            }" data-mact="filter-category" data-category="${c}">
                <span class="lh-mfilter-pill__dot" style="background:${meta.color}"></span>${meta.label}
            </button>`;
        }).join("");

        this.filtersEl.innerHTML = `
            <div class="lh-mistakes-filters__row">${statusPills}</div>
            <div class="lh-mistakes-filters__row">${catPills}</div>
        `;
    }

    private getFilteredEntries(): MistakeEntry[] {
        const list = this.stores.mistakeStore.list({
            status: this.statusFilter,
            category: this.categoryFilter,
        });
        const q = this.searchQuery.trim().toLowerCase();
        if (!q) return list;
        return list.filter((m) => {
            const hay = `${m.topic} ${m.tags.join(" ")} ${m.cue} ${m.mistake} ${m.rule}`.toLowerCase();
            return hay.includes(q);
        });
    }

    private renderList(): void {
        const items = this.getFilteredEntries();
        if (items.length === 0) {
            const hasAny = this.stores.mistakeStore.list({ status: "all" }).length > 0;
            this.listEl.innerHTML = `
                <div class="lh-mistakes-empty">
                    <div class="lh-mistakes-empty__title">${
                        hasAny ? "No mistakes match this filter" : "Mistake Database is empty"
                    }</div>
                    <div class="lh-mistakes-empty__desc">${
                        hasAny
                            ? "Try clearing your search or switching between Active and Resolved."
                            : "Across Problem, Assistant, Teach, and Practice modes, whenever you share an attempt, drawing, or recall miss, LearnHarness automatically tracks recurring traps here."
                    }</div>
                </div>
            `;
            return;
        }

        this.listEl.innerHTML = items
            .map((m) => {
                const meta = MISTAKE_CATEGORY_META[m.category] ?? MISTAKE_CATEGORY_META.recall_gap;
                const latestChatId = m.provenance[m.provenance.length - 1]?.chatId || "";
                const isResolved = m.status === "resolved";
                return `
                    <div class="lh-mistake-card ${isResolved ? "lh-mistake-card--resolved" : ""}">
                        <div class="lh-mistake-card__head">
                            <span class="lh-mistake-badge" style="color:${meta.color};background:${meta.bg};">${meta.label}</span>
                            <span class="lh-mistake-topic">${escapeHtml(m.topic)}</span>
                            <span class="lh-mistake-count ${m.count >= 2 ? "lh-mistake-count--repeat" : ""}" title="Encountered ${m.count} time${m.count === 1 ? "" : "s"}">×${m.count}</span>
                            <span class="lh-mistake-time">${escapeHtml(formatShortDate(m.lastSeenAt))}</span>
                        </div>
                        <div class="lh-mistake-card__rows">
                            ${
                                m.cue
                                    ? `<div class="lh-mistake-row"><span class="lh-mistake-row__k">Cue</span><span class="lh-mistake-row__v">${renderInlineMarkdown(m.cue)}</span></div>`
                                    : ""
                            }
                            ${
                                m.mistake
                                    ? `<div class="lh-mistake-row"><span class="lh-mistake-row__k">Trap</span><span class="lh-mistake-row__v">${renderInlineMarkdown(m.mistake)}</span></div>`
                                    : ""
                            }
                            ${
                                m.rule
                                    ? `<div class="lh-mistake-row lh-mistake-row--rule"><span class="lh-mistake-row__k">Rule</span><span class="lh-mistake-row__v">${renderInlineMarkdown(m.rule)}</span></div>`
                                    : ""
                            }
                        </div>
                        <div class="lh-mistake-card__foot">
                            <button type="button" class="lh-mistake-act" data-mact="practice-one" data-mistake-id="${escapeHtml(m.id)}" title="Practice this specific blindspot">Drill</button>
                            <button type="button" class="lh-mistake-act" data-mact="toggle-status" data-mistake-id="${escapeHtml(m.id)}">${isResolved ? "Reopen" : "Resolve"}</button>
                            ${
                                latestChatId
                                    ? `<button type="button" class="lh-mistake-act" data-mact="open-chat" data-chat-id="${escapeHtml(latestChatId)}">Source chat</button>`
                                    : ""
                            }
                            <button type="button" class="lh-mistake-act lh-mistake-act--danger" data-mact="delete" data-mistake-id="${escapeHtml(m.id)}" title="Delete entry">Delete</button>
                        </div>
                    </div>
                `;
            })
            .join("");
    }

    private exportToActiveNote(): void {
        const items = this.getFilteredEntries();
        if (items.length === 0) {
            showMessage("No mistakes in the current view to export.", 2200, "info");
            return;
        }
        const lines: string[] = [
            `## Mistake Review Sheet (${items.length} item${items.length === 1 ? "" : "s"})`,
            "",
        ];
        for (const m of items) {
            const meta = MISTAKE_CATEGORY_META[m.category] ?? MISTAKE_CATEGORY_META.recall_gap;
            lines.push(`- **[${meta.label} · ${m.topic}]** (×${m.count})`);
            if (m.cue) lines.push(`  - *Cue:* ${m.cue}`);
            if (m.mistake) lines.push(`  - *Trap:* ${m.mistake}`);
            if (m.rule) lines.push(`  - *Rule:* ${m.rule}`);
        }
        const res = insertMarkdownAtCursor(lines.join("\n"));
        if (res.ok) {
            showMessage(`Inserted ${items.length} mistake(s) into active SiYuan note.`, 2400, "info");
        } else {
            showMessage(res.reason || "Could not insert into active note.", 3000, "error");
        }
    }

    public destroy(): void {
        // Nothing external to unsubscribe; container is managed by SidebarView
    }
}
