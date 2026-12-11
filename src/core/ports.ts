/**
 * Storage port interfaces (Hexagonal Architecture) for LearnHarness in SiYuan.
 */

import type {
    ChatKind,
    ChatRecord,
    ChatSettings,
    ChatSummary,
    CoverageEntry,
    GraphChain,
    GraphNode,
    MistakeCategory,
    MistakeEntry,
    MistakeStatus,
    NotesSource,
    PlanTree,
    Position,
    SessionCheckpoint,
} from "./contracts";

export type ProviderId = string;

export interface PluginSettings {
    /** Selected SiYuan AI provider ID (from SiYuan Settings -> AI) */
    activeProvider: ProviderId;
    /** Selected model ID/name within the active SiYuan AI provider */
    activeModel: string;
    /** Pedagogical preferences */
    quizzingMechanic: "quiz" | "explain";
    /** Proactive read-only SiYuan note search during probing & teaching */
    proactiveSiyuanNoteSearch: boolean;
    /** Enable Knowledge Graph tools (list_sessions, list_propositions) */
    graphToolsEnabled: boolean;
    /** Token threshold of uncovered teacher prose before auto-extracting into graph */
    extractionChunkTokens: number;
    /** Auto-extract teacher prose in background */
    autoExtractGraph: boolean;
    /** Teach and converse in Manglish (Malayalam in English letters) while keeping technical terms in English */
    teachInManglish: boolean;
    /** Local WASM speech-to-text model ID */
    sttModel?: string;
}

export const DEFAULT_PLUGIN_SETTINGS: PluginSettings = {
    activeProvider: "",
    activeModel: "",
    quizzingMechanic: "quiz",
    proactiveSiyuanNoteSearch: true,
    graphToolsEnabled: true,
    extractionChunkTokens: 2048,
    autoExtractGraph: true,
    teachInManglish: false,
    sttModel: "oido_v2a",
};

export interface ChatStore {
    listChats(): ChatSummary[];
    getChat(id: string): ChatRecord | null;
    createChat(opts?: {
        title?: string;
        kind?: ChatKind;
        settings?: ChatSettings;
        linkedDocId?: string;
        linkedDocTitle?: string;
    }): ChatRecord;
    saveChat(record: ChatRecord): void;
    saveTree(id: string, tree: PlanTree): PlanTree;
    deleteChat(id: string): boolean;
}

export interface GraphStore {
    readNodes(): GraphNode[];
    readChains(): GraphChain[];
    readSessions(): SessionCheckpoint[];
    readCoverage(): CoverageEntry[];
    readSources(): NotesSource[];
    readPositions(): Record<string, Position>;
    appendNode(node: GraphNode): void;
    appendChain(chain: GraphChain): void;
    appendCheckpoint(cp: SessionCheckpoint): void;
    appendCoverage(entry: CoverageEntry): void;
    upsertSource(source: NotesSource): void;
    writePositions(positions: Record<string, Position>): void;
    rewriteLedgers(next: {
        nodes?: GraphNode[];
        chains?: GraphChain[];
        sessions?: SessionCheckpoint[];
        coverage?: CoverageEntry[];
        sources?: NotesSource[];
    }): void;
    deleteNode(nodeId: string): void;
}

export interface SettingsStore {
    get(): PluginSettings;
    save(patch: Partial<PluginSettings>): PluginSettings;
}

export interface LogMistakeInput {
    /** Optional existing mistake ID to increment directly */
    mistakeId?: string;
    category: MistakeCategory;
    topic: string;
    tags?: string[];
    cue: string;
    mistake: string;
    rule: string;
    chatId?: string;
    messageId?: string;
}

export interface LogMistakeResult {
    entry: MistakeEntry;
    merged: boolean;
    previousCount: number;
}

export interface MistakeStore {
    list(opts?: { status?: MistakeStatus | "all"; category?: MistakeCategory | "all" }): MistakeEntry[];
    get(id: string): MistakeEntry | null;
    log(input: LogMistakeInput): LogMistakeResult;
    undoLog(id: string, previousCount: number): boolean;
    setStatus(id: string, status: MistakeStatus): MistakeEntry | null;
    delete(id: string): boolean;
    search(query: string, opts?: { status?: MistakeStatus | "all"; limit?: number }): MistakeEntry[];
}
