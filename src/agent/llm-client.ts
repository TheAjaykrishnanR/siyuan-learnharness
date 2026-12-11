/**
 * Browser-native Streaming LLM Client backed by SiYuan's built-in AI Providers
 * (`window.siyuan.config.ai.providers`, with legacy `ai.openAI` fallback).
 *
 * Supports all SiYuan AI provider protocols:
 *  - openai (OpenAI Chat Completions API, DeepSeek, OpenRouter, Gemini OpenAI-compat, Ollama, etc.)
 *  - openai-responses (OpenAI Responses API)
 *  - anthropic-messages (Anthropic Messages API)
 *  - gemini-interactions (Google Gemini Interactions API)
 */

import type { Config } from "siyuan";
import type {
    AssistantContentBlock,
    LhAssistantMessage,
    LhMessage,
    UploadedFileAttachment,
} from "../core/contracts";
import { INTERRUPTED_TEXT, newMessageId, resultIdsFrom } from "../core/messages";
import type { PluginSettings, ProviderId } from "../core/ports";
import { randomHex } from "../core/schema";
import type { AgentToolDefinition } from "./tools";

export type SiyuanAiProtocol =
    | "openai"
    | "openai-responses"
    | "anthropic-messages"
    | "gemini-interactions";

export interface SiyuanProviderModel {
    id: string;
    name: string;
    displayName: string;
    contextLength?: number;
}

export interface SiyuanResolvedProvider {
    id: string;
    displayName: string;
    baseUrl: string;
    apiKey: string;
    protocol: SiyuanAiProtocol;
    headers?: Record<string, string>;
    requestTimeout?: number;
    unsupportedAuth: boolean;
    models: SiyuanProviderModel[];
}

export interface ResolvedModelConfig {
    provider: ProviderId;
    providerName: string;
    apiKey: string;
    /** API model name sent on the wire (e.g. "gpt-4o", "deepseek-chat") */
    model: string;
    /** SiYuan model identifier used for selection matching */
    modelId: string;
    /** Human-readable model label */
    modelLabel: string;
    baseUrl: string;
    protocol: SiyuanAiProtocol;
    headers?: Record<string, string>;
    requestTimeout?: number;
    unsupportedAuth?: boolean;
}

function getSiyuanConfig(): Partial<Config.IConf> | undefined {
    return (window as any)?.siyuan?.config as Partial<Config.IConf> | undefined;
}

/** Resolve SiYuan {{secrets.NAME}} and {{vars.NAME}} placeholders if present. */
function resolveSiyuanPlaceholders(raw: string | undefined): string {
    if (!raw) return "";
    if (!raw.includes("{{")) return raw;

    const conf = getSiyuanConfig();
    const secrets = conf?.secrets?.items ?? [];
    const vars = conf?.variables?.items ?? [];

    return raw.replace(/\{\{\s*(secrets|vars)\.([A-Za-z0-9_.-]+)\s*\}\}/g, (match, kind, name) => {
        if (kind === "secrets") {
            const hit = secrets.find((s) => s?.name === name);
            return hit?.value ?? match;
        }
        const hit = vars.find((v) => v?.name === name);
        return hit?.value ?? match;
    });
}

function normalizeProtocol(protocol: string | undefined): SiyuanAiProtocol {
    switch ((protocol || "").trim().toLowerCase()) {
        case "anthropic-messages":
            return "anthropic-messages";
        case "openai-responses":
            return "openai-responses";
        case "gemini-interactions":
            return "gemini-interactions";
        default:
            return "openai";
    }
}

function resolveHeaders(raw?: Record<string, string>): Record<string, string> | undefined {
    if (!raw || typeof raw !== "object") return undefined;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw)) {
        const key = k.trim();
        if (!key || typeof v !== "string") continue;
        out[key] = resolveSiyuanPlaceholders(v);
    }
    return Object.keys(out).length > 0 ? out : undefined;
}

function isLocalEndpoint(baseUrl: string): boolean {
    try {
        const u = new URL(baseUrl);
        return u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "::1" || u.hostname.endsWith(".local");
    } catch {
        return false;
    }
}

/**
 * Read enabled AI providers and models from SiYuan's own AI settings (`window.siyuan.config.ai.providers`).
 * Falls back to legacy `window.siyuan.config.ai.openAI` on older SiYuan versions.
 */
export function getSiyuanAiProviders(): SiyuanResolvedProvider[] {
    const conf = getSiyuanConfig();
    const ai = conf?.ai as (Config.IAI & { openAI?: { apiKey?: string; apiBaseURL?: string; apiModel?: string } }) | undefined;
    const rawProviders = Array.isArray(ai?.providers) ? ai.providers : [];

    const out: SiyuanResolvedProvider[] = [];
    for (const p of rawProviders) {
        if (!p || p.enabled === false) continue;
        const rawModels = Array.isArray(p.models) ? p.models : [];
        const models: SiyuanProviderModel[] = rawModels
            .filter((m) => m && m.enabled !== false && (m.name || m.id))
            .map((m) => {
                const name = String(m.name || m.id || "").trim();
                const id = String(m.id || name).trim();
                const displayName = String(m.displayName || name || id).trim();
                return {
                    id,
                    name,
                    displayName,
                    contextLength: m.contextLength,
                };
            })
            .filter((m) => Boolean(m.name));

        if (models.length === 0) continue;

        const apiKey = resolveSiyuanPlaceholders(p.apiKey).trim();
        const baseUrl = resolveSiyuanPlaceholders(p.baseURL).trim().replace(/\/+$/, "");
        const authType = String(p.authType || "").trim().toLowerCase();
        const unsupportedAuth = Boolean(authType && authType !== "apikey" && authType !== "api_key" && !apiKey);

        out.push({
            id: String(p.id || p.displayName || "provider").trim(),
            displayName: String(p.displayName || p.id || "SiYuan Provider").trim(),
            baseUrl,
            apiKey,
            protocol: normalizeProtocol(p.protocol),
            headers: resolveHeaders(p.headers),
            requestTimeout: typeof p.requestTimeout === "number" && p.requestTimeout > 0 ? p.requestTimeout : undefined,
            unsupportedAuth,
            models,
        });
    }

    // Legacy SiYuan (< multi-provider) fallback: window.siyuan.config.ai.openAI
    if (out.length === 0 && ai?.openAI) {
        const legacy = ai.openAI;
        const apiKey = resolveSiyuanPlaceholders(legacy.apiKey).trim();
        const baseUrl = resolveSiyuanPlaceholders(legacy.apiBaseURL || "https://api.openai.com/v1")
            .trim()
            .replace(/\/+$/, "");
        const modelName = String(legacy.apiModel || "gpt-4o").trim();
        if (apiKey || isLocalEndpoint(baseUrl)) {
            out.push({
                id: "siyuan-openai",
                displayName: "SiYuan OpenAI",
                baseUrl,
                apiKey,
                protocol: "openai",
                unsupportedAuth: false,
                models: [{ id: modelName, name: modelName, displayName: modelName }],
            });
        }
    }

    return out;
}

function matchModelInProvider(
    provider: SiyuanResolvedProvider,
    modelRef: string | undefined,
): SiyuanProviderModel | undefined {
    const ref = (modelRef || "").trim();
    if (!ref) return undefined;
    return provider.models.find(
        (m) =>
            m.id === ref ||
            m.name === ref ||
            `${provider.id}/${m.id}` === ref ||
            `${provider.id}/${m.name}` === ref,
    );
}

