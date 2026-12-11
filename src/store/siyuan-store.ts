/**
 * SiYuan Plugin Storage Adapters implementing ChatStore, GraphStore, and SettingsStore.
 *
 * Sync-safe storage layout under `/data/storage/petal/<plugin-name>/`:
 *   - `chats/<chatId>.json`              One isolated file per chat session (no cross-chat clobbering on sync)
 *   - `learnharness-graph.json`          Knowledge graph ledgers, reconciled with union-merge on sync
 *   - `learnharness-settings.json`       Plugin settings
 *   - `learnharness-chats.legacy-backup.json`  Preserved backup after automatic one-time migration
 *
 * Uses SiYuan's kernel file APIs directly (`/api/file/readDir`, `/api/file/getFile`,
 * `/api/file/putFile`, `/api/file/removeFile`, `/api/file/renameFile`) to bypass
 * `plugin.loadData()`'s stale session cache, and reconciles cleanly on `sync-start` / `sync-end`.
 */

import { fetchSyncPost, type Plugin } from "siyuan";
import {
    effectiveChatMode,
    type ChatKind,
    type ChatRecord,
    ChatSettings,
    ChatSummary,
    CoverageEntry,
    GraphChain,
    GraphNode,
    LhMessage,
    MistakeCategory,
    MistakeEntry,
    MistakeStatus,
    NotesSource,
    PlanTree,
    Position,
    ProvenancePoint,
    SessionCheckpoint,
    SideNoteEntry,
    SideNoteThread,
} from "../core/contracts";
import { activeProblemOf, danglingQuestionOf, phaseAt3Lh } from "../core/messages";
import {
    DEFAULT_PLUGIN_SETTINGS,
    type ChatStore,
    type GraphStore,
    type LogMistakeInput,
    type LogMistakeResult,
    type MistakeStore,
    type PluginSettings,
    type SettingsStore,
} from "../core/ports";
import { randomHex } from "../core/schema";
import { deriveView, getGraph, birthSessionPartition, attachImpToCommunities, MIN_CLUSTER_SIZE } from "../core/graph";
import { incrementalLayout } from "../core/layout";

const STORAGE_CHATS_LEGACY = "learnharness-chats.json";
const STORAGE_CHATS_LEGACY_BACKUP = "learnharness-chats.legacy-backup.json";
const STORAGE_CHATS_DIR = "chats";
const STORAGE_GRAPH = "learnharness-graph.json";
const STORAGE_MISTAKES = "learnharness-mistakes.json";
const STORAGE_SETTINGS = "learnharness-settings.json";

const DEFAULT_CHAT_TITLES = new Set([
    "New Chat",
    "New Learning Session",
    "New Practice Session",
]);

interface PersistedGraphState {
    nodes: GraphNode[];
    chains: GraphChain[];
    sessions: SessionCheckpoint[];
    coverage: CoverageEntry[];
    sources: NotesSource[];
    positions: Record<string, Position>;
}

interface DirEntry {
    name: string;
    isDir: boolean;
    updated?: number;
}

export type StoreChangeScope = "chats" | "graph" | "mistakes" | "settings" | "all";

export interface StoreChangeEvent {
    scope: StoreChangeScope;
    chatId?: string;
}

function sanitizeFileSegment(id: string): string {
    return id.replace(/[^a-zA-Z0-9._-]/g, "_");
}

function isCustomTitle(title: string | undefined): boolean {
    const trimmed = title?.trim() ?? "";
    return trimmed.length > 0 && !DEFAULT_CHAT_TITLES.has(trimmed);
}

function messageSignatureLength(msg: LhMessage): number {
    try {
        return JSON.stringify(msg).length;
    } catch {
        return 0;
    }
}

function mergeMessages(primary: readonly LhMessage[], secondary: readonly LhMessage[]): LhMessage[] {
    const byId = new Map<string, LhMessage>();
    const order: string[] = [];

    for (const m of primary) {
        if (!m || typeof m.id !== "string") continue;
        byId.set(m.id, structuredClone(m));
        order.push(m.id);
    }

    const extras: LhMessage[] = [];
    for (const m of secondary) {
        if (!m || typeof m.id !== "string") continue;
        const existing = byId.get(m.id);
        if (!existing) {
            const copy = structuredClone(m);
            byId.set(m.id, copy);
            extras.push(copy);
        } else if (messageSignatureLength(m) > messageSignatureLength(existing)) {
            byId.set(m.id, structuredClone(m));
        }
    }

    const result: LhMessage[] = order.map((id) => byId.get(id)!).filter(Boolean);
    if (extras.length === 0) return result;

    // Insert any messages that only existed on the other device in timestamp order
    for (const extra of extras) {
        const ts = typeof extra.timestamp === "number" ? extra.timestamp : Number.MAX_SAFE_INTEGER;
        let insertAt = result.length;
        for (let i = 0; i < result.length; i++) {
            const curTs = typeof result[i]!.timestamp === "number" ? result[i]!.timestamp : 0;
            if (ts < curTs) {
                insertAt = i;
                break;
            }
        }
        result.splice(insertAt, 0, extra);
    }
    return result;
}

function mergeSideNotes(
    a: readonly SideNoteThread[] | undefined,
    b: readonly SideNoteThread[] | undefined,
): SideNoteThread[] | undefined {
    if (!a?.length && !b?.length) return undefined;
    const byId = new Map<string, SideNoteThread>();
    for (const list of [a ?? [], b ?? []]) {
        for (const t of list) {
            if (!t || typeof t.id !== "string") continue;
            const prev = byId.get(t.id);
            if (!prev) {
                byId.set(t.id, structuredClone(t));
            } else {
                const seen = new Set(prev.entries.map((e) => `${e.role}:${e.timestamp}:${e.text}`));
                const mergedEntries: SideNoteEntry[] = prev.entries.map((e) => ({ ...e }));
                for (const e of t.entries ?? []) {
                    const key = `${e.role}:${e.timestamp}:${e.text}`;
                    if (!seen.has(key)) {
                        seen.add(key);
                        mergedEntries.push({ ...e });
                    }
                }
                mergedEntries.sort((x, y) => (x.timestamp ?? 0) - (y.timestamp ?? 0));
                byId.set(t.id, {
                    ...prev,
                    entries: mergedEntries,
                    collapsed: prev.collapsed ?? t.collapsed,
                });
            }
        }
    }
    return Array.from(byId.values()).sort((x, y) => (x.createdAt ?? 0) - (y.createdAt ?? 0));
}

