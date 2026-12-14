import {
    getFrontend,
    openSetting,
    openTab,
    Plugin,
    Setting,
    showMessage,
} from "siyuan";
import { getSiyuanAiProviders } from "./agent/llm-client";
import { SessionRunner } from "./agent/session-runner";
import "./index.scss";
import { setLastActiveSiyuanDocId } from "./siyuan/client";
import { parseLearnHarnessDeepLink, SidebarView } from "./sidebar";
import { SiYuanHarnessStores } from "./store/siyuan-store";
import { escapeHtml } from "./ui/markdown";

const DOCK_TYPE = "learnharness_sidebar_dock";

const LEARNHARNESS_ICON_SVG = `<symbol id="iconLearnHarness" viewBox="0 0 24 24">
    <path d="M12 3L1 9l11 6 9-4.91V17h2V9M5 13.18v4L12 21l7-3.82v-4L12 17l-7-3.82Z"/>
</symbol>`;

export default class LearnHarnessPlugin extends Plugin {
    private isMobile = false;
    private stores!: SiYuanHarnessStores;
    private runner!: SessionRunner;
    private sidebarView?: SidebarView;

    private boundDocTreeMenu = this.onDocTreeMenu.bind(this);
    private boundEditorTitleMenu = this.onEditorTitleMenu.bind(this);
    private boundBlockIconMenu = this.onBlockIconMenu.bind(this);
    private boundPluginUrl = this.onPluginUrl.bind(this);
    private boundSyncStart = () => {
        void this.stores?.prepareForSync();
    };
    private boundSyncEnd = () => {
        void this.stores?.reconcileAfterSync();
    };
    private boundProtyleActive = (e: CustomEvent<any>) => {
        const rootId = e?.detail?.protyle?.block?.rootID;
        if (typeof rootId === "string" && rootId.trim()) {
            setLastActiveSiyuanDocId(rootId);
        }
    };

    private hoverLearnBtn?: HTMLButtonElement;
    private hoveredBlockEl: HTMLElement | null = null;
    private hoverRaf: number | null = null;
    private boundHoverMouseMove?: (e: MouseEvent) => void;
    private boundHoverScroll?: () => void;

    async onload() {
        const frontEnd = getFrontend();
        this.isMobile = frontEnd === "mobile" || frontEnd === "browser-mobile";

        this.addIcons(LEARNHARNESS_ICON_SVG);

        // 1. Initialize stores & session runner
        this.stores = new SiYuanHarnessStores(this);
        await this.stores.hydrate();
        this.runner = new SessionRunner({
            chatStore: this.stores.chatStore,
            graphStore: this.stores.graphStore,
            mistakeStore: this.stores.mistakeStore,
            settingsStore: this.stores.settingsStore,
        });

        // 2. Register the single unified Docked Chat View (designed for split-screen alongside SiYuan notes)
        this.addDock({
            config: {
                position: "RightTop",
                size: { width: 420, height: 0 },
                icon: "iconLearnHarness",
                title: "LearnHarness",
                hotkey: "⌥⇧L",
            },
            data: {},
            type: DOCK_TYPE,
            init: (dock) => {
                this.sidebarView = new SidebarView(
                    dock.element as HTMLElement,
                    this.stores,
                    this.runner,
                    {
                        app: this.app,
                        pluginName: this.name,
                        onOpenSettings: () => this.openSetting(),
                        onOpenSiyuanAiSettings: () => this.openSiyuanAiSettings(),
                        onOpenSiyuanDoc: (docId) => this.openSiyuanDocument(docId),
                        onPreviewSiyuanBlock: (blockId, targetEl) => this.previewSiyuanBlock(blockId, targetEl),
                    },
                );
            },
            destroy: () => {
                this.sidebarView?.destroy();
                this.sidebarView = undefined;
            },
        });

        // 3. Register Document Tree, Editor Title, Block Gutter, and Sync Lifecycle Events
        this.eventBus.on("open-menu-doctree", this.boundDocTreeMenu);
        this.eventBus.on("click-editortitleicon", this.boundEditorTitleMenu);
        this.eventBus.on("click-blockicon", this.boundBlockIconMenu);
        this.eventBus.on("open-siyuan-url-plugin", this.boundPluginUrl);
        this.eventBus.on("sync-start", this.boundSyncStart);
        this.eventBus.on("sync-end", this.boundSyncEnd);
        this.eventBus.on("switch-protyle", this.boundProtyleActive);
        this.eventBus.on("loaded-protyle-static", this.boundProtyleActive);

        // 4. Mount 1-click floating bulb button on hovered Protyle blocks
        this.mountBlockHoverButton();

        // 5. Build Settings Dialog
        this.buildSettingDialog();
    }

