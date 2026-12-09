/**
 * STRICT READ-ONLY SiYuan Kernel Client.
 *
 * SECURITY & DESIGN INVARIANT:
 * This module ONLY calls read/search/export endpoints on the SiYuan Kernel API:
 *   - /api/notebook/lsNotebooks
 *   - /api/filetree/listDocsByPath
 *   - /api/filetree/searchDocs
 *   - /api/search/fullTextSearchBlock
 *   - /api/export/exportMdContent
 *   - /api/query/sql (strictly validated to allow SELECT queries ONLY)
 *
 * No create, update, append, rename, or delete endpoints are ever called or exposed.
 */

import { getActiveEditor, insertContent } from "siyuan";

import { fetchSyncPost, type IWebSocketData } from "siyuan";

export interface SiyuanNotebook {
    id: string;
    name: string;
    icon: string;
    closed: boolean;
}

export interface SiyuanDocEntry {
    id: string;
    name: string;
    path: string;
    hPath?: string;
    box?: string;
    subFileCount?: number;
    updated?: string;
}

export interface SiyuanBlockMatch {
    id: string;
    rootId: string;
    box: string;
    hPath: string;
    type: string;
    content: string;
    markdown: string;
    updated: string;
}

export interface SiyuanExportedMd {
    id: string;
    hPath: string;
    content: string;
}

/** Validate that a SQL query is strictly read-only (SELECT only, no mutation keywords). */
export function assertReadOnlySql(sql: string): void {
    const trimmed = sql.trim();
    if (!/^SELECT\b/i.test(trimmed)) {
        throw new Error("Security Violation: Only read-only SELECT SQL queries are permitted.");
    }
    if (/\b(INSERT|UPDATE|DELETE|DROP|ALTER|REPLACE|CREATE|PRAGMA|ATTACH|DETACH|VACUUM)\b/i.test(trimmed)) {
        throw new Error("Security Violation: SQL query contains forbidden non-read-only keywords.");
    }
}

async function postReadOnly<T = any>(url: string, payload: Record<string, unknown> = {}): Promise<T> {
    const allowedEndpoints = new Set([
        "/api/notebook/lsNotebooks",
        "/api/filetree/listDocsByPath",
        "/api/filetree/searchDocs",
        "/api/search/fullTextSearchBlock",
        "/api/export/exportMdContent",
        "/api/query/sql",
    ]);
    if (!allowedEndpoints.has(url)) {
        throw new Error(`Security Violation: Endpoint ${url} is not on the read-only allowlist.`);
    }
    const res: IWebSocketData = await fetchSyncPost(url, payload);
    if (res.code !== 0) {
        throw new Error(`SiYuan API error (${url}): ${res.msg || `code ${res.code}`}`);
    }
    return res.data as T;
}

/** Run a strictly validated read-only SELECT query against SiYuan's SQLite database. */
export async function queryReadOnlySql<T = Record<string, any>>(sql: string): Promise<T[]> {
    assertReadOnlySql(sql);
    const data = await postReadOnly<T[] | null>("/api/query/sql", { stmt: sql });
    return Array.isArray(data) ? data : [];
}