function mergeChatRecords(local: ChatRecord, remote: ChatRecord): ChatRecord {
    const localNewer = (local.updatedAt || "").localeCompare(remote.updatedAt || "") >= 0;
    const newer = localNewer ? local : remote;
    const older = localNewer ? remote : local;

    // Prefer the side with more messages as primary order, then union-merge any missing messages
    const primaryMsgs = local.messages.length >= remote.messages.length ? local.messages : remote.messages;
    const secondaryMsgs = local.messages.length >= remote.messages.length ? remote.messages : local.messages;
    const messages = mergeMessages(primaryMsgs, secondaryMsgs);

    const localTreeVer = local.tree?.version ?? -1;
    const remoteTreeVer = remote.tree?.version ?? -1;
    const tree =
        localTreeVer >= remoteTreeVer
            ? (local.tree ? structuredClone(local.tree) : remote.tree ? structuredClone(remote.tree) : undefined)
            : (remote.tree ? structuredClone(remote.tree) : local.tree ? structuredClone(local.tree) : undefined);

    let title = newer.title;
    if (!isCustomTitle(newer.title) && isCustomTitle(older.title)) {
        title = older.title;
    }

    const createdAt =
        local.createdAt && remote.createdAt
            ? (local.createdAt.localeCompare(remote.createdAt) <= 0 ? local.createdAt : remote.createdAt)
            : (local.createdAt || remote.createdAt || new Date().toISOString());

    const updatedAt =
        local.updatedAt && remote.updatedAt
            ? (local.updatedAt.localeCompare(remote.updatedAt) >= 0 ? local.updatedAt : remote.updatedAt)
            : (local.updatedAt || remote.updatedAt || new Date().toISOString());

    const sideNotes = mergeSideNotes(local.sideNotes, remote.sideNotes);

    return {
        id: local.id,
        title,
        createdAt,
        updatedAt,
        messages,
        ...(sideNotes ? { sideNotes } : {}),
        kind: newer.kind ?? older.kind ?? (messages.length > 0 ? "teach" : "auto"),
        ...(newer.resolvedMode ?? older.resolvedMode
            ? { resolvedMode: newer.resolvedMode ?? older.resolvedMode }
            : {}),
        ...(tree ? { tree } : {}),
        ...(newer.settings ?? older.settings ? { settings: structuredClone(newer.settings ?? older.settings) } : {}),
        ...(newer.linkedDocId ?? older.linkedDocId ? { linkedDocId: newer.linkedDocId ?? older.linkedDocId } : {}),
        ...(newer.linkedDocTitle ?? older.linkedDocTitle
            ? { linkedDocTitle: newer.linkedDocTitle ?? older.linkedDocTitle }
            : {}),
        version: 1,
    };
}

function dedupeStrings(a?: readonly string[], b?: readonly string[]): string[] | undefined {
    if (!a?.length && !b?.length) return undefined;
    return Array.from(new Set([...(a ?? []), ...(b ?? [])]));
}

function dedupeProvenance(a: readonly ProvenancePoint[], b: readonly ProvenancePoint[]): ProvenancePoint[] {
    const seen = new Set<string>();
    const out: ProvenancePoint[] = [];
    for (const p of [...a, ...b]) {
        if (!p) continue;
        const key = `${p.chatId}::${p.messageId}`;
        if (!seen.has(key)) {
            seen.add(key);
            out.push({ chatId: p.chatId, messageId: p.messageId });
        }
    }
    return out;
}

function normalizeGraphState(raw: Partial<PersistedGraphState> | null | undefined): PersistedGraphState {
    return {
        nodes: Array.isArray(raw?.nodes) ? raw.nodes : [],
        chains: Array.isArray(raw?.chains) ? raw.chains : [],
        sessions: Array.isArray(raw?.sessions) ? raw.sessions : [],
        coverage: Array.isArray(raw?.coverage) ? raw.coverage : [],
        sources: Array.isArray(raw?.sources) ? raw.sources : [],
        positions: raw?.positions && typeof raw.positions === "object" ? { ...raw.positions } : {},
    };
}

function mergeGraphStates(
    local: PersistedGraphState,
    disk: PersistedGraphState,
    deletedNodeIds: ReadonlySet<string>,
): PersistedGraphState {
    const nodeMap = new Map<string, GraphNode>();
    for (const src of [disk.nodes, local.nodes]) {
        for (const n of src) {
            if (!n || typeof n.id !== "string" || deletedNodeIds.has(n.id)) continue;
            const prev = nodeMap.get(n.id);
            if (!prev) {
                nodeMap.set(n.id, structuredClone(n));
            } else {
                nodeMap.set(n.id, {
                    ...prev,
                    ...n,
                    aliases: Array.from(new Set([...(prev.aliases ?? []), ...(n.aliases ?? [])])),
                    provenance: dedupeProvenance(prev.provenance ?? [], n.provenance ?? []),
                    mentalFramings: dedupeStrings(prev.mentalFramings, n.mentalFramings),
                    misconceptions: dedupeStrings(prev.misconceptions, n.misconceptions),
                    fragilityNotes: dedupeStrings(prev.fragilityNotes, n.fragilityNotes),
                });
            }
        }
    }

    const chainMap = new Map<string, GraphChain>();
    for (const src of [disk.chains, local.chains]) {
        for (const c of src) {
            if (!c || typeof c.id !== "string") continue;
            if (deletedNodeIds.has(c.conclusion) || c.premises.some((p) => deletedNodeIds.has(p))) continue;
            const prev = chainMap.get(c.id);
            if (!prev) {
                chainMap.set(c.id, structuredClone(c));
            } else {
                chainMap.set(c.id, {
                    ...prev,
                    ...c,
                    provenance: dedupeProvenance(prev.provenance ?? [], c.provenance ?? []),
                });
            }
        }
    }

    const sessionMap = new Map<string, SessionCheckpoint>();
    for (const src of [disk.sessions, local.sessions]) {
        for (const s of src) {
            if (!s || typeof s.chatId !== "string") continue;
            const prev = sessionMap.get(s.chatId);
            if (!prev || (s.foldedAt || "").localeCompare(prev.foldedAt || "") >= 0) {
                sessionMap.set(s.chatId, { ...s });
            }
        }
    }

    const coverageMap = new Map<string, CoverageEntry>();
    for (const src of [disk.coverage, local.coverage]) {
        for (const c of src) {
            if (!c || typeof c.chatId !== "string" || typeof c.fp !== "string") continue;
            const key = `${c.chatId}::${c.fp}`;
            const prev = coverageMap.get(key);
            if (!prev || (c.foldedAt || "").localeCompare(prev.foldedAt || "") >= 0) {
                coverageMap.set(key, { ...c });
            }
        }
    }

    const sourceMap = new Map<string, NotesSource>();
    for (const src of [disk.sources, local.sources]) {
        for (const s of src) {
            if (!s || typeof s.id !== "string") continue;
            const prev = sourceMap.get(s.id);
            if (!prev || (s.importedAt || "").localeCompare(prev.importedAt || "") >= 0) {
                sourceMap.set(s.id, { ...s });
            }
        }
    }

    const positions: Record<string, Position> = { ...disk.positions, ...local.positions };
    for (const delId of deletedNodeIds) {
        delete positions[delId];
    }

    return {
        nodes: Array.from(nodeMap.values()),
        chains: Array.from(chainMap.values()),
        sessions: Array.from(sessionMap.values()),
        coverage: Array.from(coverageMap.values()),
        sources: Array.from(sourceMap.values()),
        positions,
    };
}

function graphStateSignature(g: PersistedGraphState): string {
    const latestSession = g.sessions.reduce((acc, s) => (s.foldedAt > acc ? s.foldedAt : acc), "");
    const latestCov = g.coverage.reduce((acc, c) => (c.foldedAt > acc ? c.foldedAt : acc), "");
    return [
        g.nodes.length,
        g.chains.length,
        g.sessions.length,
        g.coverage.length,
        g.sources.length,
        Object.keys(g.positions).length,
        latestSession,
        latestCov,
    ].join("|");
}

function chatEqual(a: ChatRecord, b: ChatRecord): boolean {
    if (
        a.id !== b.id ||
        a.title !== b.title ||
        a.updatedAt !== b.updatedAt ||
        a.messages.length !== b.messages.length ||
        (a.tree?.version ?? -1) !== (b.tree?.version ?? -1) ||
        (a.sideNotes?.length ?? 0) !== (b.sideNotes?.length ?? 0)
    ) {
        return false;
    }
    try {
        return JSON.stringify(a) === JSON.stringify(b);
    } catch {
        return false;
    }
}

function normalizeTokenSet(text: string): Set<string> {
    return new Set(
        text
            .toLowerCase()
            .replace(/[^a-z0-9\s]/g, " ")
            .split(/\s+/)
            .filter((t) => t.length >= 3),
    );
}

function tokenOverlapRatio(a: Set<string>, b: Set<string>): number {
    if (a.size === 0 || b.size === 0) return 0;
    let hits = 0;
    for (const t of a) if (b.has(t)) hits++;
    return hits / Math.min(a.size, b.size);
}

