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
import { SidebarView } from "./sidebar";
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

        // 3. Register Document Tree & Editor Title Context Menus
        this.eventBus.on("open-menu-doctree", this.boundDocTreeMenu);
        this.eventBus.on("click-editortitleicon", this.boundEditorTitleMenu);

        // 4. Build Settings Dialog
        this.buildSettingDialog();
    }

    onunload() {
        this.eventBus.off("open-menu-doctree", this.boundDocTreeMenu);
        this.eventBus.off("click-editortitleicon", this.boundEditorTitleMenu);
        this.sidebarView?.destroy();
        void this.stores.flushAll();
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
                if (this.sidebarView) {
                    void this.sidebarView.insertBlockIntoInput(docId);
                } else {
                    showMessage("Open the LearnHarness dock from the right sidebar first.", 3000, "info");
                }
            },
        });

        e.detail.menu.addItem({
            icon: "iconLearnHarness",
            label: "Learn this Note in LearnHarness",
            click: () => {
                if (this.sidebarView) {
                    void this.sidebarView.startSessionFromSiyuanNote(docId);
                } else {
                    showMessage("Open the LearnHarness dock from the right sidebar first.", 3000, "info");
                }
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
                if (this.sidebarView) {
                    void this.sidebarView.insertBlockIntoInput(docId);
                } else {
                    showMessage("Open the LearnHarness dock from the right sidebar first.", 3000, "info");
                }
            },
        });

        e.detail.menu.addItem({
            icon: "iconLearnHarness",
            label: "Learn this Note in LearnHarness",
            click: () => {
                if (this.sidebarView) {
                    void this.sidebarView.startSessionFromSiyuanNote(docId);
                } else {
                    showMessage("Open the LearnHarness dock from the right sidebar first.", 3000, "info");
                }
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
                            <div class="lh-pref-row__title">Teach in Manglish</div>
                            <div class="lh-pref-row__desc">Explain concepts, quizzes, and side-notes in conversational Malayalam written in English letters (keeping technical terms and math in English).</div>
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