function findProviderModelByGlobalId(
    providers: readonly SiyuanResolvedProvider[],
    globalModelId: string | undefined,
): { provider: SiyuanResolvedProvider; model: SiyuanProviderModel } | undefined {
    const ref = (globalModelId || "").trim();
    if (!ref) return undefined;

    for (const p of providers) {
        const m = matchModelInProvider(p, ref);
        if (m) return { provider: p, model: m };
    }
    return undefined;
}

function toResolvedConfig(provider: SiyuanResolvedProvider, model: SiyuanProviderModel): ResolvedModelConfig {
    return {
        provider: provider.id,
        providerName: provider.displayName,
        apiKey: provider.apiKey,
        model: model.name,
        modelId: model.id,
        modelLabel: model.displayName || model.name,
        baseUrl: provider.baseUrl,
        protocol: provider.protocol,
        headers: provider.headers,
        requestTimeout: provider.requestTimeout,
        unsupportedAuth: provider.unsupportedAuth,
    };
}

/**
 * Resolve the active provider & model from SiYuan's AI configuration.
 * Precedence:
 *  1. Chat-level override (`override.provider` / `override.modelId`)
 *  2. LearnHarness remembered picker selection (`settings.activeProvider` / `settings.activeModel`)
 *  3. SiYuan's built-in Agent or Editing default model (`config.ai.agent.modelId` / `config.ai.editing.modelId`)
 *  4. First enabled API-key/local provider & model in SiYuan Settings -> AI
 */
export function resolveModelConfig(
    settings: PluginSettings,
    override?: { provider?: ProviderId; modelId?: string },
): ResolvedModelConfig {
    const providers = getSiyuanAiProviders();
    if (providers.length === 0) {
        return {
            provider: "",
            providerName: "",
            apiKey: "",
            model: "",
            modelId: "",
            modelLabel: "",
            baseUrl: "",
            protocol: "openai",
        };
    }

    const tryPick = (providerId?: string, modelRef?: string): ResolvedModelConfig | null => {
        if (providerId) {
            const p = providers.find((item) => item.id === providerId);
            if (p) {
                const m = matchModelInProvider(p, modelRef) ?? p.models[0];
                if (m) return toResolvedConfig(p, m);
            }
        }
        if (modelRef) {
            const found = findProviderModelByGlobalId(providers, modelRef);
            if (found) return toResolvedConfig(found.provider, found.model);
        }
        return null;
    };

    // 1. Per-chat override
    const fromOverride = tryPick(override?.provider, override?.modelId);
    if (fromOverride) return fromOverride;

    // 2. Remembered LearnHarness picker selection
    const fromSettings = tryPick(settings.activeProvider, settings.activeModel);
    if (fromSettings) return fromSettings;

    // 3. SiYuan's built-in AI Agent / Editing default model
    const aiConf = getSiyuanConfig()?.ai;
    const fromSiyuanDefault =
        findProviderModelByGlobalId(providers, aiConf?.agent?.modelId) ??
        findProviderModelByGlobalId(providers, aiConf?.editing?.modelId);
    if (fromSiyuanDefault && !fromSiyuanDefault.provider.unsupportedAuth) {
        return toResolvedConfig(fromSiyuanDefault.provider, fromSiyuanDefault.model);
    }

    // 4. First usable provider & model
    const preferred = providers.find((p) => !p.unsupportedAuth) ?? providers[0]!;
    return toResolvedConfig(preferred, preferred.models[0]!);
}

interface WireToolCall {
    id: string;
    type: "function";
    function: {
        name: string;
        arguments: string;
    };
    extra_content?: Record<string, unknown>;
}

type WireContentPart =
    | { type: "text"; text: string }
    | { type: "image_url"; image_url: { url: string } }
    | { type: "file"; file: { filename: string; file_data: string } };

interface WireMessage {
    role: "system" | "user" | "assistant" | "tool";
    content?: string | WireContentPart[] | null;
    reasoning_content?: string;
    tool_calls?: WireToolCall[];
    tool_call_id?: string;
}

function supportsVision(config: ResolvedModelConfig): boolean {
    const p = `${config.provider} ${config.providerName} ${config.baseUrl}`.toLowerCase();
    const m = config.model.toLowerCase();
    if (p.includes("deepseek") && (m.includes("deepseek-chat") || m.includes("deepseek-reasoner"))) {
        return false;
    }
    if (m.includes("deepseek-chat") || m.includes("deepseek-reasoner")) return false;
    return true;
}

function buildUserContent(
    text: string,
    images: ReadonlyArray<{ path: string; dataUrl: string }> | undefined,
    includeImages: boolean,
    files?: ReadonlyArray<UploadedFileAttachment>,
): string | WireContentPart[] {
    const hasImages = includeImages && images && images.length > 0;
    const hasFiles = files && files.length > 0;
    if (!hasImages && !hasFiles) return text;

    const parts: WireContentPart[] = [];
    if (text) parts.push({ type: "text", text });

    if (hasFiles) {
        for (const f of files) {
            if (f.textContent !== undefined) {
                parts.push({
                    type: "text",
                    text: `[Attached file: ${f.name}]\n\`\`\`\n${f.textContent}\n\`\`\``,
                });
            } else if (f.dataUrl && includeImages && (f.mimeType === "application/pdf" || f.name.toLowerCase().endsWith(".pdf"))) {
                parts.push({ type: "text", text: `[Attached PDF: ${f.name}]` });
                parts.push({ type: "file", file: { filename: f.name, file_data: f.dataUrl } });
            } else {
                parts.push({
                    type: "text",
                    text: `[Attached file: ${f.name} (${f.mimeType || "binary"}, ${Math.round(f.size / 1024)} KB)]`,
                });
            }
        }
    }

    if (hasImages) {
        for (const img of images) {
            parts.push({ type: "text", text: `[Attached image: ${img.path}]` });
            parts.push({ type: "image_url", image_url: { url: img.dataUrl } });
        }
    }
    return parts.length > 0 ? parts : text;
}