function normalizeMistakeList(raw: unknown): MistakeEntry[] {
    if (!Array.isArray(raw)) return [];
    const validCats = new Set<MistakeCategory>([
        "recall_gap",
        "misapplied_law",
        "setup_geometry",
        "concept_trap",
        "algebra_careless",
    ]);
    const out: MistakeEntry[] = [];
    for (const item of raw) {
        if (!item || typeof item !== "object") continue;
        const m = item as Partial<MistakeEntry>;
        if (typeof m.id !== "string" || !m.id.trim()) continue;
        const cat = validCats.has(m.category as MistakeCategory) ? (m.category as MistakeCategory) : "recall_gap";
        out.push({
            id: m.id.trim(),
            category: cat,
            topic: typeof m.topic === "string" && m.topic.trim() ? m.topic.trim() : "General",
            tags: Array.isArray(m.tags) ? m.tags.map((t) => String(t).trim()).filter(Boolean) : [],
            cue: typeof m.cue === "string" ? m.cue.trim() : "",
            mistake: typeof m.mistake === "string" ? m.mistake.trim() : "",
            rule: typeof m.rule === "string" ? m.rule.trim() : "",
            count: typeof m.count === "number" && m.count >= 1 ? Math.floor(m.count) : 1,
            status: m.status === "resolved" ? "resolved" : "active",
            createdAt: typeof m.createdAt === "string" ? m.createdAt : new Date().toISOString(),
            lastSeenAt: typeof m.lastSeenAt === "string" ? m.lastSeenAt : new Date().toISOString(),
            provenance: Array.isArray(m.provenance) ? m.provenance : [],
        });
    }
    return out;
}

function mergeMistakeLists(
    local: readonly MistakeEntry[],
    disk: readonly MistakeEntry[],
    deletedIds: ReadonlySet<string>,
): MistakeEntry[] {
    const map = new Map<string, MistakeEntry>();
    for (const src of [disk, local]) {
        for (const m of src) {
            if (!m || typeof m.id !== "string" || deletedIds.has(m.id)) continue;
            const prev = map.get(m.id);
            if (!prev) {
                map.set(m.id, structuredClone(m));
            } else {
                const newer = (m.lastSeenAt || "").localeCompare(prev.lastSeenAt || "") >= 0 ? m : prev;
                const older = newer === m ? prev : m;
                map.set(m.id, {
                    ...older,
                    ...newer,
                    count: Math.max(prev.count, m.count),
                    tags: Array.from(new Set([...(prev.tags ?? []), ...(m.tags ?? [])])),
                    provenance: dedupeProvenance(prev.provenance ?? [], m.provenance ?? []),
                    createdAt: prev.createdAt < m.createdAt ? prev.createdAt : m.createdAt,
                });
            }
        }
    }
    return Array.from(map.values());
}

function mistakesSignature(list: readonly MistakeEntry[]): string {
    return list
        .map((m) => `${m.id}:${m.count}:${m.status}:${m.lastSeenAt}`)
        .sort()
        .join("|");
}

export class SiYuanHarnessStores {
    public readonly chatStore: ChatStore;
    public readonly graphStore: GraphStore;
    public readonly mistakeStore: MistakeStore;
    public readonly settingsStore: SettingsStore;

    private plugin: Plugin;
    private chats = new Map<string, ChatRecord>();
    private graph: PersistedGraphState = {
        nodes: [],
        chains: [],
        sessions: [],
        coverage: [],
        sources: [],
        positions: {},
    };
    private settings: PluginSettings = { ...DEFAULT_PLUGIN_SETTINGS };
    private listeners = new Set<(event: StoreChangeEvent) => void>();

    /** Per-chat debounce timers so editing one chat never touches another chat's file. */
    private chatSaveTimers = new Map<string, ReturnType<typeof setTimeout>>();
    private dirtyChatIds = new Set<string>();
    /** Chats created/edited locally in this session (never dropped if a sync lags behind). */
    private locallyTouchedChatIds = new Set<string>();
    /** Auto-created empty placeholder chats (not persisted until the user interacts with them). */
    private ephemeralChatIds = new Set<string>();
    /** Chats explicitly deleted by the user during this session. */
    private deletedChatIds = new Set<string>();
    /** Last `updatedAt` read from or written to `chats/<id>.json`. */
    private lastKnownDiskUpdatedAt = new Map<string, string>();
    /** In-flight per-chat write chains to prevent overlapping writes to the same file. */
    private chatWriteQueues = new Map<string, Promise<void>>();

    private graphSaveTimer: ReturnType<typeof setTimeout> | null = null;
    private dirtyGraph = false;
    private lastKnownDiskGraphSig = "";
    private deletedGraphNodeIds = new Set<string>();
    private graphWriteQueue: Promise<void> = Promise.resolve();

    private mistakes: MistakeEntry[] = [];
    private mistakesSaveTimer: ReturnType<typeof setTimeout> | null = null;
    private dirtyMistakes = false;
    private lastKnownDiskMistakesSig = "";
    private deletedMistakeIds = new Set<string>();
    private mistakesWriteQueue: Promise<void> = Promise.resolve();

    private settingsDirty = false;
    private syncReconcileInFlight: Promise<void> | null = null;