/** Escape a string literal for safe embedding in a SQLite LIKE / equality clause. */
function escapeSqlString(val: string): string {
    return val.replace(/'/g, "''");
}

/** List all open (and optionally closed) SiYuan notebooks. */
export async function listNotebooks(includeClosed = false): Promise<SiyuanNotebook[]> {
    const data = await postReadOnly<{ notebooks?: SiyuanNotebook[] }>("/api/notebook/lsNotebooks");
    const list = data?.notebooks ?? [];
    return includeClosed ? list : list.filter((nb) => !nb.closed);
}

/** List documents inside a notebook at a given tree path (default "/"). */
export async function listDocsByPath(notebookId: string, path = "/"): Promise<SiyuanDocEntry[]> {
    const data = await postReadOnly<{ files?: any[] }>("/api/filetree/listDocsByPath", {
        notebook: notebookId,
        path: path || "/",
    });
    const files = data?.files ?? [];
    return files.map((f) => ({
        id: String(f.id ?? ""),
        name: String(f.name ?? "").replace(/\.sy$/i, ""),
        path: String(f.path ?? ""),
        box: notebookId,
        subFileCount: typeof f.subFileCount === "number" ? f.subFileCount : 0,
        updated: String(f.updated ?? ""),
    }));
}

/** Find SiYuan documents by title, human-readable path (hPath), tag, or alias. */
export async function findNotes(query: string, limit = 25): Promise<SiyuanDocEntry[]> {
    const q = escapeSqlString(query.trim());
    const safeLimit = Math.max(1, Math.min(100, limit));
    const whereClause = q
        ? `WHERE type = 'd' AND (content LIKE '%${q}%' OR hpath LIKE '%${q}%' OR tag LIKE '%${q}%' OR alias LIKE '%${q}%')`
        : `WHERE type = 'd'`;
    const rows = await queryReadOnlySql<{
        id: string;
        box: string;
        path: string;
        hpath: string;
        content: string;
        updated: string;
    }>(`SELECT id, box, path, hpath, content, updated FROM blocks ${whereClause} ORDER BY updated DESC LIMIT ${safeLimit}`);

    return rows.map((r) => ({
        id: r.id,
        name: r.content || r.hpath,
        path: r.path,
        hPath: r.hpath,
        box: r.box,
        updated: r.updated,
    }));
}

/** Full-text search across blocks inside SiYuan notes. Returns block matches with document hPath and markdown. */
export async function grepNotes(
    query: string,
    opts: { notebookId?: string; limit?: number } = {},
): Promise<SiyuanBlockMatch[]> {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const safeLimit = Math.max(1, Math.min(60, opts.limit ?? 20));

    try {
        const res = await postReadOnly<{ blocks?: any[] }>("/api/search/fullTextSearchBlock", {
            query: trimmed,
            method: 0,
            types: {
                document: true,
                heading: true,
                paragraph: true,
                list: true,
                listItem: true,
                codeBlock: true,
                mathBlock: true,
                table: true,
                blockquote: true,
                superBlock: false,
            },
            paths: opts.notebookId ? [opts.notebookId] : [],
            groupBy: 0,
            orderBy: 0,
            page: 1,
            pageSize: safeLimit,
        });
        if (Array.isArray(res?.blocks) && res.blocks.length > 0) {
            return res.blocks.slice(0, safeLimit).map((b) => ({
                id: String(b.id ?? ""),
                rootId: String(b.rootID ?? b.root_id ?? b.id ?? ""),
                box: String(b.box ?? ""),
                hPath: String(b.hPath ?? b.hpath ?? ""),
                type: String(b.type ?? ""),
                content: String(b.content ?? "").replace(/<\/?(mark|em)>/g, ""),
                markdown: String(b.markdown ?? b.content ?? "").replace(/<\/?(mark|em)>/g, ""),
                updated: String(b.updated ?? ""),
            }));
        }
    } catch {
        // Fallback to SQL search if fullTextSearchBlock fails
    }

    const q = escapeSqlString(trimmed);
    const boxFilter = opts.notebookId ? `AND box = '${escapeSqlString(opts.notebookId)}'` : "";
    const rows = await queryReadOnlySql<{
        id: string;
        root_id: string;
        box: string;
        hpath: string;
        type: string;
        content: string;
        markdown: string;
        updated: string;
    }>(
        `SELECT id, root_id, box, hpath, type, content, markdown, updated FROM blocks WHERE (markdown LIKE '%${q}%' OR content LIKE '%${q}%') ${boxFilter} ORDER BY updated DESC LIMIT ${safeLimit}`,
    );

    return rows.map((r) => ({
        id: r.id,
        rootId: r.root_id || r.id,
        box: r.box,
        hPath: r.hpath,
        type: r.type,
        content: r.content,
        markdown: r.markdown || r.content,
        updated: r.updated,
    }));
}

/** Export clean Markdown content of a SiYuan document or block by its ID, plus backlinks/metadata. */
export async function readNoteMarkdown(docOrBlockId: string): Promise<SiyuanExportedMd> {
    const cleanId = docOrBlockId.trim();
    if (!cleanId) {
        throw new Error("A non-empty SiYuan document or block ID is required.");
    }
    const exported = await postReadOnly<{ hPath?: string; content?: string }>("/api/export/exportMdContent", {
        id: cleanId,
    });
    return {
        id: cleanId,
        hPath: String(exported?.hPath ?? ""),
        content: String(exported?.content ?? ""),
    };
}

/** Fetch a single SiYuan block by its ID (read-only). */
export async function getBlockById(blockId: string): Promise<SiyuanBlockMatch | null> {
    const cleanId = escapeSqlString(blockId.trim());
    if (!cleanId) return null;
    const rows = await queryReadOnlySql<{
        id: string;
        root_id: string;
        box: string;
        hpath: string;
        type: string;
        content: string;
        markdown: string;
        updated: string;
    }>(`SELECT id, root_id, box, hpath, type, content, markdown, updated FROM blocks WHERE id = '${cleanId}' LIMIT 1`);
    const r = rows[0];
    if (!r) return null;
    return {
        id: r.id,
        rootId: r.root_id || r.id,
        box: r.box,
        hPath: r.hpath,
        type: r.type,
        content: r.content,
        markdown: r.markdown || r.content,
        updated: r.updated,
    };
}

/** Search SiYuan blocks (docs, headings, paragraphs, code, math) for the chat input block picker. */
export async function searchBlocksForRef(query: string, limit = 15): Promise<SiyuanBlockMatch[]> {
    const trimmed = query.trim();
    const safeLimit = Math.max(1, Math.min(40, limit));
    if (!trimmed) {
        const rows = await queryReadOnlySql<{
            id: string;
            root_id: string;
            box: string;
            hpath: string;
            type: string;
            content: string;
            markdown: string;
            updated: string;
        }>(
            `SELECT id, root_id, box, hpath, type, content, markdown, updated FROM blocks WHERE type IN ('d', 'h', 'p') AND content != '' ORDER BY updated DESC LIMIT ${safeLimit}`,
        );
        return rows.map((r) => ({
            id: r.id,
            rootId: r.root_id || r.id,
            box: r.box,
            hPath: r.hpath,
            type: r.type,
            content: r.content,
            markdown: r.markdown || r.content,
            updated: r.updated,
        }));
    }
    return grepNotes(trimmed, { limit: safeLimit });
}

const IMAGE_EXT_MIME: Record<string, string> = {
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    webp: "image/webp",
    gif: "image/gif",
};

/** Extract unique SiYuan `assets/...` image paths from Markdown, HTML, or SiYuan annotation refs. */
export function extractAssetImagePaths(markdownOrHtml: string): string[] {
    if (!markdownOrHtml) return [];
    const seen = new Set<string>();
    const addIfImage = (raw: string) => {
        const noQuery = raw.trim().split(/[?#]/)[0] ?? "";
        const clean = noQuery.replace(/^\.?\//, "").replace(/^data\//i, "");
        if (!/^assets\//i.test(clean)) return;
        const ext = clean.split(".").pop()?.toLowerCase() ?? "";
        if (!(ext in IMAGE_EXT_MIME)) return;
        seen.add(clean);
    };

    // Match any `assets/...(.png|.jpg|.jpeg|.webp|.gif)` reference across Markdown, HTML, and SiYuan annotations
    for (const m of markdownOrHtml.matchAll(/(?:\/?data\/|\.?\/)?(assets\/[^\s)"'<>`]+\.(?:png|jpe?g|webp|gif))/gi)) {
        if (m[1]) addIfImage(m[1]);
    }
    return Array.from(seen);
}

function arrayBufferToBase64(buf: ArrayBuffer): string {
    const bytes = new Uint8Array(buf);
    const chunkSize = 0x8000;
    let binary = "";
    for (let i = 0; i < bytes.length; i += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
}

/** Read a SiYuan asset image via `/api/file/getFile` (with `/assets/...` fallback) and return a base64 `data:` URL. */
export async function readSiyuanImageDataUrl(assetPath: string): Promise<string | null> {
    const trimmed = assetPath.trim();
    if (!trimmed) return null;
    if (/^data:image\//i.test(trimmed)) return trimmed;

    const clean = trimmed.replace(/^\.?\//, "").replace(/^data\//i, "");
    if (!clean) return null;
    const ext = clean.split(".").pop()?.toLowerCase() ?? "png";
    const mime = IMAGE_EXT_MIME[ext] ?? "image/png";
    const workspacePath = `/data/${clean}`;

    // 1. Try SiYuan Kernel /api/file/getFile
    try {
        const res = await fetch("/api/file/getFile", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ path: workspacePath }),
        });
        if (res.ok) {
            const contentType = res.headers.get("content-type") || "";
            if (!contentType.includes("application/json")) {
                const buf = await res.arrayBuffer();
                if (buf.byteLength > 0 && buf.byteLength <= 5 * 1024 * 1024) {
                    return `data:${mime};base64,${arrayBufferToBase64(buf)}`;
                }
            }
        }
    } catch {
        // fall through to direct /assets/ fetch
    }

    // 2. Fallback: SiYuan's root-relative static asset route (/assets/...)
    try {
        const res = await fetch(`/${clean}`);
        if (res.ok) {
            const contentType = res.headers.get("content-type") || "";
            if (!contentType.includes("text/html") && !contentType.includes("application/json")) {
                const buf = await res.arrayBuffer();
                if (buf.byteLength > 0 && buf.byteLength <= 5 * 1024 * 1024) {
                    return `data:${mime};base64,${arrayBufferToBase64(buf)}`;
                }
            }
        }
    } catch (err) {
        console.warn("[LearnHarness Vision] Failed to read asset image:", clean, err);
    }

    console.warn("[LearnHarness Vision] Could not load image bytes for:", clean);
    return null;
}

/** Resolve up to `maxImages` SiYuan asset paths into `{ path, dataUrl }` entries. */
export async function readSiyuanImages(
    assetPaths: readonly string[],
    maxImages = 12,
): Promise<Array<{ path: string; dataUrl: string }>> {
    const out: Array<{ path: string; dataUrl: string }> = [];
    for (const p of assetPaths.slice(0, maxImages)) {
        const dataUrl = await readSiyuanImageDataUrl(p);
        if (dataUrl) out.push({ path: p, dataUrl });
    }
    return out;
}

/** Return the SiYuan document ID of the currently focused/open editor tab, or null if none. */
export function getActiveSiyuanDocId(): string | null {
    if (typeof document === "undefined") return null;
    const activeTitle = document.querySelector(
        ".layout__wnd--active .protyle:not(.fn__none) .protyle-title, .layout__center .protyle:not(.fn__none) .protyle-title",
    ) as HTMLElement | null;
    return activeTitle?.dataset?.nodeId ?? null;
}

/**
 * Rasterize an SVG element (such as siyuan-perfect-freehand's `<svg id="canvas">`) to a crisp PNG data URL,
 * cropping tightly around its strokes with a clean white background.
 */
async function rasterizeSvgToPng(svg: SVGSVGElement): Promise<string | null> {
    const strokesGroup = (svg.querySelector("#strokes-group") as SVGGElement | null) ?? svg;
    let bbox: DOMRect;
    try {
        bbox = strokesGroup.getBBox();
    } catch {
        return null;
    }
    if (!bbox || bbox.width <= 0 || bbox.height <= 0) {
        return null;
    }

    const pad = 20;
    const minX = bbox.x - pad;
    const minY = bbox.y - pad;
    const width = Math.max(1, Math.ceil(bbox.width + pad * 2));
    const height = Math.max(1, Math.ceil(bbox.height + pad * 2));

    const cloneSvg = svg.cloneNode(true) as SVGSVGElement;
    cloneSvg.querySelector("#pen-cursor")?.remove();
    cloneSvg.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    cloneSvg.setAttribute("viewBox", `${minX} ${minY} ${width} ${height}`);
    cloneSvg.setAttribute("width", String(width));
    cloneSvg.setAttribute("height", String(height));

    const bg = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    bg.setAttribute("x", String(minX));
    bg.setAttribute("y", String(minY));
    bg.setAttribute("width", String(width));
    bg.setAttribute("height", String(height));
    bg.setAttribute("fill", "#ffffff");
    cloneSvg.insertBefore(bg, cloneSvg.firstChild);

    const svgString = new XMLSerializer().serializeToString(cloneSvg);
    const maxDim = 1600;
    const baseScale = Math.min(2, window.devicePixelRatio || 2);
    const fitScale = Math.min(baseScale, maxDim / Math.max(width, height));
    const scale = Math.max(0.5, fitScale);

    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;

    return new Promise<string | null>((resolve) => {
        const img = new Image();
        const blob = new Blob([svgString], { type: "image/svg+xml;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        img.onload = () => {
            try {
                ctx.fillStyle = "#ffffff";
                ctx.fillRect(0, 0, canvas.width, canvas.height);
                ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
                resolve(canvas.toDataURL("image/png"));
            } catch {
                resolve(null);
            } finally {
                URL.revokeObjectURL(url);
            }
        };
        img.onerror = () => {
            URL.revokeObjectURL(url);
            resolve(null);
        };
        img.src = url;
    });
}

/**
 * Capture a live PNG snapshot from a same-origin drawing iframe (e.g. `siyuan-perfect-freehand` `<svg id="canvas">`).
 */
export async function captureIframeDrawingSnapshot(
    iframe: HTMLIFrameElement,
    filename = `freehand-${Date.now().toString(36)}.png`,
): Promise<{ path: string; dataUrl: string } | null> {
    try {
        const doc = iframe.contentDocument;
        if (!doc) return null;

        const svg = (doc.querySelector("svg#canvas") ?? doc.querySelector("svg")) as SVGSVGElement | null;
        if (svg) {
            const dataUrl = await rasterizeSvgToPng(svg);
            if (dataUrl) return { path: filename, dataUrl };
        }

        const canvas = doc.querySelector("canvas") as HTMLCanvasElement | null;
        if (canvas && canvas.width > 0 && canvas.height > 0) {
            const dataUrl = canvas.toDataURL("image/png");
            if (dataUrl && dataUrl.length > 64) return { path: filename, dataUrl };
        }
    } catch {
        // Cross-origin or unloaded iframe
    }
    return null;
}

/**
 * Capture a live PNG snapshot from a drawing/whiteboard block in the currently open SiYuan editor
 * (supports same-origin plugin/widget iframes like `siyuan-perfect-freehand` `<svg id="canvas">`,
 * as well as `<canvas>` elements inside same-origin iframes or directly in the block).
 */
export async function captureBlockDrawingSnapshot(
    blockId: string,
    label = "drawing",
): Promise<{ path: string; dataUrl: string } | null> {
    if (typeof document === "undefined" || !blockId) return null;
    const escapedId = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(blockId) : blockId.replace(/"/g, '\\"');
    const blockEl = document.querySelector(
        `.layout__wnd--active .protyle:not(.fn__none) [data-node-id="${escapedId}"], .protyle:not(.fn__none) [data-node-id="${escapedId}"]`,
    ) as HTMLElement | null;
    if (!blockEl) return null;

    // 1. Check same-origin iframes inside the block (e.g. siyuan-perfect-freehand)
    const iframes = Array.from(blockEl.querySelectorAll("iframe"));
    for (const iframe of iframes) {
        const snap = await captureIframeDrawingSnapshot(iframe, `${label}-${blockId.slice(-6)}.png`);
        if (snap) return snap;
    }

    // 2. Fallback: direct <canvas> inside the block itself
    const directCanvas = blockEl.querySelector("canvas") as HTMLCanvasElement | null;
    if (directCanvas && directCanvas.width > 0 && directCanvas.height > 0) {
        try {
            const dataUrl = directCanvas.toDataURL("image/png");
            if (dataUrl && dataUrl.length > 64) {
                return { path: `${label}-${blockId.slice(-6)}.png`, dataUrl };
            }
        } catch {
            // Tainted canvas; skip
        }
    }

    return null;
}

export interface EditorDrawingBlockInfo {
    blockId: string;
    index: number;
    kind: "iframe-svg" | "iframe-canvas" | "canvas";
    hasInk: boolean;
}

function findOpenProtyleForDoc(docId?: string): HTMLElement | null {
    if (typeof document === "undefined") return null;
    const visibleProtyles = Array.from(document.querySelectorAll(".protyle:not(.fn__none)")) as HTMLElement[];
    if (visibleProtyles.length === 0) return null;

    if (docId) {
        const escapedId = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(docId) : docId.replace(/"/g, '\\"');
        // Prefer an open Protyle whose document root matches docId (active window first)
        const matchingTitle =
            visibleProtyles.find(
                (p) =>
                    p.closest(".layout__wnd--active") &&
                    (p.querySelector(".protyle-title") as HTMLElement | null)?.dataset?.nodeId === docId,
            ) ??
            visibleProtyles.find(
                (p) => (p.querySelector(".protyle-title") as HTMLElement | null)?.dataset?.nodeId === docId,
            );
        if (matchingTitle) return matchingTitle;

        // Fallback: open Protyle containing that block ID
        const matchingBlock = visibleProtyles.find((p) => Boolean(p.querySelector(`[data-node-id="${escapedId}"]`)));
        if (matchingBlock) return matchingBlock;
        return null;
    }

    return (
        (document.querySelector(".layout__wnd--active .protyle:not(.fn__none)") as HTMLElement | null) ??
        (document.querySelector(".layout__center .protyle:not(.fn__none)") as HTMLElement | null) ??
        visibleProtyles[0] ??
        null
    );
}

/**
 * List live freehand / whiteboard drawing blocks currently rendered inside an open SiYuan Protyle editor
 * (such as `siyuan-perfect-freehand` iframe blocks or direct `<canvas>` blocks).
 */
export function listEditorDrawingBlocks(docId?: string): EditorDrawingBlockInfo[] {
    const protyle = findOpenProtyleForDoc(docId);
    if (!protyle) return [];
    const wysiwyg = (protyle.querySelector(".protyle-wysiwyg") as HTMLElement | null) ?? protyle;

    const results: EditorDrawingBlockInfo[] = [];
    const seen = new Set<string>();

    const candidates = Array.from(wysiwyg.querySelectorAll("iframe, canvas")) as HTMLElement[];
    for (const el of candidates) {
        const blockEl = el.closest("[data-node-id]") as HTMLElement | null;
        const blockId = blockEl?.dataset?.nodeId;
        if (!blockId || seen.has(blockId)) continue;

        if (el.tagName === "IFRAME") {
            const iframe = el as HTMLIFrameElement;
            try {
                const doc = iframe.contentDocument;
                if (!doc) continue;
                const svg = (doc.querySelector("svg#canvas") ?? doc.querySelector("svg")) as SVGSVGElement | null;
                if (svg) {
                    const strokesGroup = (svg.querySelector("#strokes-group") as SVGGElement | null) ?? svg;
                    let hasInk = false;
                    try {
                        const bbox = strokesGroup.getBBox();
                        hasInk = Boolean(bbox && bbox.width > 0 && bbox.height > 0);
                    } catch {
                        hasInk = false;
                    }
                    seen.add(blockId);
                    results.push({ blockId, index: results.length + 1, kind: "iframe-svg", hasInk });
                    continue;
                }
                const innerCanvas = doc.querySelector("canvas") as HTMLCanvasElement | null;
                if (innerCanvas && innerCanvas.width > 0 && innerCanvas.height > 0) {
                    seen.add(blockId);
                    results.push({ blockId, index: results.length + 1, kind: "iframe-canvas", hasInk: true });
                }
            } catch {
                // Cross-origin iframe; ignore
            }
        } else if (el.tagName === "CANVAS") {
            const canvas = el as HTMLCanvasElement;
            if (canvas.width > 0 && canvas.height > 0) {
                seen.add(blockId);
                results.push({ blockId, index: results.length + 1, kind: "canvas", hasInk: true });
            }
        }
    }

    return results;
}

/**
 * Capture live PNG snapshots of all freehand / whiteboard drawing blocks currently rendered
 * in the open SiYuan editor for `docId` (or the active open note if omitted).
 */
export async function captureAllEditorDrawingSnapshots(
    docId?: string,
    maxCount = 4,
): Promise<Array<{ blockId: string; path: string; dataUrl: string }>> {
    const blocks = listEditorDrawingBlocks(docId);
    const out: Array<{ blockId: string; path: string; dataUrl: string }> = [];
    for (const blk of blocks) {
        if (out.length >= maxCount) break;
        const snap = await captureBlockDrawingSnapshot(blk.blockId, "freehand");
        if (snap) {
            out.push({ blockId: blk.blockId, path: snap.path, dataUrl: snap.dataUrl });
        }
    }
    return out;
}

/**
 * Insert Markdown into the currently active SiYuan note at the user's last cursor/selection position.
 * Uses SiYuan's official `insertContent` API (which remembers the editor range even after focus moves
 * to the LearnHarness sidebar) with a fallback to `getActiveEditor(false)?.insert(...)`.
 */
export function insertMarkdownAtCursor(markdown: string): { ok: boolean; reason?: string } {
    const clean = markdown.trim();
    if (!clean) {
        return { ok: false, reason: "Nothing to insert." };
    }

    if (typeof insertContent === "function") {
        try {
            const res = insertContent({ data: clean, dataType: "markdown" });
            if (res.status === "inserted") {
                return { ok: true };
            }
            if (res.status === "readonly") {
                return { ok: false, reason: "The active SiYuan note is read-only." };
            }
            if (res.status === "invalid-range" || res.status === "unsupported-range") {
                return { ok: false, reason: "Click inside the active note to place your cursor first." };
            }
            if (res.status === "unsupported-content" || res.status === "empty-content") {
                return { ok: false, reason: "Cannot insert this content at the current cursor position." };
            }
            // Fall through to getActiveEditor fallback on "no-editor"
        } catch (err) {
            console.warn("[LearnHarness] insertContent failed, trying fallback:", err);
        }
    }

    try {
        const editor = typeof getActiveEditor === "function" ? getActiveEditor(false) : undefined;
        if (editor && typeof editor.insert === "function") {
            editor.insert(clean, false, true);
            return { ok: true };
        }
    } catch (err) {
        console.warn("[LearnHarness] Active editor insert fallback failed:", err);
    }

    return { ok: false, reason: "Open a SiYuan note and place your cursor in it first." };
}