/** Convert LhMessage[] history + systemPrompt into OpenAI-compatible wire messages. */
export function buildWireMessages(
    systemPrompt: string,
    messages: readonly LhMessage[],
    includeReasoningContent: boolean,
    includeImages = true,
): WireMessage[] {
    const out: WireMessage[] = [{ role: "system", content: systemPrompt }];

    for (let i = 0; i < messages.length; i++) {
        const m = messages[i]!;
        if (m.role === "custom") {
            if (m.customType === "plan-block" || m.customType === "problem-dismissed") continue;
            if (m.content.trim().length > 0) {
                const imgs =
                    m.customType === "siyuan-note-context"
                        ? ((m.details as any)?.images as Array<{ path: string; dataUrl: string }> | undefined)
                        : undefined;
                out.push({ role: "user", content: buildUserContent(m.content, imgs, includeImages) });
            }
            continue;
        }
        if (m.role === "user") {
            out.push({ role: "user", content: buildUserContent(m.content, m.images, includeImages, m.files) });
            continue;
        }
        if (m.role === "toolResult") {
            const text = m.content.map((c) => c.text).join("\n");
            out.push({
                role: "tool",
                tool_call_id: m.toolCallId,
                content: text || "{}",
            });
            continue;
        }
        if (m.role === "assistant") {
            if (m.stopReason === "error" || m.stopReason === "aborted") continue;
            const textParts: string[] = [];
            const thinkingParts: string[] = [];
            const toolCalls: WireToolCall[] = [];

            for (const block of m.content) {
                if (block.type === "text" && block.text) textParts.push(block.text);
                else if (block.type === "thinking" && block.thinking) thinkingParts.push(block.thinking);
                else if (block.type === "toolCall") {
                    const wireTc: WireToolCall = {
                        id: block.id,
                        type: "function",
                        function: {
                            name: block.name,
                            arguments: JSON.stringify(block.arguments ?? {}),
                        },
                    };
                    if (block.extraContent) {
                        wireTc.extra_content = block.extraContent;
                    } else if (block.thoughtSignature) {
                        wireTc.extra_content = { google: { thought_signature: block.thoughtSignature } };
                    }
                    toolCalls.push(wireTc);
                }
            }

            const assistantMsg: WireMessage = {
                role: "assistant",
                content: textParts.length > 0 ? textParts.join("\n\n") : "",
            };
            if (includeReasoningContent) {
                assistantMsg.reasoning_content = thinkingParts.join("\n") || "";
            }
            if (toolCalls.length > 0) {
                assistantMsg.tool_calls = toolCalls;
            }
            out.push(assistantMsg);

            // Synthesize interrupted tool results if any toolCall has no matching toolResult in the tail
            if (toolCalls.length > 0) {
                const answered = resultIdsFrom(messages.slice(i + 1));
                for (const tc of toolCalls) {
                    if (!answered.has(tc.id)) {
                        out.push({
                            role: "tool",
                            tool_call_id: tc.id,
                            content: INTERRUPTED_TEXT,
                        });
                    }
                }
            }
        }
    }

    return out;
}

/** Recursively strip unsupported JSON Schema keys if needed by strict endpoints. */
function toWireParameters(schema: unknown): Record<string, unknown> {
    if (!schema || typeof schema !== "object") return { type: "object", properties: {} };
    const clone = JSON.parse(JSON.stringify(schema)) as Record<string, unknown>;
    delete clone.optional;
    return clone;
}

function parseDataUrl(dataUrl: string): { mimeType: string; data: string } | null {
    if (!dataUrl.startsWith("data:")) return null;
    const markerIdx = dataUrl.indexOf(";base64,");
    if (markerIdx === -1) return null;
    const mimeType = dataUrl.slice(5, markerIdx).split(";")[0]?.trim();
    const data = dataUrl.slice(markerIdx + 8);
    if (!mimeType || !data) return null;
    return { mimeType, data };
}

function createThrottledPartialEmitter(
    callbacks: StreamStepCallbacks | undefined,
    intervalMs = 50,
): (build: () => LhAssistantMessage) => void {
    if (!callbacks?.onPartialUpdate) return () => {};
    let lastEmit = 0;
    return (build) => {
        if (callbacks.signal?.aborted) return;
        const now = performance.now();
        if (now - lastEmit < intervalMs) return;
        lastEmit = now;
        callbacks.onPartialUpdate?.(build());
    };
}

export interface StreamStepCallbacks {
    onPartialUpdate?: (partialMessage: LhAssistantMessage) => void;
    signal?: AbortSignal;
}

/**
 * Stream a single model step (text + optional thinking + optional tool calls)
 * using the active SiYuan AI provider and its configured protocol.
 */
export async function streamModelStep(opts: {
    config: ResolvedModelConfig;
    systemPrompt: string;
    messages: readonly LhMessage[];
    tools: Record<string, AgentToolDefinition>;
    callbacks?: StreamStepCallbacks;
}): Promise<LhAssistantMessage> {
    const { config, callbacks } = opts;
    if (callbacks?.signal?.aborted) {
        throw new DOMException("Aborted", "AbortError");
    }
    if (!config.baseUrl || !config.model) {
        throw new Error(
            "No AI provider/model configured. Open SiYuan Settings → AI to add and enable a provider and model.",
        );
    }
    if (config.unsupportedAuth) {
        throw new Error(
            `Provider "${config.providerName}" uses SiYuan account authentication, which is not accessible to frontend plugins. Please select an API-key provider in SiYuan Settings → AI.`,
        );
    }
    if (!config.apiKey && !isLocalEndpoint(config.baseUrl)) {
        throw new Error(
            `Missing API key for SiYuan AI provider "${config.providerName}". Open SiYuan Settings → AI to configure it.`,
        );
    }

    switch (config.protocol) {
        case "anthropic-messages":
            return streamAnthropicMessages(opts);
        case "openai-responses":
            return streamOpenAIResponses(opts);
        case "gemini-interactions":
            return streamGeminiInteractions(opts);
        case "openai":
        default:
            return streamOpenAIChatCompletions(opts);
    }
}

const proxyPreferredOrigins = new Set<string>();

function getUrlOrigin(url: string): string | null {
    try {
        return new URL(url).origin;
    } catch {
        return null;
    }
}

function isAbortError(err: unknown, signal?: AbortSignal): boolean {
    if (signal?.aborted) return true;
    return err instanceof DOMException && err.name === "AbortError";
}

/**
 * Proxy an outbound POST request through SiYuan's kernel (`/api/network/forwardProxy`).
 * Required on Android / iOS WebView (and browser-hosted SiYuan) where strict CORS blocks
 * direct `fetch()` calls to LLM providers, even though SiYuan's own backend connection test works.
 */
async function fetchViaSiyuanProxy(
    endpoint: string,
    headers: Record<string, string>,
    body: Record<string, unknown>,
    config: ResolvedModelConfig,
    signal?: AbortSignal,
): Promise<Response> {
    const contentType = headers["Content-Type"] || headers["content-type"] || "application/json";
    const proxyHeaders = Object.entries(headers)
        .filter(([k]) => k.toLowerCase() !== "content-type")
        .map(([k, v]) => ({ [k]: v }));

    const timeoutMs = config.requestTimeout
        ? Math.max(120_000, config.requestTimeout < 1000 ? config.requestTimeout * 1000 : config.requestTimeout)
        : 180_000;

    const proxyRes = await fetch("/api/network/forwardProxy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            url: endpoint,
            method: "POST",
            timeout: timeoutMs,
            contentType,
            headers: proxyHeaders,
            payloadEncoding: "json",
            payload: body,
            responseEncoding: "text",
        }),
        signal,
    });

    if (!proxyRes.ok) {
        const errText = await proxyRes.text().catch(() => "");
        throw new Error(`SiYuan forwardProxy HTTP error (${proxyRes.status}): ${errText.slice(0, 300)}`);
    }

    const proxyJson = (await proxyRes.json()) as {
        code?: number;
        msg?: string;
        data?: {
            status?: number;
            body?: string;
            contentType?: string;
            headers?: Record<string, string[] | string>;
        };
    };

    if (proxyJson.code !== 0 || !proxyJson.data) {
        throw new Error(`SiYuan forwardProxy error: ${proxyJson.msg || `code ${proxyJson.code ?? "unknown"}`}`);
    }

    const status = typeof proxyJson.data.status === "number" ? proxyJson.data.status : 0;
    const bodyText = typeof proxyJson.data.body === "string" ? proxyJson.data.body : "";
    if (status < 200 || status > 599) {
        throw new Error(
            `LLM API Error (proxy status ${status}): ${bodyText.slice(0, 400) || proxyJson.msg || "No response from provider"}`,
        );
    }

    const rawCt =
        proxyJson.data.contentType ||
        proxyJson.data.headers?.["Content-Type"] ||
        proxyJson.data.headers?.["content-type"];
    const resolvedCt = Array.isArray(rawCt) ? rawCt[0] : rawCt;

    return new Response(bodyText, {
        status,
        headers: {
            "Content-Type": resolvedCt || "text/event-stream",
        },
    });
}