    constructor(plugin: Plugin) {
        this.plugin = plugin;

        this.chatStore = {
            listChats: (): ChatSummary[] => {
                const summaries: ChatSummary[] = [];
                for (const rec of this.chats.values()) {
                    const kind: ChatKind = rec.kind ?? (rec.messages.length > 0 ? "teach" : "auto");
                    summaries.push({
                        id: rec.id,
                        title: rec.title,
                        createdAt: rec.createdAt,
                        updatedAt: rec.updatedAt,
                        kind,
                        resolvedMode: rec.resolvedMode,
                        messageCount: rec.messages.length,
                        phase: phaseAt3Lh(rec.messages),
                        pendingQuestion: danglingQuestionOf(rec.messages) !== null,
                        pendingProblem: effectiveChatMode(rec) === "practice" && activeProblemOf(rec.messages) !== null,
                        linkedDocId: rec.linkedDocId,
                        linkedDocTitle: rec.linkedDocTitle,
                    });
                }
                return summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
            },

            getChat: (id: string): ChatRecord | null => {
                const rec = this.chats.get(id);
                if (!rec) return null;
                return structuredClone(rec);
            },

            createChat: (opts = {}): ChatRecord => {
                return this.createChatInternal(opts, false);
            },

            saveChat: (record: ChatRecord): void => {
                const existing = this.chats.get(record.id);
                const cloned = structuredClone(record);
                if (existing?.tree && (!cloned.tree || (existing.tree.version ?? 0) > (cloned.tree.version ?? 0))) {
                    cloned.tree = structuredClone(existing.tree);
                }
                const updated: ChatRecord = {
                    ...cloned,
                    updatedAt: new Date().toISOString(),
                    version: 1,
                };
                this.chats.set(updated.id, updated);
                this.ephemeralChatIds.delete(updated.id);
                this.deletedChatIds.delete(updated.id);
                this.locallyTouchedChatIds.add(updated.id);
                this.scheduleChatSave(updated.id);
                this.notify({ scope: "chats", chatId: updated.id });
            },

            saveTree: (id: string, tree: PlanTree): PlanTree => {
                const rec = this.chats.get(id);
                if (!rec) throw new Error(`Chat not found: ${id}`);
                const nextVersion = (rec.tree?.version ?? 0) + 1;
                const savedTree: PlanTree = {
                    nodes: tree.nodes.map((n) => ({ ...n })),
                    edges: tree.edges.map((e) => ({ ...e })),
                    version: nextVersion,
                };
                rec.tree = savedTree;
                rec.updatedAt = new Date().toISOString();
                this.ephemeralChatIds.delete(id);
                this.deletedChatIds.delete(id);
                this.locallyTouchedChatIds.add(id);
                this.scheduleChatSave(id);
                this.notify({ scope: "chats", chatId: id });
                return structuredClone(savedTree);
            },

            deleteChat: (id: string): boolean => {
                const deleted = this.chats.delete(id);
                if (deleted) {
                    const timer = this.chatSaveTimers.get(id);
                    if (timer) {
                        clearTimeout(timer);
                        this.chatSaveTimers.delete(id);
                    }
                    const wasEphemeral = this.ephemeralChatIds.delete(id);
                    this.dirtyChatIds.delete(id);
                    this.locallyTouchedChatIds.delete(id);
                    this.lastKnownDiskUpdatedAt.delete(id);
                    this.deletedChatIds.add(id);
                    if (!wasEphemeral) {
                        void this.enqueueChatWrite(id, async () => {
                            await this.removeWorkspaceFile(this.chatFilePath(id));
                        });
                    }
                    this.notify({ scope: "chats", chatId: id });
                }
                return deleted;
            },
        };

        this.graphStore = {
            readNodes: () => this.graph.nodes.map((n) => structuredClone(n)),
            readChains: () => this.graph.chains.map((c) => structuredClone(c)),
            readSessions: () => this.graph.sessions.map((s) => ({ ...s })),
            readCoverage: () => this.graph.coverage.map((c) => ({ ...c })),
            readSources: () => this.graph.sources.map((s) => ({ ...s })),
            readPositions: () => ({ ...this.graph.positions }),

            appendNode: (node: GraphNode) => {
                this.deletedGraphNodeIds.delete(node.id);
                this.graph.nodes.push(structuredClone(node));
                this.scheduleGraphSave();
            },

            appendChain: (chain: GraphChain) => {
                this.graph.chains.push(structuredClone(chain));
                this.scheduleGraphSave();
            },

            appendCheckpoint: (cp: SessionCheckpoint) => {
                const idx = this.graph.sessions.findIndex((s) => s.chatId === cp.chatId);
                if (idx >= 0) this.graph.sessions[idx] = { ...cp };
                else this.graph.sessions.push({ ...cp });
                this.recomputeLayoutPositions();
                this.scheduleGraphSave();
                this.notify({ scope: "graph" });
            },

            appendCoverage: (entry: CoverageEntry) => {
                if (!this.graph.coverage.some((e) => e.chatId === entry.chatId && e.fp === entry.fp)) {
                    this.graph.coverage.push({ ...entry });
                }
                this.recomputeLayoutPositions();
                this.scheduleGraphSave();
                this.notify({ scope: "graph" });
            },

            upsertSource: (source: NotesSource) => {
                const idx = this.graph.sources.findIndex((s) => s.id === source.id);
                if (idx >= 0) this.graph.sources[idx] = { ...source };
                else this.graph.sources.push({ ...source });
                this.scheduleGraphSave();
                this.notify({ scope: "graph" });
            },

            writePositions: (positions: Record<string, Position>) => {
                this.graph.positions = { ...positions };
                this.scheduleGraphSave();
                this.notify({ scope: "graph" });
            },

            rewriteLedgers: (next) => {
                if (next.nodes !== undefined) this.graph.nodes = structuredClone(next.nodes);
                if (next.chains !== undefined) this.graph.chains = structuredClone(next.chains);
                if (next.sessions !== undefined) this.graph.sessions = structuredClone(next.sessions);
                if (next.coverage !== undefined) this.graph.coverage = structuredClone(next.coverage);
                if (next.sources !== undefined) this.graph.sources = structuredClone(next.sources);
                this.scheduleGraphSave();
                this.notify({ scope: "graph" });
            },

            deleteNode: (nodeId: string) => {
                this.deletedGraphNodeIds.add(nodeId);
                this.graph.nodes = this.graph.nodes.filter((n) => n.id !== nodeId);
                this.graph.chains = this.graph.chains.filter(
                    (c) => c.conclusion !== nodeId && !c.premises.includes(nodeId),
                );
                delete this.graph.positions[nodeId];
                this.recomputeLayoutPositions();
                this.scheduleGraphSave();
                this.notify({ scope: "graph" });
            },
        };

        this.settingsStore = {
            get: (): PluginSettings => ({ ...this.settings }),
            save: (patch: Partial<PluginSettings>): PluginSettings => {
                this.settings = { ...this.settings, ...patch };
                this.settingsDirty = true;
                void this.writeJsonFile(this.settingsFilePath(), this.settings).then((ok) => {
                    if (ok) this.settingsDirty = false;
                });
                this.notify({ scope: "settings" });
                return { ...this.settings };
            },
        };

        this.mistakeStore = {
            list: (opts = {}): MistakeEntry[] => {
                const statusFilter = opts.status ?? "all";
                const catFilter = opts.category ?? "all";
                return this.mistakes
                    .filter((m) => (statusFilter === "all" ? true : m.status === statusFilter))
                    .filter((m) => (catFilter === "all" ? true : m.category === catFilter))
                    .map((m) => structuredClone(m))
                    .sort((a, b) => {
                        if (a.status !== b.status) return a.status === "active" ? -1 : 1;
                        if (b.count !== a.count) return b.count - a.count;
                        return b.lastSeenAt.localeCompare(a.lastSeenAt);
                    });
            },
            get: (id: string): MistakeEntry | null => {
                const found = this.mistakes.find((m) => m.id === id);
                return found ? structuredClone(found) : null;
            },
            log: (input: LogMistakeInput): LogMistakeResult => {
                const now = new Date().toISOString();
                const cleanTopic = input.topic.trim() || "General";
                const cleanCue = input.cue.trim();
                const cleanMistake = input.mistake.trim();
                const cleanRule = input.rule.trim();
                const cleanTags = Array.from(
                    new Set((input.tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean)),
                );
                const prov: ProvenancePoint[] =
                    input.chatId ? [{ chatId: input.chatId, messageId: input.messageId ?? "" }] : [];

                // 1. Direct ID match
                let existing = input.mistakeId
                    ? this.mistakes.find((m) => m.id === input.mistakeId)
                    : undefined;

                // 2. Fuzzy semantic deduplication against existing mistakes
                if (!existing) {
                    const newTokens = normalizeTokenSet(`${cleanTopic} ${cleanCue} ${cleanMistake} ${cleanRule}`);
                    let bestScore = 0;
                    for (const candidate of this.mistakes) {
                        if (candidate.category !== input.category) continue;
                        const candTokens = normalizeTokenSet(
                            `${candidate.topic} ${candidate.cue} ${candidate.mistake} ${candidate.rule}`,
                        );
                        const overlap = tokenOverlapRatio(newTokens, candTokens);
                        if (overlap >= 0.62 && overlap > bestScore) {
                            bestScore = overlap;
                            existing = candidate;
                        }
                    }
                }

                if (existing) {
                    const previousCount = existing.count;
                    existing.count += 1;
                    existing.status = "active";
                    existing.lastSeenAt = now;
                    if (cleanTags.length > 0) {
                        existing.tags = Array.from(new Set([...existing.tags, ...cleanTags]));
                    }
                    if (prov.length > 0) {
                        existing.provenance = dedupeProvenance(existing.provenance, prov);
                    }
                    this.deletedMistakeIds.delete(existing.id);
                    this.scheduleMistakesSave();
                    this.notify({ scope: "mistakes" });
                    return { entry: structuredClone(existing), merged: true, previousCount };
                }

                const entry: MistakeEntry = {
                    id: `mst_${Date.now().toString(36)}_${randomHex(3)}`,
                    category: input.category,
                    topic: cleanTopic,
                    tags: cleanTags,
                    cue: cleanCue,
                    mistake: cleanMistake,
                    rule: cleanRule,
                    count: 1,
                    status: "active",
                    createdAt: now,
                    lastSeenAt: now,
                    provenance: prov,
                };
                this.mistakes.push(entry);
                this.deletedMistakeIds.delete(entry.id);
                this.scheduleMistakesSave();
                this.notify({ scope: "mistakes" });
                return { entry: structuredClone(entry), merged: false, previousCount: 0 };
            },
            undoLog: (id: string, previousCount: number): boolean => {
                const idx = this.mistakes.findIndex((m) => m.id === id);
                if (idx < 0) return false;
                if (previousCount <= 0) {
                    this.mistakes.splice(idx, 1);
                    this.deletedMistakeIds.add(id);
                } else {
                    const entry = this.mistakes[idx]!;
                    entry.count = Math.max(1, Math.min(entry.count - 1, previousCount));
                }
                this.scheduleMistakesSave();
                this.notify({ scope: "mistakes" });
                return true;
            },
            setStatus: (id: string, status: MistakeStatus): MistakeEntry | null => {
                const found = this.mistakes.find((m) => m.id === id);
                if (!found) return null;
                found.status = status;
                this.scheduleMistakesSave();
                this.notify({ scope: "mistakes" });
                return structuredClone(found);
            },
            delete: (id: string): boolean => {
                const before = this.mistakes.length;
                this.mistakes = this.mistakes.filter((m) => m.id !== id);
                if (this.mistakes.length === before) return false;
                this.deletedMistakeIds.add(id);
                this.scheduleMistakesSave();
                this.notify({ scope: "mistakes" });
                return true;
            },
            search: (query: string, opts = {}): MistakeEntry[] => {
                const statusFilter = opts.status ?? "active";
                const limit = Math.max(1, Math.min(30, opts.limit ?? 8));
                const pool = this.mistakes.filter((m) => (statusFilter === "all" ? true : m.status === statusFilter));
                const q = query.trim().toLowerCase();
                if (!q) {
                    return pool
                        .map((m) => structuredClone(m))
                        .sort((a, b) => b.count - a.count || b.lastSeenAt.localeCompare(a.lastSeenAt))
                        .slice(0, limit);
                }
                const qTokens = normalizeTokenSet(q);
                const scored = pool
                    .map((m) => {
                        const hay = `${m.topic} ${m.tags.join(" ")} ${m.cue} ${m.mistake} ${m.rule}`.toLowerCase();
                        let score = 0;
                        if (hay.includes(q)) score += 3;
                        const hTokens = normalizeTokenSet(hay);
                        for (const t of qTokens) {
                            if (hTokens.has(t)) score += 1.4;
                            else if (hay.includes(t)) score += 0.7;
                        }
                        if (score > 0) score += Math.min(2, m.count * 0.25);
                        return { m, score };
                    })
                    .filter((x) => x.score > 0)
                    .sort((a, b) => b.score - a.score || b.m.count - a.m.count)
                    .slice(0, limit)
                    .map((x) => structuredClone(x.m));
                return scored;
            },
        };
    }