    onunload() {
        this.eventBus.off("open-menu-doctree", this.boundDocTreeMenu);
        this.eventBus.off("click-editortitleicon", this.boundEditorTitleMenu);
        this.eventBus.off("click-blockicon", this.boundBlockIconMenu);
        this.eventBus.off("open-siyuan-url-plugin", this.boundPluginUrl);
        this.eventBus.off("sync-start", this.boundSyncStart);
        this.eventBus.off("sync-end", this.boundSyncEnd);
        this.eventBus.off("switch-protyle", this.boundProtyleActive);
        this.eventBus.off("loaded-protyle-static", this.boundProtyleActive);
        this.unmountBlockHoverButton();
        this.sidebarView?.destroy();
        void this.stores.flushAll();
    }

    private onPluginUrl(e: CustomEvent<{ url?: string }>): void {
        const rawUrl = e?.detail?.url;
        if (typeof rawUrl !== "string" || !rawUrl.trim()) return;
        const anchor = parseLearnHarnessDeepLink(rawUrl, this.name);
        if (!anchor) return;

        void this.ensureSidebarOpen().then((view) => {
            if (view) {
                view.navigateToAnchor(anchor);
            } else {
                showMessage("Open the LearnHarness dock from the right sidebar first.", 3000, "info");
            }
        });
    }

    private async ensureSidebarOpen(): Promise<SidebarView | null> {
        const dockTypeFull = `${this.name}${DOCK_TYPE}`;
        const dockBtn = (
            document.querySelector(`.dock__item[data-type="${dockTypeFull}"]`) ??
            document.querySelector(`[data-type="${dockTypeFull}"]`)
        ) as HTMLElement | null;

        if (dockBtn && !dockBtn.classList.contains("dock__item--active")) {
            dockBtn.click();
        } else if (!this.sidebarView && dockBtn) {
            dockBtn.click();
        }

        if (this.sidebarView) return this.sidebarView;

        for (let i = 0; i < 20; i++) {
            await new Promise((r) => setTimeout(r, 30));
            if (this.sidebarView) return this.sidebarView;
        }
        return this.sidebarView ?? null;
    }

    private openSiyuanAiSettings(): void {
        try {
            this.setting?.dialog?.destroy();
        } catch {
            // ignore
        }
        try {
            const dialog = openSetting(this.app);
            const focusAiTab = (): boolean => {
                const root: ParentNode = dialog?.element ?? document;
                const aiTab = root.querySelector(
                    '.b3-tab-bar li[data-name="ai"], li[data-name="ai"]',
                ) as HTMLElement | null;
                if (aiTab) {
                    aiTab.click();
                    aiTab.scrollIntoView({ block: "nearest" });
                    return true;
                }
                return false;
            };
            if (!focusAiTab()) {
                requestAnimationFrame(() => {
                    if (!focusAiTab()) {
                        setTimeout(() => {
                            focusAiTab();
                        }, 80);
                    }
                });
            }
        } catch {
            showMessage("Open SiYuan Settings → AI to manage LLM providers and models.", 3500, "info");
        }
    }