/**
 * Perform an LLM API POST request, using direct `fetch()` for real-time SSE streaming when allowed,
 * and transparently falling back to SiYuan's `/api/network/forwardProxy` when CORS/WebView blocks
 * direct cross-origin requests (e.g. Android/iOS mobile).
 */
async function fetchLlmResponse(
    endpoint: string,
    headers: Record<string, string>,
    body: Record<string, unknown>,
    config: ResolvedModelConfig,
    signal?: AbortSignal,
): Promise<Response> {
    const origin = getUrlOrigin(endpoint);
    if (origin && proxyPreferredOrigins.has(origin)) {
        return fetchViaSiyuanProxy(endpoint, headers, body, config, signal);
    }

    try {
        return await fetch(endpoint, {
            method: "POST",
            headers,
            body: JSON.stringify(body),
            signal,
        });
    } catch (directErr) {
        if (isAbortError(directErr, signal)) {
            throw directErr;
        }
        // Only fall back on network/CORS errors (TypeError: Failed to fetch / Load failed / NetworkError)
        if (!(directErr instanceof TypeError)) {
            throw directErr;
        }
        try {
            const proxied = await fetchViaSiyuanProxy(endpoint, headers, body, config, signal);
            if (origin) {
                proxyPreferredOrigins.add(origin);
            }
            return proxied;
        } catch (proxyErr) {
            if (isAbortError(proxyErr, signal)) {
                throw proxyErr;
            }
            const directMsg = directErr instanceof Error ? directErr.message : String(directErr);
            const proxyMsg = proxyErr instanceof Error ? proxyErr.message : String(proxyErr);
            throw new Error(`Request failed (${directMsg}); SiYuan proxy fallback also failed (${proxyMsg})`);
        }
    }
}