    /**
     * Create an ephemeral in-memory placeholder chat (used on startup when no chats exist yet).
     * It is NOT written to disk until the user actually sends a message or modifies it,
     * preventing a fresh device (like mobile before first sync) from writing empty ghost files.
     */
    public createEphemeralChat(opts: {
        title?: string;
        kind?: ChatKind;
        settings?: ChatSettings;
        linkedDocId?: string;
        linkedDocTitle?: string;
    } = {}): ChatRecord {
        return this.createChatInternal(opts, true);
    }

    private createChatInternal(
        opts: {
            title?: string;
            kind?: ChatKind;
            settings?: ChatSettings;
            linkedDocId?: string;
            linkedDocTitle?: string;
        },
        ephemeral: boolean,
    ): ChatRecord {
        const now = new Date().toISOString();
        const id = `chat_${Date.now().toString(36)}_${randomHex(4)}`;
        const kind: ChatKind = opts.kind ?? "auto";
        const defaultTitle =
            kind === "practice"
                ? "New Practice Session"
                : kind === "teach"
                  ? "New Learning Session"
                  : "New Chat";
        const record: ChatRecord = {
            id,
            title: opts.title?.trim() || defaultTitle,
            createdAt: now,
            updatedAt: now,
            messages: [],
            kind,
            settings: opts.settings,
            linkedDocId: opts.linkedDocId,
            linkedDocTitle: opts.linkedDocTitle,
            version: 1,
        };
        this.chats.set(id, record);
        this.deletedChatIds.delete(id);
        if (ephemeral) {
            this.ephemeralChatIds.add(id);
        } else {
            this.locallyTouchedChatIds.add(id);
            this.scheduleChatSave(id);
        }
        this.notify({ scope: "chats", chatId: id });
        return structuredClone(record);
    }