    private openSiyuanDocument(docId: string): void {
        if (!docId) return;
        openTab({
            app: this.app,
            doc: {
                id: docId,
            },
        });
    }

    private previewSiyuanBlock(blockId: string, targetElement: HTMLElement): void {
        if (!blockId) return;
        try {
            this.addFloatLayer({
                refDefs: [{ refID: blockId }],
                targetElement,
                isBacklink: false,
            });
        } catch {
            // Ignore if float layer cannot be created
        }
    }

    private onDocTreeMenu(e: CustomEvent<any>): void {
        const elements: NodeListOf<HTMLElement> | undefined = e.detail?.elements;
        if (!elements || elements.length === 0) return;
        const firstEl = elements[0]!;
        const docId = firstEl.dataset.nodeId;
        if (!docId) return;

        e.detail.menu.addItem({
            icon: "iconLearnHarness",
            label: "Insert Note in LearnHarness Chat",
            click: () => {
                void this.ensureSidebarOpen().then((view) => {
                    if (view) {
                        void view.insertBlockIntoInput(docId);
                    } else {
                        showMessage("Open the LearnHarness dock from the right sidebar first.", 3000, "info");
                    }
                });
            },
        });

        e.detail.menu.addItem({
            icon: "iconLearnHarness",
            label: "Learn this Note in LearnHarness",
            click: () => {
                void this.ensureSidebarOpen().then((view) => {
                    if (view) {
                        void view.startSessionFromSiyuanNote(docId);
                    } else {
                        showMessage("Open the LearnHarness dock from the right sidebar first.", 3000, "info");
                    }
                });
            },
        });
    }

    private onEditorTitleMenu(e: CustomEvent<any>): void {
        const docId: string | undefined = e.detail?.data?.id;
        if (!docId) return;

        e.detail.menu.addItem({
            icon: "iconLearnHarness",
            label: "Insert Note in LearnHarness Chat",
            click: () => {
                void this.ensureSidebarOpen().then((view) => {
                    if (view) {
                        void view.insertBlockIntoInput(docId);
                    } else {
                        showMessage("Open the LearnHarness dock from the right sidebar first.", 3000, "info");
                    }
                });
            },
        });

        e.detail.menu.addItem({
            icon: "iconLearnHarness",
            label: "Learn this Note in LearnHarness",
            click: () => {
                void this.ensureSidebarOpen().then((view) => {
                    if (view) {
                        void view.startSessionFromSiyuanNote(docId);
                    } else {
                        showMessage("Open the LearnHarness dock from the right sidebar first.", 3000, "info");
                    }
                });
            },
        });
    }

    private collectSurroundingBlockIds(firstEl: HTMLElement, lastEl: HTMLElement): {
        aboveIds: string[];
        belowIds: string[];
    } {
        const aboveIds: string[] = [];
        let prev = firstEl.previousElementSibling as HTMLElement | null;
        while (prev && aboveIds.length < 2) {
            const id = prev.dataset?.nodeId;
            if (id) aboveIds.unshift(id);
            prev = prev.previousElementSibling as HTMLElement | null;
        }

        const belowIds: string[] = [];
        let next = lastEl.nextElementSibling as HTMLElement | null;
        while (next && belowIds.length < 2) {
            const id = next.dataset?.nodeId;
            if (id) belowIds.push(id);
            next = next.nextElementSibling as HTMLElement | null;
        }

        return { aboveIds, belowIds };
    }