async function readSseStream(
    response: Response,
    signal: AbortSignal | undefined,
    onEvent: (eventType: string, dataStr: string) => void,
): Promise<void> {
    let currentEvent = "";
    const processLine = (rawLine: string) => {
        const line = rawLine.trim();
        if (!line) {
            currentEvent = "";
            return;
        }
        if (line.startsWith("event:")) {
            currentEvent = line.slice(6).trim();
            return;
        }
        if (!line.startsWith("data:")) return;
        const dataStr = line.slice(5).trim();
        if (!dataStr || dataStr === "[DONE]") return;
        onEvent(currentEvent, dataStr);
    };

    const reader = response.body?.getReader();
    if (!reader) {
        // Fallback for environments where synthetic Response.body is unavailable
        const fullText = await response.text();
        if (signal?.aborted) {
            throw new DOMException("Aborted", "AbortError");
        }
        for (const rawLine of fullText.split(/\r?\n/)) {
            processLine(rawLine);
        }
        return;
    }

    const onAbort = () => {
        void reader.cancel().catch(() => {});
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    const decoder = new TextDecoder("utf-8");
    let buffer = "";

    try {
        while (true) {
            if (signal?.aborted) {
                throw new DOMException("Aborted", "AbortError");
            }
            const { done, value } = await reader.read();
            if (signal?.aborted) {
                throw new DOMException("Aborted", "AbortError");
            }
            if (done) break;
            buffer += decoder.decode(value, { stream: true });

            const lines = buffer.split(/\r?\n/);
            buffer = lines.pop() ?? "";

            for (const rawLine of lines) {
                processLine(rawLine);
            }
        }
        buffer += decoder.decode();
        if (buffer.trim()) {
            for (const rawLine of buffer.split(/\r?\n/)) {
                processLine(rawLine);
            }
        }
    } finally {
        signal?.removeEventListener("abort", onAbort);
    }

    if (signal?.aborted) {
        throw new DOMException("Aborted", "AbortError");
    }
}

interface AccumulatedToolCall {
    id: string;
    name: string;
    argsText: string;
    extraContent?: Record<string, unknown>;
    thoughtSignature?: string;
}

/**
 * Fallback parser for models/proxies that emit `[Assistant called tool <name> with arguments {...}]`
 * as plain text instead of structured tool calls.
 */
function recoverTextToolCalls(
    text: string,
): { cleanedText: string; recovered: AccumulatedToolCall[] } {
    const markerRe = /\[Assistant called tool\s+([A-Za-z0-9_.-]+)\s+with arguments\s*/g;
    if (!markerRe.test(text)) {
        return { cleanedText: text, recovered: [] };
    }
    markerRe.lastIndex = 0;

    const recovered: AccumulatedToolCall[] = [];
    const spans: Array<[number, number]> = [];
    let match: RegExpExecArray | null;

    while ((match = markerRe.exec(text)) !== null) {
        const start = match.index;
        const toolName = match[1]!;
        let pos = markerRe.lastIndex;
        while (pos < text.length && /\s/.test(text[pos]!)) pos++;
        if (text[pos] !== "{") continue;

        let depth = 0;
        let inString = false;
        let escaped = false;
        let endJson = -1;
        for (let i = pos; i < text.length; i++) {
            const ch = text[i]!;
            if (inString) {
                if (escaped) escaped = false;
                else if (ch === "\\") escaped = true;
                else if (ch === '"') inString = false;
                continue;
            }
            if (ch === '"') inString = true;
            else if (ch === "{") depth++;
            else if (ch === "}") {
                depth--;
                if (depth === 0) {
                    endJson = i;
                    break;
                }
            }
        }
        if (endJson === -1) continue;
        const argsText = text.slice(pos, endJson + 1);
        let closeBracket = endJson + 1;
        while (closeBracket < text.length && /\s/.test(text[closeBracket]!)) closeBracket++;
        const spanEnd = text[closeBracket] === "]" ? closeBracket + 1 : endJson + 1;

        recovered.push({
            id: `call_${randomHex(6)}`,
            name: toolName,
            argsText,
        });
        spans.push([start, spanEnd]);
        markerRe.lastIndex = spanEnd;
    }

    if (recovered.length === 0) {
        return { cleanedText: text, recovered: [] };
    }

    let cleaned = "";
    let cursor = 0;
    for (const [s, e] of spans) {
        cleaned += text.slice(cursor, s);
        cursor = e;
    }
    cleaned += text.slice(cursor);
    return { cleanedText: cleaned.trim(), recovered };
}

const TEXT_TOOL_CALL_PREFIX = "[Assistant called tool";

/**
 * Strip complete and in-progress `[Assistant called tool ...]` text while streaming
 * so raw JSON tool-call syntax never flashes in the UI before the final snapshot recovers it.
 */
function stripStreamingTextToolCalls(text: string): string {
    let cleaned = text.includes(TEXT_TOOL_CALL_PREFIX)
        ? recoverTextToolCalls(text).cleanedText
        : text;

    // Hide an in-progress `[Assistant called tool ...` tail that hasn't closed yet
    const openIdx = cleaned.indexOf(TEXT_TOOL_CALL_PREFIX);
    if (openIdx !== -1) {
        cleaned = cleaned.slice(0, openIdx);
    } else {
        // Also hide a trailing partial prefix (e.g. "[Assis") so it never flickers token-by-token
        const lastBracket = cleaned.lastIndexOf("[");
        if (lastBracket !== -1) {
            const tail = cleaned.slice(lastBracket);
            if (tail.length < TEXT_TOOL_CALL_PREFIX.length && TEXT_TOOL_CALL_PREFIX.startsWith(tail)) {
                cleaned = cleaned.slice(0, lastBracket);
            }
        }
    }
    return cleaned.trimEnd();
}

function buildAssistantSnapshot(
    messageId: string,
    config: ResolvedModelConfig,
    thinkingAcc: string,
    textAcc: string,
    toolCalls: AccumulatedToolCall[],
    stopReason?: LhAssistantMessage["stopReason"],
): LhAssistantMessage {
    let finalText = textAcc;
    let finalTools = toolCalls;
    let finalStopReason = stopReason;

    if (stopReason !== undefined && finalText.includes(TEXT_TOOL_CALL_PREFIX)) {
        // On final snapshot, always strip plain-text `[Assistant called tool ...]` blocks;
        // if no structured tool calls were emitted, recover them as executable tool calls.
        const { cleanedText, recovered } = recoverTextToolCalls(finalText);
        if (recovered.length > 0) {
            finalText = cleanedText;
            if (!finalTools.some((tc) => Boolean(tc.name))) {
                finalTools = recovered;
                finalStopReason = "toolUse";
            }
        }
    } else if (stopReason === undefined && finalText.includes("[")) {
        // While streaming, always suppress complete or partial `[Assistant called tool ...` blocks
        finalText = stripStreamingTextToolCalls(finalText);
    }

    const content: AssistantContentBlock[] = [];
    if (thinkingAcc.trim().length > 0) {
        content.push({ type: "thinking", thinking: thinkingAcc });
    }
    if (finalText.length > 0) {
        content.push({ type: "text", text: finalText });
    }
    for (const tc of finalTools) {
        if (!tc.name) continue;
        let parsedArgs: Record<string, unknown> = {};
        if (tc.argsText.trim()) {
            try {
                parsedArgs = JSON.parse(tc.argsText);
            } catch {
                // Partial JSON while streaming
            }
        }
        content.push({
            type: "toolCall",
            id: tc.id || `call_${randomHex(6)}`,
            name: tc.name,
            arguments: parsedArgs,
            ...(tc.extraContent ? { extraContent: tc.extraContent } : {}),
            ...(tc.thoughtSignature ? { thoughtSignature: tc.thoughtSignature } : {}),
        });
    }
    return {
        id: messageId,
        role: "assistant",
        content,
        stopReason: finalStopReason,
        model: config.model,
        provider: config.provider,
        timestamp: Date.now(),
    };
}

/** 1. OpenAI Chat Completions protocol (`protocol: "openai"` or omitted) */
async function streamOpenAIChatCompletions(opts: {
    config: ResolvedModelConfig;
    systemPrompt: string;
    messages: readonly LhMessage[];
    tools: Record<string, AgentToolDefinition>;
    callbacks?: StreamStepCallbacks;
}): Promise<LhAssistantMessage> {
    const { config, systemPrompt, messages, tools, callbacks } = opts;

    const isReasoner = config.model.toLowerCase().includes("reasoner");
    const wireMessages = buildWireMessages(systemPrompt, messages, isReasoner, supportsVision(config));

    const toolList = Object.values(tools).map((t) => ({
        type: "function" as const,
        function: {
            name: t.name,
            description: t.description,
            parameters: toWireParameters(t.parameters),
        },
    }));

    const endpoint = config.baseUrl.endsWith("/chat/completions")
        ? config.baseUrl
        : `${config.baseUrl}/chat/completions`;

    const body: Record<string, unknown> = {
        model: config.model,
        messages: wireMessages,
        stream: true,
    };
    if (toolList.length > 0) {
        body.tools = toolList;
    }

    const headers: Record<string, string> = {
        "Content-Type": "application/json",
        ...(config.headers ?? {}),
    };
    if (config.apiKey && !headers.Authorization && !headers.authorization) {
        headers.Authorization = `Bearer ${config.apiKey}`;
    }

    const response = await fetchLlmResponse(endpoint, headers, body, config, callbacks?.signal);

    if (!response.ok) {
        const errText = await response.text().catch(() => "");
        throw new Error(`LLM API Error (${response.status} ${response.statusText}): ${errText.slice(0, 400)}`);
    }

    const messageId = newMessageId();
    let textAcc = "";
    let thinkingAcc = "";
    const toolCallAccumulators = new Map<number, AccumulatedToolCall>();
    const emitPartial = createThrottledPartialEmitter(callbacks);

    await readSseStream(response, callbacks?.signal, (_event, dataStr) => {
        let chunk: any;
        try {
            chunk = JSON.parse(dataStr);
        } catch {
            return;
        }
        const delta = chunk?.choices?.[0]?.delta;
        if (!delta) return;

        if (typeof delta.reasoning_content === "string") {
            thinkingAcc += delta.reasoning_content;
        }
        if (typeof delta.content === "string") {
            textAcc += delta.content;
        }
        if (Array.isArray(delta.tool_calls)) {
            for (const tcDelta of delta.tool_calls) {
                const idx = typeof tcDelta.index === "number" ? tcDelta.index : 0;
                let entry = toolCallAccumulators.get(idx);
                if (!entry) {
                    entry = {
                        id: tcDelta.id || `call_${randomHex(6)}`,
                        name: tcDelta.function?.name || "",
                        argsText: "",
                    };
                    toolCallAccumulators.set(idx, entry);
                } else {
                    if (tcDelta.id) entry.id = tcDelta.id;
                    if (tcDelta.function?.name) entry.name += tcDelta.function.name;
                }
                if (tcDelta.extra_content && typeof tcDelta.extra_content === "object") {
                    entry.extraContent = tcDelta.extra_content;
                    const sig = tcDelta.extra_content?.google?.thought_signature;
                    if (typeof sig === "string" && sig) {
                        entry.thoughtSignature = sig;
                    }
                }
                if (typeof tcDelta.thought_signature === "string" && tcDelta.thought_signature) {
                    entry.thoughtSignature = tcDelta.thought_signature;
                }
                if (typeof tcDelta.function?.arguments === "string") {
                    entry.argsText += tcDelta.function.arguments;
                }
            }
        }

        emitPartial(() =>
            buildAssistantSnapshot(
                messageId,
                config,
                thinkingAcc,
                textAcc,
                Array.from(toolCallAccumulators.values()),
            ),
        );
    });

    const allTools = Array.from(toolCallAccumulators.values());
    const hasToolCalls = allTools.some((tc) => Boolean(tc.name));
    return buildAssistantSnapshot(messageId, config, thinkingAcc, textAcc, allTools, hasToolCalls ? "toolUse" : "stop");
}

/** 2. OpenAI Responses API protocol (`protocol: "openai-responses"`) */
async function streamOpenAIResponses(opts: {
    config: ResolvedModelConfig;
    systemPrompt: string;
    messages: readonly LhMessage[];
    tools: Record<string, AgentToolDefinition>;
    callbacks?: StreamStepCallbacks;
}): Promise<LhAssistantMessage> {
    const { config, systemPrompt, messages, tools, callbacks } = opts;
    const includeImages = supportsVision(config);

    const input: Array<Record<string, unknown>> = [];
    for (let i = 0; i < messages.length; i++) {
        const m = messages[i]!;
        if (m.role === "custom") {
            if (m.customType === "plan-block" || m.customType === "problem-dismissed") continue;
            if (m.content.trim().length > 0) {
                const imgs =
                    m.customType === "siyuan-note-context"
                        ? ((m.details as any)?.images as Array<{ path: string; dataUrl: string }> | undefined)
                        : undefined;
                input.push({ role: "user", content: toResponsesUserContent(m.content, imgs, includeImages) });
            }
            continue;
        }
        if (m.role === "user") {
            input.push({ role: "user", content: toResponsesUserContent(m.content, m.images, includeImages, m.files) });
            continue;
        }
        if (m.role === "toolResult") {
            const text = m.content.map((c) => c.text).join("\n");
            input.push({
                type: "function_call_output",
                call_id: m.toolCallId,
                output: text || "{}",
            });
            continue;
        }
        if (m.role === "assistant") {
            if (m.stopReason === "error" || m.stopReason === "aborted") continue;
            const textParts: string[] = [];
            const toolCalls: Array<{ id: string; name: string; arguments: unknown }> = [];
            for (const block of m.content) {
                if (block.type === "text" && block.text) textParts.push(block.text);
                else if (block.type === "toolCall") {
                    toolCalls.push({ id: block.id, name: block.name, arguments: block.arguments ?? {} });
                }
            }
            if (textParts.length > 0) {
                input.push({ role: "assistant", content: textParts.join("\n\n") });
            }
            for (const tc of toolCalls) {
                input.push({
                    type: "function_call",
                    call_id: tc.id,
                    name: tc.name,
                    arguments: JSON.stringify(tc.arguments),
                });
            }
            if (toolCalls.length > 0) {
                const answered = resultIdsFrom(messages.slice(i + 1));
                for (const tc of toolCalls) {
                    if (!answered.has(tc.id)) {
                        input.push({
                            type: "function_call_output",
                            call_id: tc.id,
                            output: INTERRUPTED_TEXT,
                        });
                    }
                }
            }
        }
    }

    const toolList = Object.values(tools).map((t) => ({
        type: "function" as const,
        name: t.name,
        description: t.description,
        parameters: toWireParameters(t.parameters),
    }));

    const endpoint = config.baseUrl.endsWith("/responses")
        ? config.baseUrl
        : `${config.baseUrl}/responses`;

    const body: Record<string, unknown> = {
        model: config.model,
        instructions: systemPrompt,
        input,
        stream: true,
        store: false,
    };
    if (toolList.length > 0) {
        body.tools = toolList;
    }

    const headers: Record<string, string> = {
        "Content-Type": "application/json",
        ...(config.headers ?? {}),
    };
    if (config.apiKey && !headers.Authorization && !headers.authorization) {
        headers.Authorization = `Bearer ${config.apiKey}`;
    }

    const response = await fetchLlmResponse(endpoint, headers, body, config, callbacks?.signal);

    if (!response.ok) {
        const errText = await response.text().catch(() => "");
        throw new Error(`LLM API Error (${response.status} ${response.statusText}): ${errText.slice(0, 400)}`);
    }

    const messageId = newMessageId();
    let textAcc = "";
    let thinkingAcc = "";
    const toolCallMap = new Map<string, { id: string; name: string; argsText: string }>();
    const emitPartial = createThrottledPartialEmitter(callbacks);

    await readSseStream(response, callbacks?.signal, (eventType, dataStr) => {
        let evt: any;
        try {
            evt = JSON.parse(dataStr);
        } catch {
            return;
        }
        const type = String(evt?.type || eventType || "");
        if (type === "response.output_text.delta" && typeof evt.delta === "string") {
            textAcc += evt.delta;
        } else if (
            (type === "response.reasoning_summary_text.delta" || type === "response.reasoning_text.delta") &&
            typeof evt.delta === "string"
        ) {
            thinkingAcc += evt.delta;
        } else if (type === "response.output_item.added" && evt.item?.type === "function_call") {
            const key = String(evt.item.id || evt.item.call_id || evt.output_index || toolCallMap.size);
            toolCallMap.set(key, {
                id: String(evt.item.call_id || evt.item.id || `call_${randomHex(6)}`),
                name: String(evt.item.name || ""),
                argsText: typeof evt.item.arguments === "string" ? evt.item.arguments : "",
            });
        } else if (type === "response.function_call_arguments.delta" && typeof evt.delta === "string") {
            const key = String(evt.item_id || evt.output_index || "");
            let entry = toolCallMap.get(key);
            if (!entry) {
                entry = { id: key || `call_${randomHex(6)}`, name: "", argsText: "" };
                toolCallMap.set(key, entry);
            }
            entry.argsText += evt.delta;
        } else if (type === "response.output_item.done" && evt.item?.type === "function_call") {
            const key = String(evt.item.id || evt.item.call_id || evt.output_index || "");
            const existing = toolCallMap.get(key);
            toolCallMap.set(key, {
                id: String(evt.item.call_id || existing?.id || `call_${randomHex(6)}`),
                name: String(evt.item.name || existing?.name || ""),
                argsText: typeof evt.item.arguments === "string" ? evt.item.arguments : existing?.argsText || "",
            });
        } else {
            return;
        }

        emitPartial(() =>
            buildAssistantSnapshot(messageId, config, thinkingAcc, textAcc, Array.from(toolCallMap.values())),
        );
    });

    const allTools = Array.from(toolCallMap.values());
    const hasToolCalls = allTools.some((tc) => Boolean(tc.name));
    return buildAssistantSnapshot(messageId, config, thinkingAcc, textAcc, allTools, hasToolCalls ? "toolUse" : "stop");
}

function toResponsesUserContent(
    text: string,
    images: ReadonlyArray<{ path: string; dataUrl: string }> | undefined,
    includeImages: boolean,
    files?: ReadonlyArray<UploadedFileAttachment>,
): string | Array<Record<string, unknown>> {
    const hasImages = includeImages && images && images.length > 0;
    const hasFiles = files && files.length > 0;
    if (!hasImages && !hasFiles) return text;

    const parts: Array<Record<string, unknown>> = [];
    if (text) parts.push({ type: "input_text", text });
    if (hasFiles) {
        for (const f of files) {
            if (f.textContent !== undefined) {
                parts.push({ type: "input_text", text: `[Attached file: ${f.name}]\n\`\`\`\n${f.textContent}\n\`\`\`` });
            } else if (f.dataUrl && includeImages && (f.mimeType === "application/pdf" || f.name.toLowerCase().endsWith(".pdf"))) {
                parts.push({ type: "input_text", text: `[Attached PDF: ${f.name}]` });
                parts.push({ type: "input_file", filename: f.name, file_data: f.dataUrl });
            } else {
                parts.push({
                    type: "input_text",
                    text: `[Attached file: ${f.name} (${f.mimeType || "binary"}, ${Math.round(f.size / 1024)} KB)]`,
                });
            }
        }
    }
    if (hasImages) {
        for (const img of images) {
            parts.push({ type: "input_text", text: `[Attached image: ${img.path}]` });
            parts.push({ type: "input_image", image_url: img.dataUrl });
        }
    }
    return parts.length > 0 ? parts : text;
}

/** 3. Anthropic Messages API protocol (`protocol: "anthropic-messages"`) */
async function streamAnthropicMessages(opts: {
    config: ResolvedModelConfig;
    systemPrompt: string;
    messages: readonly LhMessage[];
    tools: Record<string, AgentToolDefinition>;
    callbacks?: StreamStepCallbacks;
}): Promise<LhAssistantMessage> {
    const { config, systemPrompt, messages, tools, callbacks } = opts;
    const includeImages = supportsVision(config);

    const anthropicMessages: Array<{ role: "user" | "assistant"; content: Array<Record<string, unknown>> }> = [];
    const pushMsg = (role: "user" | "assistant", blocks: Array<Record<string, unknown>>) => {
        if (blocks.length === 0) return;
        const prev = anthropicMessages[anthropicMessages.length - 1];
        if (prev && prev.role === role) {
            prev.content.push(...blocks);
        } else {
            anthropicMessages.push({ role, content: blocks });
        }
    };

    const toUserBlocks = (
        text: string,
        images?: ReadonlyArray<{ path: string; dataUrl: string }>,
        files?: ReadonlyArray<UploadedFileAttachment>,
    ): Array<Record<string, unknown>> => {
        const blocks: Array<Record<string, unknown>> = [];
        if (text) blocks.push({ type: "text", text });
        if (files) {
            for (const f of files) {
                if (f.textContent !== undefined) {
                    blocks.push({ type: "text", text: `[Attached file: ${f.name}]\n\`\`\`\n${f.textContent}\n\`\`\`` });
                } else if (f.dataUrl && includeImages && (f.mimeType === "application/pdf" || f.name.toLowerCase().endsWith(".pdf"))) {
                    const parsed = parseDataUrl(f.dataUrl);
                    if (parsed) {
                        blocks.push({
                            type: "document",
                            source: { type: "base64", media_type: parsed.mimeType, data: parsed.data },
                        });
                    }
                } else {
                    blocks.push({
                        type: "text",
                        text: `[Attached file: ${f.name} (${f.mimeType || "binary"}, ${Math.round(f.size / 1024)} KB)]`,
                    });
                }
            }
        }
        if (includeImages && images) {
            for (const img of images) {
                const parsed = parseDataUrl(img.dataUrl);
                if (parsed) {
                    blocks.push({ type: "text", text: `[Attached image: ${img.path}]` });
                    blocks.push({
                        type: "image",
                        source: { type: "base64", media_type: parsed.mimeType, data: parsed.data },
                    });
                }
            }
        }
        return blocks;
    };

    for (let i = 0; i < messages.length; i++) {
        const m = messages[i]!;
        if (m.role === "custom") {
            if (m.customType === "plan-block" || m.customType === "problem-dismissed") continue;
            if (m.content.trim().length > 0) {
                const imgs =
                    m.customType === "siyuan-note-context"
                        ? ((m.details as any)?.images as Array<{ path: string; dataUrl: string }> | undefined)
                        : undefined;
                pushMsg("user", toUserBlocks(m.content, imgs));
            }
            continue;
        }
        if (m.role === "user") {
            pushMsg("user", toUserBlocks(m.content, m.images, m.files));
            continue;
        }
        if (m.role === "toolResult") {
            const text = m.content.map((c) => c.text).join("\n");
            pushMsg("user", [
                {
                    type: "tool_result",
                    tool_use_id: m.toolCallId,
                    content: text || "{}",
                },
            ]);
            continue;
        }
        if (m.role === "assistant") {
            if (m.stopReason === "error" || m.stopReason === "aborted") continue;
            const blocks: Array<Record<string, unknown>> = [];
            const toolCallIds: string[] = [];
            for (const block of m.content) {
                if (block.type === "text" && block.text) {
                    blocks.push({ type: "text", text: block.text });
                } else if (block.type === "toolCall") {
                    toolCallIds.push(block.id);
                    blocks.push({
                        type: "tool_use",
                        id: block.id,
                        name: block.name,
                        input: block.arguments ?? {},
                    });
                }
            }
            pushMsg("assistant", blocks);

            if (toolCallIds.length > 0) {
                const answered = resultIdsFrom(messages.slice(i + 1));
                for (const id of toolCallIds) {
                    if (!answered.has(id)) {
                        pushMsg("user", [
                            {
                                type: "tool_result",
                                tool_use_id: id,
                                content: INTERRUPTED_TEXT,
                            },
                        ]);
                    }
                }
            }
        }
    }

    const toolList = Object.values(tools).map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: toWireParameters(t.parameters),
    }));

    const base = config.baseUrl.replace(/\/+$/, "");
    const endpoint = base.endsWith("/messages")
        ? base
        : base.endsWith("/v1")
          ? `${base}/messages`
          : `${base}/v1/messages`;

    const body: Record<string, unknown> = {
        model: config.model,
        max_tokens: 8192,
        system: systemPrompt,
        messages: anthropicMessages,
        stream: true,
    };
    if (toolList.length > 0) {
        body.tools = toolList;
    }

    const headers: Record<string, string> = {
        "Content-Type": "application/json",
        "anthropic-version": "2023-06-01",
        "anthropic-dangerous-direct-browser-access": "true",
        ...(config.headers ?? {}),
    };
    if (config.apiKey && !headers["x-api-key"] && !headers["X-Api-Key"]) {
        headers["x-api-key"] = config.apiKey;
    }

    const response = await fetchLlmResponse(endpoint, headers, body, config, callbacks?.signal);

    if (!response.ok) {
        const errText = await response.text().catch(() => "");
        throw new Error(`Anthropic API Error (${response.status} ${response.statusText}): ${errText.slice(0, 400)}`);
    }

    const messageId = newMessageId();
    let textAcc = "";
    let thinkingAcc = "";
    const toolCallMap = new Map<number, { id: string; name: string; argsText: string }>();
    const emitPartial = createThrottledPartialEmitter(callbacks);

    await readSseStream(response, callbacks?.signal, (_event, dataStr) => {
        let evt: any;
        try {
            evt = JSON.parse(dataStr);
        } catch {
            return;
        }
        if (evt?.type === "content_block_start" && evt.content_block?.type === "tool_use") {
            const idx = typeof evt.index === "number" ? evt.index : toolCallMap.size;
            toolCallMap.set(idx, {
                id: String(evt.content_block.id || `call_${randomHex(6)}`),
                name: String(evt.content_block.name || ""),
                argsText: "",
            });
        } else if (evt?.type === "content_block_delta" && evt.delta) {
            if (evt.delta.type === "text_delta" && typeof evt.delta.text === "string") {
                textAcc += evt.delta.text;
            } else if (evt.delta.type === "thinking_delta" && typeof evt.delta.thinking === "string") {
                thinkingAcc += evt.delta.thinking;
            } else if (evt.delta.type === "input_json_delta" && typeof evt.delta.partial_json === "string") {
                const idx = typeof evt.index === "number" ? evt.index : 0;
                const entry = toolCallMap.get(idx);
                if (entry) entry.argsText += evt.delta.partial_json;
            }
        } else {
            return;
        }

        emitPartial(() =>
            buildAssistantSnapshot(messageId, config, thinkingAcc, textAcc, Array.from(toolCallMap.values())),
        );
    });

    const allTools = Array.from(toolCallMap.values());
    const hasToolCalls = allTools.some((tc) => Boolean(tc.name));
    return buildAssistantSnapshot(messageId, config, thinkingAcc, textAcc, allTools, hasToolCalls ? "toolUse" : "stop");
}