    public subscribe(listener: (event: StoreChangeEvent) => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    /** Zero-copy read-only lookup for UI rendering (avoids structuredClone on large chats). */
    public peekChat(id: string): Readonly<ChatRecord> | null {
        return this.chats.get(id) ?? null;
    }

    public notify(event: StoreChangeEvent = { scope: "all" }): void {
        for (const fn of this.listeners) {
            try {
                fn(event);
            } catch (err) {
                console.error("[LearnHarness] Store listener error:", err);
            }
        }
    }

    // ─── Kernel File I/O Helpers ────────────────────────────────────────────────

    private pluginStorageRoot(): string {
        return `/data/storage/petal/${this.plugin.name}`;
    }

    private chatsDir(): string {
        return `${this.pluginStorageRoot()}/${STORAGE_CHATS_DIR}`;
    }

    private chatFilePath(id: string): string {
        return `${this.chatsDir()}/${sanitizeFileSegment(id)}.json`;
    }

    private legacyChatsPath(): string {
        return `${this.pluginStorageRoot()}/${STORAGE_CHATS_LEGACY}`;
    }

    private legacyChatsBackupPath(): string {
        return `${this.pluginStorageRoot()}/${STORAGE_CHATS_LEGACY_BACKUP}`;
    }

    private graphFilePath(): string {
        return `${this.pluginStorageRoot()}/${STORAGE_GRAPH}`;
    }

    private mistakesFilePath(): string {
        return `${this.pluginStorageRoot()}/${STORAGE_MISTAKES}`;
    }

    private settingsFilePath(): string {
        return `${this.pluginStorageRoot()}/${STORAGE_SETTINGS}`;
    }

    private async readJsonFile<T>(workspacePath: string): Promise<T | null> {
        try {
            const res = await fetch("/api/file/getFile", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ path: workspacePath }),
            });
            // In SiYuan, HTTP 202 indicates file-not-found / kernel JSON error; HTTP 200 is the file body.
            if (res.status !== 200) return null;
            const text = await res.text();
            if (!text.trim()) return null;
            return JSON.parse(text) as T;
        } catch (err) {
            console.warn("[LearnHarness] Failed to read file:", workspacePath, err);
            return null;
        }
    }

    private async writeJsonFile(workspacePath: string, data: unknown): Promise<boolean> {
        try {
            const payload = JSON.stringify(data);
            const fileName = workspacePath.split("/").pop() || "data.json";
            const form = new FormData();
            form.append("path", workspacePath);
            form.append("isDir", "false");
            form.append("modTime", String(Date.now()));
            form.append("file", new Blob([payload], { type: "application/json" }), fileName);

            const res = await fetch("/api/file/putFile", {
                method: "POST",
                body: form,
            });
            if (!res.ok) return false;
            const body = (await res.json()) as { code?: number; msg?: string };
            if (body?.code !== 0) {
                console.warn("[LearnHarness] putFile returned non-zero code:", workspacePath, body);
                return false;
            }
            return true;
        } catch (err) {
            console.warn("[LearnHarness] Failed to write file:", workspacePath, err);
            return false;
        }
    }

    private async readWorkspaceDir(dirPath: string): Promise<DirEntry[]> {
        try {
            const res = await fetchSyncPost("/api/file/readDir", { path: dirPath });
            if (res?.code === 0 && Array.isArray(res.data)) {
                return res.data as DirEntry[];
            }
            return [];
        } catch {
            return [];
        }
    }

    private async removeWorkspaceFile(workspacePath: string): Promise<boolean> {
        try {
            const res = await fetchSyncPost("/api/file/removeFile", { path: workspacePath });
            return res?.code === 0 || res?.code === 404;
        } catch (err) {
            console.warn("[LearnHarness] Failed to remove file:", workspacePath, err);
            return false;
        }
    }

    private async renameWorkspaceFile(oldPath: string, newPath: string): Promise<boolean> {
        try {
            const res = await fetchSyncPost("/api/file/renameFile", { path: oldPath, newPath });
            return res?.code === 0;
        } catch (err) {
            console.warn("[LearnHarness] Failed to rename file:", oldPath, "->", newPath, err);
            return false;
        }
    }

    // ─── Hydration & Legacy Migration ───────────────────────────────────────────

    private applyRawSettings(rawSettings: unknown): void {
        if (!rawSettings || typeof rawSettings !== "object") return;
        const r = rawSettings as Partial<PluginSettings>;
        this.settings = {
            activeProvider: typeof r.activeProvider === "string" ? r.activeProvider : DEFAULT_PLUGIN_SETTINGS.activeProvider,
            activeModel: typeof r.activeModel === "string" ? r.activeModel : DEFAULT_PLUGIN_SETTINGS.activeModel,
            quizzingMechanic: r.quizzingMechanic === "explain" ? "explain" : DEFAULT_PLUGIN_SETTINGS.quizzingMechanic,
            proactiveSiyuanNoteSearch:
                typeof r.proactiveSiyuanNoteSearch === "boolean"
                    ? r.proactiveSiyuanNoteSearch
                    : DEFAULT_PLUGIN_SETTINGS.proactiveSiyuanNoteSearch,
            graphToolsEnabled:
                typeof r.graphToolsEnabled === "boolean"
                    ? r.graphToolsEnabled
                    : DEFAULT_PLUGIN_SETTINGS.graphToolsEnabled,
            extractionChunkTokens:
                typeof r.extractionChunkTokens === "number"
                    ? r.extractionChunkTokens
                    : DEFAULT_PLUGIN_SETTINGS.extractionChunkTokens,
            autoExtractGraph:
                typeof r.autoExtractGraph === "boolean"
                    ? r.autoExtractGraph
                    : DEFAULT_PLUGIN_SETTINGS.autoExtractGraph,
            teachInManglish:
                typeof r.teachInManglish === "boolean"
                    ? r.teachInManglish
                    : DEFAULT_PLUGIN_SETTINGS.teachInManglish,
            sttModel: typeof r.sttModel === "string" ? r.sttModel : DEFAULT_PLUGIN_SETTINGS.sttModel,
        };
    }

    /**
     * Load all per-chat JSON files from `chats/<chatId>.json`.
     */
    private async loadAllDiskChats(): Promise<Map<string, ChatRecord>> {
        const result = new Map<string, ChatRecord>();
        const entries = await this.readWorkspaceDir(this.chatsDir());
        const jsonFiles = entries.filter((e) => !e.isDir && e.name.endsWith(".json"));
        await Promise.all(
            jsonFiles.map(async (entry) => {
                const raw = await this.readJsonFile<ChatRecord>(`${this.chatsDir()}/${entry.name}`);
                if (raw && typeof raw.id === "string" && Array.isArray(raw.messages)) {
                    result.set(raw.id, raw);
                }
            }),
        );
        return result;
    }

    /**
     * One-time (and idempotent) migration from legacy monolithic `learnharness-chats.json`
     * into individual `chats/<chatId>.json` files. Preserves a `.legacy-backup.json` copy.
     */
    private async migrateLegacyChatsIfPresent(): Promise<boolean> {
        const legacy = await this.readJsonFile<unknown>(this.legacyChatsPath());
        if (!Array.isArray(legacy)) return false;

        let migratedAny = false;
        let allWritesOk = true;

        for (const item of legacy as ChatRecord[]) {
            if (!item || typeof item.id !== "string" || !Array.isArray(item.messages)) continue;
            if (this.deletedChatIds.has(item.id)) continue;

            const existing = this.chats.get(item.id);
            const next = existing ? mergeChatRecords(existing, item) : structuredClone(item);
            if (!existing || !chatEqual(existing, next)) {
                this.chats.set(next.id, next);
                const ok = await this.writeJsonFile(this.chatFilePath(next.id), next);
                if (ok) {
                    this.lastKnownDiskUpdatedAt.set(next.id, next.updatedAt);
                    migratedAny = true;
                } else {
                    allWritesOk = false;
                }
            }
        }

        if (allWritesOk) {
            // Preserve the legacy file as a backup (removing any prior backup first if rename needs it)
            const renamed = await this.renameWorkspaceFile(this.legacyChatsPath(), this.legacyChatsBackupPath());
            if (!renamed) {
                await this.removeWorkspaceFile(this.legacyChatsBackupPath());
                await this.renameWorkspaceFile(this.legacyChatsPath(), this.legacyChatsBackupPath());
            }
        }
        return migratedAny;
    }

    public async hydrate(): Promise<void> {
        try {
            const rawSettings =
                (await this.readJsonFile<unknown>(this.settingsFilePath())) ??
                (await this.plugin.loadData(STORAGE_SETTINGS));
            this.applyRawSettings(rawSettings);
        } catch (err) {
            console.warn("[LearnHarness] Could not load settings, using defaults:", err);
        }

        try {
            const diskChats = await this.loadAllDiskChats();
            this.chats.clear();
            this.lastKnownDiskUpdatedAt.clear();
            for (const [id, rec] of diskChats) {
                this.chats.set(id, rec);
                this.lastKnownDiskUpdatedAt.set(id, rec.updatedAt);
            }
            await this.migrateLegacyChatsIfPresent();
        } catch (err) {
            console.warn("[LearnHarness] Could not load chats:", err);
        }

        try {
            const rawGraph = await this.readJsonFile<Partial<PersistedGraphState>>(this.graphFilePath());
            if (rawGraph && typeof rawGraph === "object") {
                this.graph = normalizeGraphState(rawGraph);
                this.lastKnownDiskGraphSig = graphStateSignature(this.graph);
                if (this.graph.nodes.length > 0 && Object.keys(this.graph.positions).length === 0) {
                    this.recomputeLayoutPositions();
                }
            }
        } catch (err) {
            console.warn("[LearnHarness] Could not load graph:", err);
        }

        try {
            const rawMistakes = await this.readJsonFile<unknown>(this.mistakesFilePath());
            if (Array.isArray(rawMistakes)) {
                this.mistakes = normalizeMistakeList(rawMistakes);
                this.lastKnownDiskMistakesSig = mistakesSignature(this.mistakes);
            }
        } catch (err) {
            console.warn("[LearnHarness] Could not load mistakes:", err);
        }
    }

    // ─── Sync Lifecycle Hooks (`sync-start` / `sync-end`) ───────────────────────

    /** Called on SiYuan `sync-start`: flush pending local edits to disk before sync diffs. */
    public async prepareForSync(): Promise<void> {
        await this.flushAll();
    }

    /**
     * Called on SiYuan `sync-end`: re-read disk state and non-destructively merge with memory.
     * - New chats from other devices appear immediately.
     * - Concurrent edits to the same chat are merged by message ID without losing turns.
     * - Locally created/modified chats are NEVER dropped even if a remote sync lagged behind.
     * - Graph ledgers are union-merged so nodes, chains, and checkpoints are never lost.
     */
    public async reconcileAfterSync(): Promise<void> {
        if (this.syncReconcileInFlight) {
            return this.syncReconcileInFlight;
        }
        this.syncReconcileInFlight = this.doReconcileAfterSync().finally(() => {
            this.syncReconcileInFlight = null;
        });
        return this.syncReconcileInFlight;
    }

    private async doReconcileAfterSync(): Promise<void> {
        let chatsChanged = false;
        let graphChanged = false;
        let mistakesChanged = false;
        let settingsChanged = false;

        // 1. Reconcile per-chat files
        try {
            const diskChats = await this.loadAllDiskChats();

            for (const [id, diskChat] of diskChats) {
                if (this.deletedChatIds.has(id)) {
                    // Respect explicit local deletion in this session
                    void this.removeWorkspaceFile(this.chatFilePath(id));
                    continue;
                }

                const memChat = this.chats.get(id);
                if (!memChat) {
                    // New chat synced from another device
                    this.chats.set(id, diskChat);
                    this.lastKnownDiskUpdatedAt.set(id, diskChat.updatedAt);
                    chatsChanged = true;
                    continue;
                }

                const lastDiskUpdated = this.lastKnownDiskUpdatedAt.get(id);
                const diskChanged = lastDiskUpdated !== diskChat.updatedAt;
                const localModified = this.dirtyChatIds.has(id) || this.locallyTouchedChatIds.has(id);

                if (diskChanged || !chatEqual(memChat, diskChat)) {
                    if (localModified) {
                        const merged = mergeChatRecords(memChat, diskChat);
                        this.chats.set(id, merged);
                        if (!chatEqual(merged, diskChat)) {
                            await this.enqueueChatWrite(id, async () => {
                                const ok = await this.writeJsonFile(this.chatFilePath(id), merged);
                                if (ok) {
                                    this.lastKnownDiskUpdatedAt.set(id, merged.updatedAt);
                                    this.dirtyChatIds.delete(id);
                                }
                            });
                        } else {
                            this.lastKnownDiskUpdatedAt.set(id, diskChat.updatedAt);
                            this.dirtyChatIds.delete(id);
                        }
                        if (!chatEqual(merged, memChat)) chatsChanged = true;
                    } else {
                        // Memory was untouched; adopt disk if it doesn't lose messages, else merge
                        const next =
                            memChat.messages.length > diskChat.messages.length
                                ? mergeChatRecords(memChat, diskChat)
                                : diskChat;
                        this.chats.set(id, next);
                        if (!chatEqual(next, diskChat)) {
                            await this.enqueueChatWrite(id, async () => {
                                const ok = await this.writeJsonFile(this.chatFilePath(id), next);
                                if (ok) this.lastKnownDiskUpdatedAt.set(id, next.updatedAt);
                            });
                        } else {
                            this.lastKnownDiskUpdatedAt.set(id, diskChat.updatedAt);
                        }
                        if (!chatEqual(next, memChat)) chatsChanged = true;
                    }
                }
            }

            // Check for chats present in memory that are missing from disk
            for (const [id, memChat] of Array.from(this.chats.entries())) {
                if (diskChats.has(id)) continue;
                if (this.ephemeralChatIds.has(id)) continue;

                const wasLocallyCreatedOrEdited =
                    this.dirtyChatIds.has(id) ||
                    this.locallyTouchedChatIds.has(id) ||
                    !this.lastKnownDiskUpdatedAt.has(id);

                if (wasLocallyCreatedOrEdited) {
                    // Protect local session from being wiped by a stale remote sync
                    const snapshot = structuredClone(memChat);
                    await this.enqueueChatWrite(id, async () => {
                        const ok = await this.writeJsonFile(this.chatFilePath(id), snapshot);
                        if (ok) {
                            this.lastKnownDiskUpdatedAt.set(id, snapshot.updatedAt);
                            this.dirtyChatIds.delete(id);
                        }
                    });
                } else {
                    // Clean, previously synced chat was deleted on another device
                    this.chats.delete(id);
                    this.lastKnownDiskUpdatedAt.delete(id);
                    chatsChanged = true;
                }
            }

            // If an older device synced a legacy `learnharness-chats.json`, absorb it non-destructively
            const migratedLegacy = await this.migrateLegacyChatsIfPresent();
            if (migratedLegacy) chatsChanged = true;
        } catch (err) {
            console.warn("[LearnHarness] Sync reconciliation failed for chats:", err);
        }

        // 2. Reconcile knowledge graph with union-merge
        try {
            const rawDiskGraph = await this.readJsonFile<Partial<PersistedGraphState>>(this.graphFilePath());
            if (rawDiskGraph && typeof rawDiskGraph === "object") {
                const diskGraph = normalizeGraphState(rawDiskGraph);
                const diskSig = graphStateSignature(diskGraph);
                const memSig = graphStateSignature(this.graph);

                if (diskSig !== this.lastKnownDiskGraphSig || diskSig !== memSig) {
                    const merged = mergeGraphStates(this.graph, diskGraph, this.deletedGraphNodeIds);
                    const mergedSig = graphStateSignature(merged);
                    this.graph = merged;
                    if (mergedSig !== memSig) {
                        if (this.graph.nodes.length > 0 && Object.keys(this.graph.positions).length === 0) {
                            this.recomputeLayoutPositions();
                        }
                        graphChanged = true;
                    }
                    if (mergedSig !== diskSig) {
                        // Local had graph data missing from the synced copy — write merged state back
                        await this.enqueueGraphWrite(async () => {
                            const ok = await this.writeJsonFile(this.graphFilePath(), this.graph);
                            if (ok) {
                                this.lastKnownDiskGraphSig = graphStateSignature(this.graph);
                                this.dirtyGraph = false;
                            }
                        });
                    } else {
                        this.lastKnownDiskGraphSig = diskSig;
                    }
                }
            } else if (this.graph.nodes.length > 0 || this.graph.sessions.length > 0) {
                // Disk graph missing after sync while we have local graph data — re-persist it
                await this.enqueueGraphWrite(async () => {
                    const ok = await this.writeJsonFile(this.graphFilePath(), this.graph);
                    if (ok) {
                        this.lastKnownDiskGraphSig = graphStateSignature(this.graph);
                        this.dirtyGraph = false;
                    }
                });
            }
        } catch (err) {
            console.warn("[LearnHarness] Sync reconciliation failed for graph:", err);
        }

        // 3. Reconcile mistakes database
        try {
            const rawMistakes = await this.readJsonFile<unknown>(this.mistakesFilePath());
            if (Array.isArray(rawMistakes)) {
                const diskList = normalizeMistakeList(rawMistakes);
                const diskSig = mistakesSignature(diskList);
                const memSig = mistakesSignature(this.mistakes);
                if (diskSig !== this.lastKnownDiskMistakesSig || diskSig !== memSig) {
                    const merged = mergeMistakeLists(this.mistakes, diskList, this.deletedMistakeIds);
                    const mergedSig = mistakesSignature(merged);
                    this.mistakes = merged;
                    if (mergedSig !== memSig) mistakesChanged = true;
                    if (mergedSig !== diskSig) {
                        await this.enqueueMistakesWrite(async () => {
                            const ok = await this.writeJsonFile(this.mistakesFilePath(), this.mistakes);
                            if (ok) {
                                this.lastKnownDiskMistakesSig = mistakesSignature(this.mistakes);
                                this.dirtyMistakes = false;
                            }
                        });
                    } else {
                        this.lastKnownDiskMistakesSig = diskSig;
                    }
                }
            } else if (this.mistakes.length > 0) {
                await this.enqueueMistakesWrite(async () => {
                    const ok = await this.writeJsonFile(this.mistakesFilePath(), this.mistakes);
                    if (ok) {
                        this.lastKnownDiskMistakesSig = mistakesSignature(this.mistakes);
                        this.dirtyMistakes = false;
                    }
                });
            }
        } catch (err) {
            console.warn("[LearnHarness] Sync reconciliation failed for mistakes:", err);
        }

        // 4. Reconcile settings if not locally dirty
        if (!this.settingsDirty) {
            try {
                const rawSettings = await this.readJsonFile<unknown>(this.settingsFilePath());
                if (rawSettings && typeof rawSettings === "object") {
                    const before = JSON.stringify(this.settings);
                    this.applyRawSettings(rawSettings);
                    if (JSON.stringify(this.settings) !== before) {
                        settingsChanged = true;
                    }
                }
            } catch (err) {
                console.warn("[LearnHarness] Sync reconciliation failed for settings:", err);
            }
        }

        if (chatsChanged || graphChanged || mistakesChanged) {
            this.notify({ scope: "all" });
        } else if (settingsChanged) {
            this.notify({ scope: "settings" });
        }
    }

    // ─── Layout & Persistence ───────────────────────────────────────────────────

    public recomputeLayoutPositions(fresh = false): void {
        const derived = getGraph(this.graphStore);
        const view = deriveView(derived);
        if (view.nodes.length === 0) return;

        const communities = birthSessionPartition(derived.nodes)
            .filter((c) => c.members.length >= MIN_CLUSTER_SIZE)
            .map((c) => ({ id: c.id, members: [...c.members] }));
        attachImpToCommunities(communities, derived.nodes, derived.chains);

        const prevMap = fresh ? new Map<string, Position>() : new Map<string, Position>(Object.entries(this.graph.positions));
        const nextMap = incrementalLayout(view.nodes, view.edges, prevMap, {
            clusters: communities,
            logicalEdges: view.logicalEdges,
            impLinks: view.impLinks,
            directional: true,
        });
        const nextObj: Record<string, Position> = {};
        for (const [id, pos] of nextMap) {
            nextObj[id] = pos;
        }
        this.graph.positions = nextObj;
    }

    private enqueueChatWrite(chatId: string, task: () => Promise<void>): Promise<void> {
        const prev = this.chatWriteQueues.get(chatId) ?? Promise.resolve();
        const next = prev.then(task, task).finally(() => {
            if (this.chatWriteQueues.get(chatId) === next) {
                this.chatWriteQueues.delete(chatId);
            }
        });
        this.chatWriteQueues.set(chatId, next);
        return next;
    }

    private enqueueGraphWrite(task: () => Promise<void>): Promise<void> {
        const next = this.graphWriteQueue.then(task, task);
        this.graphWriteQueue = next;
        return next;
    }

    private enqueueMistakesWrite(task: () => Promise<void>): Promise<void> {
        const next = this.mistakesWriteQueue.then(task, task);
        this.mistakesWriteQueue = next;
        return next;
    }

    private scheduleMistakesSave(): void {
        this.dirtyMistakes = true;
        if (this.mistakesSaveTimer) clearTimeout(this.mistakesSaveTimer);
        this.mistakesSaveTimer = setTimeout(() => {
            this.mistakesSaveTimer = null;
            void this.persistMistakes();
        }, 150);
    }

    private async persistMistakes(): Promise<void> {
        return this.enqueueMistakesWrite(async () => {
            if (!this.dirtyMistakes) return;
            const path = this.mistakesFilePath();
            const rawDisk = await this.readJsonFile<unknown>(path);
            if (Array.isArray(rawDisk)) {
                const diskList = normalizeMistakeList(rawDisk);
                const diskSig = mistakesSignature(diskList);
                if (this.lastKnownDiskMistakesSig && diskSig !== this.lastKnownDiskMistakesSig) {
                    this.mistakes = mergeMistakeLists(this.mistakes, diskList, this.deletedMistakeIds);
                }
            }
            const ok = await this.writeJsonFile(path, this.mistakes);
            if (ok) {
                this.lastKnownDiskMistakesSig = mistakesSignature(this.mistakes);
                this.dirtyMistakes = false;
            }
        });
    }

    private scheduleChatSave(chatId: string): void {
        this.dirtyChatIds.add(chatId);
        const existing = this.chatSaveTimers.get(chatId);
        if (existing) clearTimeout(existing);
        const timer = setTimeout(() => {
            this.chatSaveTimers.delete(chatId);
            void this.persistChat(chatId);
        }, 150);
        this.chatSaveTimers.set(chatId, timer);
    }

    private async persistChat(chatId: string): Promise<void> {
        return this.enqueueChatWrite(chatId, async () => {
            const current = this.chats.get(chatId);
            if (!current || this.ephemeralChatIds.has(chatId)) {
                this.dirtyChatIds.delete(chatId);
                return;
            }

            let toWrite = structuredClone(current);
            const path = this.chatFilePath(chatId);
            const knownDiskUpdated = this.lastKnownDiskUpdatedAt.get(chatId);

            // Guard against silent external sync changes to this same chat file
            if (knownDiskUpdated !== undefined) {
                const diskChat = await this.readJsonFile<ChatRecord>(path);
                if (diskChat && typeof diskChat.id === "string" && diskChat.updatedAt !== knownDiskUpdated) {
                    toWrite = mergeChatRecords(toWrite, diskChat);
                    this.chats.set(chatId, structuredClone(toWrite));
                }
            }

            const ok = await this.writeJsonFile(path, toWrite);
            if (ok) {
                this.lastKnownDiskUpdatedAt.set(chatId, toWrite.updatedAt);
                this.dirtyChatIds.delete(chatId);
            }
        });
    }

    private scheduleGraphSave(): void {
        this.dirtyGraph = true;
        if (this.graphSaveTimer) clearTimeout(this.graphSaveTimer);
        this.graphSaveTimer = setTimeout(() => {
            this.graphSaveTimer = null;
            void this.persistGraph();
        }, 150);
    }

    private async persistGraph(): Promise<void> {
        return this.enqueueGraphWrite(async () => {
            if (!this.dirtyGraph) return;
            const path = this.graphFilePath();
            const rawDisk = await this.readJsonFile<Partial<PersistedGraphState>>(path);
            if (rawDisk && typeof rawDisk === "object") {
                const diskGraph = normalizeGraphState(rawDisk);
                const diskSig = graphStateSignature(diskGraph);
                if (this.lastKnownDiskGraphSig && diskSig !== this.lastKnownDiskGraphSig) {
                    this.graph = mergeGraphStates(this.graph, diskGraph, this.deletedGraphNodeIds);
                }
            }
            const ok = await this.writeJsonFile(path, this.graph);
            if (ok) {
                this.lastKnownDiskGraphSig = graphStateSignature(this.graph);
                this.dirtyGraph = false;
            }
        });
    }

    public async flushAll(): Promise<void> {
        const pendingChatIds = new Set<string>(this.dirtyChatIds);
        for (const [id, timer] of this.chatSaveTimers.entries()) {
            clearTimeout(timer);
            pendingChatIds.add(id);
        }
        this.chatSaveTimers.clear();

        const hadPendingGraph = this.graphSaveTimer !== null || this.dirtyGraph;
        if (this.graphSaveTimer) {
            clearTimeout(this.graphSaveTimer);
            this.graphSaveTimer = null;
        }

        const hadPendingMistakes = this.mistakesSaveTimer !== null || this.dirtyMistakes;
        if (this.mistakesSaveTimer) {
            clearTimeout(this.mistakesSaveTimer);
            this.mistakesSaveTimer = null;
        }

        const tasks: Array<Promise<unknown>> = [];
        for (const id of pendingChatIds) {
            tasks.push(this.persistChat(id));
        }
        if (hadPendingGraph) {
            tasks.push(this.persistGraph());
        }
        if (hadPendingMistakes) {
            tasks.push(this.persistMistakes());
        }
        if (tasks.length > 0) {
            await Promise.all(tasks);
        }
    }
}