    private mountBlockHoverButton(): void {
        if (this.isMobile || typeof document === "undefined") return;

        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "lh-protyle-hover-btn fn__none";
        btn.title = "Learn this block with LearnHarness";
        btn.setAttribute("aria-label", "Learn this block with LearnHarness");
        btn.innerHTML = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18h6"/><path d="M10 22h4"/><path d="M12 2a7 7 0 0 0-4 12.7c.6.5 1 1.3 1 2.1V18h6v-1.2c0-.8.4-1.6 1-2.1A7 7 0 0 0 12 2z"/></svg>`;

        btn.addEventListener("mousedown", (e) => {
            e.preventDefault();
            e.stopPropagation();
        });

        btn.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            const blockEl = this.hoveredBlockEl;
            const blockId = blockEl?.dataset?.nodeId;
            if (!blockEl || !blockId) return;
            const { aboveIds, belowIds } = this.collectSurroundingBlockIds(blockEl, blockEl);
            this.hideBlockHoverButton();
            void this.ensureSidebarOpen().then((view) => {
                if (!view) {
                    showMessage("Open the LearnHarness dock from the right sidebar first.", 3000, "info");
                    return;
                }
                void view.startSessionFromSiyuanBlocks({
                    blockIds: [blockId],
                    aboveIds,
                    belowIds,
                });
            });
        });

        document.body.appendChild(btn);
        this.hoverLearnBtn = btn;

        this.boundHoverMouseMove = (e: MouseEvent) => {
            if (this.hoverRaf !== null) return;
            const target = e.target as HTMLElement | null;
            this.hoverRaf = requestAnimationFrame(() => {
                this.hoverRaf = null;
                this.updateBlockHoverButton(target);
            });
        };

        this.boundHoverScroll = () => {
            this.hideBlockHoverButton();
        };

        document.addEventListener("mousemove", this.boundHoverMouseMove, { passive: true });
        document.addEventListener("scroll", this.boundHoverScroll, { capture: true, passive: true });
    }

    private unmountBlockHoverButton(): void {
        if (this.hoverRaf !== null) {
            cancelAnimationFrame(this.hoverRaf);
            this.hoverRaf = null;
        }
        if (this.boundHoverMouseMove) {
            document.removeEventListener("mousemove", this.boundHoverMouseMove);
            this.boundHoverMouseMove = undefined;
        }
        if (this.boundHoverScroll) {
            document.removeEventListener("scroll", this.boundHoverScroll, true);
            this.boundHoverScroll = undefined;
        }
        this.hoverLearnBtn?.remove();
        this.hoverLearnBtn = undefined;
        this.hoveredBlockEl = null;
    }

    private hideBlockHoverButton(): void {
        this.hoveredBlockEl = null;
        this.hoverLearnBtn?.classList.add("fn__none");
    }

    private updateBlockHoverButton(target: HTMLElement | null): void {
        const btn = this.hoverLearnBtn;
        if (!btn || !target) {
            this.hideBlockHoverButton();
            return;
        }
        if (btn.contains(target)) {
            return;
        }
        if (target.closest(".lh-dock-chat, .lh-composer-card, .b3-dialog, .b3-menu")) {
            this.hideBlockHoverButton();
            return;
        }

        const blockEl = target.closest(".protyle-wysiwyg [data-node-id]") as HTMLElement | null;
        if (!blockEl) {
            this.hideBlockHoverButton();
            return;
        }

        const protyleContent = blockEl.closest(".protyle-content") as HTMLElement | null;
        if (!protyleContent || protyleContent.closest(".lh-dock-chat")) {
            this.hideBlockHoverButton();
            return;
        }

        const rect = blockEl.getBoundingClientRect();
        const clipRect = protyleContent.getBoundingClientRect();
        if (rect.width < 20 || rect.height < 14 || rect.bottom < clipRect.top || rect.top > clipRect.bottom) {
            this.hideBlockHoverButton();
            return;
        }

        this.hoveredBlockEl = blockEl;
        const btnSize = 24;
        const top = Math.max(clipRect.top + 4, Math.min(rect.top + 2, clipRect.bottom - btnSize - 4));
        const left = Math.min(rect.right - btnSize - 2, clipRect.right - btnSize - 6);

        btn.style.top = `${Math.round(top)}px`;
        btn.style.left = `${Math.round(left)}px`;
        btn.classList.remove("fn__none");
    }

    private onBlockIconMenu(e: CustomEvent<any>): void {
        const blockElements: HTMLElement[] | undefined = e.detail?.blockElements;
        if (!Array.isArray(blockElements) || blockElements.length === 0) return;

        const validEls = blockElements.filter((el) => Boolean(el?.dataset?.nodeId));
        if (validEls.length === 0) return;

        const blockIds = validEls.map((el) => el.dataset.nodeId!).filter(Boolean);
        const firstEl = validEls[0]!;
        const lastEl = validEls[validEls.length - 1]!;
        const { aboveIds, belowIds } = this.collectSurroundingBlockIds(firstEl, lastEl);

        e.detail.menu.addItem({
            icon: "iconLearnHarness",
            label: "Learn with LearnHarness",
            click: () => {
                void this.ensureSidebarOpen().then((view) => {
                    if (view) {
                        void view.startSessionFromSiyuanBlocks({
                            blockIds,
                            aboveIds,
                            belowIds,
                        });
                    } else {
                        showMessage("Open the LearnHarness dock from the right sidebar first.", 3000, "info");
                    }
                });
            },
        });

        e.detail.menu.addItem({
            icon: "iconLearnHarness",
            label: "Insert Block in LearnHarness Chat",
            click: () => {
                void this.ensureSidebarOpen().then((view) => {
                    if (view) {
                        void view.insertBlockIntoInput(blockIds[0]!);
                    } else {
                        showMessage("Open the LearnHarness dock from the right sidebar first.", 3000, "info");
                    }
                });
            },
        });
    }

    private buildSettingDialog(): void {
        let quizzingMechanic: "quiz" | "explain" = "quiz";
        let proactiveSiyuanNoteSearch = true;
        let autoExtractGraph = true;
        let teachInManglish = false;
        let sttModel = "oido_v2a";

        const container = document.createElement("div");
        container.className = "lh-settings-view";

        const syncFromStore = () => {
            const current = this.stores.settingsStore.get();
            quizzingMechanic = current.quizzingMechanic || "quiz";
            proactiveSiyuanNoteSearch = current.proactiveSiyuanNoteSearch;
            autoExtractGraph = current.autoExtractGraph;
            teachInManglish = Boolean(current.teachInManglish);
            sttModel = current.sttModel === "oido_v2b" ? "oido_v2b" : "oido_v2a";
        };

        const renderView = () => {
            const providers = getSiyuanAiProviders();
            const totalModels = providers.reduce((sum, p) => sum + p.models.length, 0);
            const providerSummary =
                providers.length > 0
                    ? `Using ${providers.length} provider${providers.length === 1 ? "" : "s"} (${totalModels} model${totalModels === 1 ? "" : "s"}) from SiYuan Settings → AI.`
                    : "No enabled AI providers found in SiYuan Settings → AI yet.";

            container.innerHTML = `
                <div class="lh-pref-card">
                    <div class="lh-pref-row">
                        <div class="lh-pref-row__info">
                            <div class="lh-pref-row__title">AI Providers & Models</div>
                            <div class="lh-pref-row__desc">${escapeHtml(providerSummary)} Switch models directly from the chat composer.</div>
                        </div>
                        <button type="button" class="b3-button b3-button--outline" data-action="open-siyuan-ai">SiYuan AI Settings</button>
                    </div>

                    <div class="lh-pref-row">
                        <div class="lh-pref-row__info">
                            <div class="lh-pref-row__title">Quizzing Mechanic</div>
                            <div class="lh-pref-row__desc">Choose between Multiple Choice options (probe & quiz) or testing free recall in your own words (recall & explain).</div>
                        </div>
                        <select class="b3-select fn__size160" id="lh-pref-mechanic">
                            <option value="quiz" ${quizzingMechanic === "quiz" ? "selected" : ""}>Multiple Choice</option>
                            <option value="explain" ${quizzingMechanic === "explain" ? "selected" : ""}>Free Recall</option>
                        </select>
                    </div>

                    <div class="lh-pref-row">
                        <div class="lh-pref-row__info">
                            <div class="lh-pref-row__title">Proactive Note Personalization</div>
                            <div class="lh-pref-row__desc">Automatically search your existing SiYuan notes on a topic (read-only) so Prober and Teacher know what you already know.</div>
                        </div>
                        <input type="checkbox" class="b3-switch" id="lh-pref-proactive" ${
                            proactiveSiyuanNoteSearch ? "checked" : ""
                        } />
                    </div>

                    <div class="lh-pref-row">
                        <div class="lh-pref-row__info">
                            <div class="lh-pref-row__title">Knowledge Graph Auto-Extraction</div>
                            <div class="lh-pref-row__desc">Automatically extract propositions & reasoning chains from teaching steps into your local Knowledge Graph.</div>
                        </div>
                        <input type="checkbox" class="b3-switch" id="lh-pref-extract" ${
                            autoExtractGraph ? "checked" : ""
                        } />
                    </div>

                    <div class="lh-pref-row">
                        <div class="lh-pref-row__info">
                            <div class="lh-pref-row__title">Reply in Manglish (All Modes)</div>
                            <div class="lh-pref-row__desc">Respond in conversational Malayalam written strictly in English letters (never Malayalam Unicode script) across Auto, Assistant, Teach, Practice, Side Agent, and side-notes.</div>
                        </div>
                        <input type="checkbox" class="b3-switch" id="lh-pref-manglish" ${
                            teachInManglish ? "checked" : ""
                        } />
                    </div>

                    <div class="lh-pref-row">
                        <div class="lh-pref-row__info">
                            <div class="lh-pref-row__title">Local Voice Model (Oído WASM)</div>
                            <div class="lh-pref-row__desc">Bundled 100% offline streaming Conformer-CTC model from lokutor-ai/oido (no download required).</div>
                        </div>
                        <select class="b3-select fn__size160" id="lh-pref-stt">
                            <option value="oido_v2a" ${sttModel !== "oido_v2b" ? "selected" : ""}>Oído v2a (Accurate)</option>
                            <option value="oido_v2b" ${sttModel === "oido_v2b" ? "selected" : ""}>Oído v2b (Lowest Latency)</option>
                        </select>
                    </div>
                </div>
            `;
        };

        const syncAndSave = () => {
            const mech = container.querySelector("#lh-pref-mechanic") as HTMLSelectElement | null;
            if (mech) quizzingMechanic = mech.value === "explain" ? "explain" : "quiz";
            const pro = container.querySelector("#lh-pref-proactive") as HTMLInputElement | null;
            if (pro) proactiveSiyuanNoteSearch = pro.checked;
            const ext = container.querySelector("#lh-pref-extract") as HTMLInputElement | null;
            if (ext) autoExtractGraph = ext.checked;
            const mg = container.querySelector("#lh-pref-manglish") as HTMLInputElement | null;
            if (mg) teachInManglish = mg.checked;
            const sttSel = container.querySelector("#lh-pref-stt") as HTMLSelectElement | null;
            if (sttSel) sttModel = sttSel.value;

            this.stores.settingsStore.save({
                quizzingMechanic,
                proactiveSiyuanNoteSearch,
                autoExtractGraph,
                teachInManglish,
                sttModel,
            });
        };

        container.addEventListener("change", () => syncAndSave());
        container.addEventListener("click", (e) => {
            const btn = (e.target as HTMLElement).closest("button") as HTMLButtonElement | null;
            if (!btn) return;
            if (btn.dataset.action === "open-siyuan-ai") {
                this.openSiyuanAiSettings();
            }
        });

        this.setting = new Setting({
            width: "600px",
            height: "460px",
        });

        this.setting.addItem({
            title: "",
            direction: "column",
            createActionElement: () => {
                syncFromStore();
                renderView();
                return container;
            },
        });
    }
}