/** 4. Google Gemini Interactions API protocol (`protocol: "gemini-interactions"`) */
async function streamGeminiInteractions(opts: {
    config: ResolvedModelConfig;
    systemPrompt: string;
    messages: readonly LhMessage[];
    tools: Record<string, AgentToolDefinition>;
    callbacks?: StreamStepCallbacks;
}): Promise<LhAssistantMessage> {
    const { config, systemPrompt, messages, tools, callbacks } = opts;
    const includeImages = supportsVision(config);

    const turns: Array<{ role: "user" | "model"; content: Array<Record<string, unknown>> }> = [];
    const pushTurn = (role: "user" | "model", parts: Array<Record<string, unknown>>) => {
        if (parts.length === 0) return;
        const prev = turns[turns.length - 1];
        if (prev && prev.role === role) {
            prev.content.push(...parts);
        } else {
            turns.push({ role, content: parts });
        }
    };

    const toUserParts = (
        text: string,
        images?: ReadonlyArray<{ path: string; dataUrl: string }>,
        files?: ReadonlyArray<UploadedFileAttachment>,
    ): Array<Record<string, unknown>> => {
        const parts: Array<Record<string, unknown>> = [];
        if (text) parts.push({ type: "text", text });
        if (files) {
            for (const f of files) {
                if (f.textContent !== undefined) {
                    parts.push({ type: "text", text: `[Attached file: ${f.name}]\n\`\`\`\n${f.textContent}\n\`\`\`` });
                } else if (f.dataUrl && includeImages && (f.mimeType === "application/pdf" || f.name.toLowerCase().endsWith(".pdf"))) {
                    const parsed = parseDataUrl(f.dataUrl);
                    if (parsed) {
                        parts.push({ type: "document", mime_type: parsed.mimeType, data: parsed.data });
                    }
                } else {
                    parts.push({
                        type: "text",
                        text: `[Attached file: ${f.name} (${f.mimeType || "binary"}, ${Math.round(f.size / 1024)} KB)]`,
                    });
                }
            }
        }
        if (includeImages && images) {
            for (const img of images) {
                const parsed = parseDataUrl(img.dataUrl);
                if (parsed) {
                    parts.push({ type: "text", text: `[Attached image: ${img.path}]` });
                    parts.push({ type: "image", mime_type: parsed.mimeType, data: parsed.data });
                }
            }
        }
        return parts;
    };

    for (let i = 0; i < messages.length; i++) {
        const m = messages[i]!;
        if (m.role === "custom") {
            if (m.customType === "plan-block" || m.customType === "problem-dismissed") continue;
            if (m.content.trim().length > 0) {
                const imgs =
                    m.customType === "siyuan-note-context"
                        ? ((m.details as any)?.images as Array<{ path: string; dataUrl: string }> | undefined)
                        : undefined;
                pushTurn("user", toUserParts(m.content, imgs));
            }
            continue;
        }
        if (m.role === "user") {
            pushTurn("user", toUserParts(m.content, m.images, m.files));
            continue;
        }
        if (m.role === "toolResult") {
            const text = m.content.map((c) => c.text).join("\n");
            pushTurn("user", [
                {
                    type: "function_result",
                    call_id: m.toolCallId,
                    name: m.toolName,
                    result: text || "{}",
                },
            ]);
            continue;
        }
        if (m.role === "assistant") {
            if (m.stopReason === "error" || m.stopReason === "aborted") continue;
            const parts: Array<Record<string, unknown>> = [];
            const toolCalls: Array<{ id: string; name: string }> = [];
            for (const block of m.content) {
                if (block.type === "text" && block.text) {
                    parts.push({ type: "text", text: block.text });
                } else if (block.type === "toolCall") {
                    toolCalls.push({ id: block.id, name: block.name });
                    parts.push({
                        type: "function_call",
                        id: block.id,
                        name: block.name,
                        arguments: block.arguments ?? {},
                    });
                }
            }
            pushTurn("model", parts);
            if (toolCalls.length > 0) {
                const answered = resultIdsFrom(messages.slice(i + 1));
                for (const tc of toolCalls) {
                    if (!answered.has(tc.id)) {
                        pushTurn("user", [
                            {
                                type: "function_result",
                                call_id: tc.id,
                                name: tc.name,
                                result: INTERRUPTED_TEXT,
                            },
                        ]);
                    }
                }
            }
        }
    }

    const toolList = Object.values(tools).map((t) => ({
        type: "function" as const,
        name: t.name,
        description: t.description,
        parameters: toWireParameters(t.parameters),
    }));

    const base = config.baseUrl.replace(/\/+$/, "");
    const endpoint = base.endsWith("/interactions") ? `${base}?alt=sse` : `${base}/interactions?alt=sse`;

    const body: Record<string, unknown> = {
        model: config.model,
        system_instruction: systemPrompt,
        input: turns,
        store: false,
        stream: true,
    };
    if (toolList.length > 0) {
        body.tools = toolList;
    }

    const headers: Record<string, string> = {
        "Content-Type": "application/json",
        ...(config.headers ?? {}),
    };
    if (config.apiKey && !headers["x-goog-api-key"]) {
        headers["x-goog-api-key"] = config.apiKey;
    }

    const response = await fetchLlmResponse(endpoint, headers, body, config, callbacks?.signal);

    if (!response.ok) {
        const errText = await response.text().catch(() => "");
        throw new Error(`Gemini API Error (${response.status} ${response.statusText}): ${errText.slice(0, 400)}`);
    }

    const messageId = newMessageId();
    let textAcc = "";
    let thinkingAcc = "";
    const toolCalls: Array<{ id: string; name: string; argsText: string }> = [];
    const emitPartial = createThrottledPartialEmitter(callbacks);

    await readSseStream(response, callbacks?.signal, (_event, dataStr) => {
        let evt: any;
        try {
            evt = JSON.parse(dataStr);
        } catch {
            return;
        }
        const eventType = String(evt?.event_type || evt?.type || "");
        const delta = evt?.delta;
        if (eventType === "content.delta" && delta) {
            if (delta.type === "text" && typeof delta.text === "string") {
                textAcc += delta.text;
            } else if (delta.type === "thought" && typeof delta.thought === "string") {
                thinkingAcc += delta.thought;
            } else if (delta.type === "function_call" && delta.name) {
                toolCalls.push({
                    id: String(delta.id || `call_${randomHex(6)}`),
                    name: String(delta.name),
                    argsText: JSON.stringify(delta.arguments ?? {}),
                });
            }
        } else if (eventType === "interaction.complete" && Array.isArray(evt?.interaction?.outputs)) {
            for (const out of evt.interaction.outputs) {
                if (out?.type === "function_call" && out.name) {
                    const id = String(out.id || `call_${randomHex(6)}`);
                    if (!toolCalls.some((t) => t.id === id)) {
                        toolCalls.push({
                            id,
                            name: String(out.name),
                            argsText: JSON.stringify(out.arguments ?? {}),
                        });
                    }
                }
            }
        } else {
            return;
        }

        emitPartial(() => buildAssistantSnapshot(messageId, config, thinkingAcc, textAcc, toolCalls));
    });

    const hasToolCalls = toolCalls.some((tc) => Boolean(tc.name));
    return buildAssistantSnapshot(messageId, config, thinkingAcc, textAcc, toolCalls, hasToolCalls ? "toolUse" : "stop");
}
