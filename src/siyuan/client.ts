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
 *   - /api/attr/getBlockAttrs
 *
 * No create, update, append, rename, or delete endpoints are ever called or exposed.
 */

import { fetchSyncPost, getActiveEditor, getAllEditor, insertContent, type IProtyle, type IWebSocketData } from "siyuan";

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
        "/api/attr/getBlockAttrs",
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

let lastKnownActiveDocId: string | null = null;

/** Record the latest active SiYuan document ID (e.g. from `switch-protyle` / `loaded-protyle-static` events). */
export function setLastActiveSiyuanDocId(docId: string | null | undefined): void {
    const trimmed = typeof docId === "string" ? docId.trim() : "";
    if (trimmed) {
        lastKnownActiveDocId = trimmed;
    }
}

/**
 * Collect SiYuan's managed Protyle instances via official SDK APIs, active editor first,
 * deduplicated by instance identity.
 */
function getManagedProtyles(): IProtyle[] {
    const out: IProtyle[] = [];
    const seen = new Set<IProtyle>();
    const push = (p: IProtyle | undefined | null) => {
        if (p && !seen.has(p)) {
            seen.add(p);
            out.push(p);
        }
    };

    try {
        if (typeof getActiveEditor === "function") {
            push(getActiveEditor(false)?.protyle);
        }
    } catch {
        // ignore
    }

    try {
        const mobileProtyle = (window as any)?.siyuan?.mobile?.editor?.protyle as IProtyle | undefined;
        push(mobileProtyle);
    } catch {
        // ignore
    }

    try {
        if (typeof getAllEditor === "function") {
            const editors = getAllEditor();
            if (Array.isArray(editors)) {
                for (const ed of editors) {
                    push(ed?.protyle);
                }
            }
        }
    } catch {
        // ignore
    }

    return out;
}

/** Return the SiYuan document ID of the currently focused/open editor tab (desktop & mobile), or null if none. */
export function getActiveSiyuanDocId(): string | null {
    // 1. Official SiYuan `getActiveEditor(false)` API (desktop split-pane + mobile, works when dock has focus)
    try {
        const editorRootId = typeof getActiveEditor === "function" ? getActiveEditor(false)?.protyle?.block?.rootID : undefined;
        if (typeof editorRootId === "string" && editorRootId.trim()) {
            lastKnownActiveDocId = editorRootId.trim();
            return lastKnownActiveDocId;
        }
    } catch {
        // ignore
    }

    // 2. SiYuan Mobile editor runtime instance (works even when the mobile note view is hidden behind the plugin dock)
    try {
        const mobileRootId = (window as any)?.siyuan?.mobile?.editor?.protyle?.block?.rootID;
        if (typeof mobileRootId === "string" && mobileRootId.trim()) {
            lastKnownActiveDocId = mobileRootId.trim();
            return lastKnownActiveDocId;
        }
    } catch {
        // ignore
    }

    // 3. Last tracked active document from official `switch-protyle` / `loaded-protyle-static` events
    if (lastKnownActiveDocId) {
        return lastKnownActiveDocId;
    }

    // 4. Last-resort DOM fallback (desktop active/center panes, mobile `#editor`, or any mounted `.protyle-title`)
    if (typeof document !== "undefined") {
        const fallbackTitle =
            (document.querySelector(".layout__wnd--active .protyle:not(.fn__none) .protyle-title") as HTMLElement | null) ??
            (document.querySelector(".layout__center .protyle:not(.fn__none) .protyle-title") as HTMLElement | null) ??
            (document.querySelector("#editor .protyle-title[data-node-id]") as HTMLElement | null) ??
            (document.querySelector(".protyle:not(.fn__none) .protyle-title[data-node-id]") as HTMLElement | null) ??
            (document.querySelector(".protyle .protyle-title[data-node-id]") as HTMLElement | null);
        const domId = fallbackTitle?.dataset?.nodeId?.trim();
        if (domId) {
            lastKnownActiveDocId = domId;
            return domId;
        }
    }

    return null;
}

interface SavedFreehandStroke {
    points: number[][];
    options?: {
        size?: number;
        color?: string;
    };
}

function parseSavedFreehandStrokes(rawAttr: string | undefined | null): SavedFreehandStroke[] {
    if (!rawAttr || typeof rawAttr !== "string") return [];
    const trimmed = rawAttr.trim();
    if (!trimmed) return [];
    let decoded = trimmed;
    try {
        decoded = decodeURIComponent(trimmed);
    } catch {
        // Already decoded or malformed percent-encoding; try raw string
    }
    try {
        const parsed = JSON.parse(decoded);
        if (!Array.isArray(parsed)) return [];
        return parsed.filter(
            (s): s is SavedFreehandStroke =>
                Boolean(s) && typeof s === "object" && Array.isArray((s as any).points) && (s as any).points.length > 0,
        );
    } catch {
        return [];
    }
}

/**
 * Render `siyuan-perfect-freehand` stroke JSON directly to a crisp PNG data URL on an offscreen canvas.
 * Works regardless of whether the note is open, focused, or scrolled into the viewport.
 */
function rasterizeFreehandStrokesToPng(strokes: SavedFreehandStroke[]): string | null {
    if (typeof document === "undefined" || strokes.length === 0) return null;

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    for (const stroke of strokes) {
        const half = Math.max(1, Number(stroke.options?.size) || 2) / 2;
        for (const pt of stroke.points) {
            if (!Array.isArray(pt) || pt.length < 2) continue;
            const x = Number(pt[0]);
            const y = Number(pt[1]);
            if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
            if (x - half < minX) minX = x - half;
            if (x + half > maxX) maxX = x + half;
            if (y - half < minY) minY = y - half;
            if (y + half > maxY) maxY = y + half;
        }
    }

    if (!Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(maxX) || !Number.isFinite(maxY)) {
        return null;
    }

    const pad = 24;
    const boxX = minX - pad;
    const boxY = minY - pad;
    const width = Math.max(1, Math.ceil(maxX - minX + pad * 2));
    const height = Math.max(1, Math.ceil(maxY - minY + pad * 2));

    const maxDim = 1600;
    const baseScale = Math.min(2, window.devicePixelRatio || 2);
    const fitScale = Math.min(baseScale, maxDim / Math.max(width, height));
    const scale = Math.max(0.5, fitScale);

    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;

    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.save();
    ctx.scale(scale, scale);
    ctx.translate(-boxX, -boxY);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    for (const stroke of strokes) {
        const pts = stroke.points.filter((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]));
        if (pts.length === 0) continue;
        const color = typeof stroke.options?.color === "string" && stroke.options.color ? stroke.options.color : "#000000";
        const size = Math.max(1.5, Number(stroke.options?.size) || 2);

        if (pts.length === 1) {
            ctx.fillStyle = color;
            ctx.beginPath();
            ctx.arc(pts[0]![0]!, pts[0]![1]!, size / 2, 0, Math.PI * 2);
            ctx.fill();
            continue;
        }

        ctx.strokeStyle = color;
        ctx.lineWidth = size;
        ctx.beginPath();
        ctx.moveTo(pts[0]![0]!, pts[0]![1]!);
        if (pts.length === 2) {
            ctx.lineTo(pts[1]![0]!, pts[1]![1]!);
        } else {
            for (let i = 1; i < pts.length - 1; i++) {
                const midX = (pts[i]![0]! + pts[i + 1]![0]!) / 2;
                const midY = (pts[i]![1]! + pts[i + 1]![1]!) / 2;
                ctx.quadraticCurveTo(pts[i]![0]!, pts[i]![1]!, midX, midY);
            }
            const last = pts[pts.length - 1]!;
            ctx.lineTo(last[0]!, last[1]!);
        }
        ctx.stroke();
    }

    ctx.restore();
    try {
        const dataUrl = canvas.toDataURL("image/png");
        return dataUrl && dataUrl.length > 64 ? dataUrl : null;
    } catch {
        return null;
    }
}

async function captureSavedFreehandBlockSnapshot(
    blockId: string,
    label = "drawing",
    prefetchedAttr?: string,
): Promise<{ path: string; dataUrl: string } | null> {
    if (!blockId) return null;
    try {
        let rawAttr = prefetchedAttr;
        if (rawAttr === undefined) {
            const attrs = await postReadOnly<Record<string, string> | null>("/api/attr/getBlockAttrs", { id: blockId });
            rawAttr = attrs?.["custom-perfect-freehand"];
        }
        const strokes = parseSavedFreehandStrokes(rawAttr);
        if (strokes.length === 0) return null;
        const dataUrl = rasterizeFreehandStrokesToPng(strokes);
        if (!dataUrl) return null;
        return { path: `${label}-${blockId.slice(-6)}.png`, dataUrl };
    } catch {
        return null;
    }
}

async function listSavedFreehandBlocks(docId: string): Promise<Array<{ blockId: string; rawAttr: string; hasInk: boolean }>> {
    if (!docId) return [];
    try {
        const safeId = escapeSqlString(docId);
        const rows = await queryReadOnlySql<{ block_id?: string; value?: string }>(
            `SELECT block_id, value FROM attributes WHERE root_id = '${safeId}' AND name = 'custom-perfect-freehand' AND value != '' LIMIT 20`,
        );
        const out: Array<{ blockId: string; rawAttr: string; hasInk: boolean }> = [];
        const seen = new Set<string>();
        for (const r of rows) {
            const bid = String(r.block_id ?? "").trim();
            const val = String(r.value ?? "");
            if (!bid || seen.has(bid)) continue;
            seen.add(bid);
            const strokes = parseSavedFreehandStrokes(val);
            out.push({ blockId: bid, rawAttr: val, hasInk: strokes.length > 0 });
        }
        return out;
    } catch {
        return [];
    }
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
 * Capture a live PNG snapshot from a drawing/whiteboard block in the currently open SiYuan editor,
 * falling back to offscreen rendering from the persisted `custom-perfect-freehand` block attribute
 * so closed notes and scrolled-out blocks work seamlessly as well.
 */
export async function captureBlockDrawingSnapshot(
    blockId: string,
    label = "drawing",
    prefetchedAttr?: string,
): Promise<{ path: string; dataUrl: string } | null> {
    if (!blockId) return null;

    if (typeof document !== "undefined") {
        const escapedId = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(blockId) : blockId.replace(/"/g, '\\"');
        // 1. Prefer official managed Protyle instances (active editor first, then all open editors)
        let blockEl: HTMLElement | null = null;
        for (const p of getManagedProtyles()) {
            const wysiwygEl = p.wysiwyg?.element;
            if (!wysiwygEl) continue;
            const hit = wysiwygEl.querySelector(`[data-node-id="${escapedId}"]`) as HTMLElement | null;
            if (hit) {
                blockEl = hit;
                break;
            }
        }
        // 2. Last-resort DOM fallback scoped to .protyle-wysiwyg (never matches breadcrumbs)
        if (!blockEl) {
            blockEl =
                (document.querySelector(
                    `.layout__wnd--active .protyle:not(.fn__none) .protyle-wysiwyg [data-node-id="${escapedId}"]`,
                ) as HTMLElement | null) ??
                (document.querySelector(
                    `.protyle:not(.fn__none) .protyle-wysiwyg [data-node-id="${escapedId}"]`,
                ) as HTMLElement | null) ??
                (document.querySelector(
                    `#editor .protyle-wysiwyg [data-node-id="${escapedId}"]`,
                ) as HTMLElement | null);
        }

        if (blockEl) {
            // 1. Check same-origin iframes inside the block (including any <protyle-html> Shadow DOM)
            const iframes: HTMLIFrameElement[] = Array.from(blockEl.querySelectorAll("iframe"));
            for (const htmlHost of Array.from(blockEl.querySelectorAll("protyle-html"))) {
                if (htmlHost.shadowRoot) {
                    iframes.push(...Array.from(htmlHost.shadowRoot.querySelectorAll("iframe")));
                }
            }
            for (const iframe of iframes) {
                const snap = await captureIframeDrawingSnapshot(iframe, `${label}-${blockId.slice(-6)}.png`);
                if (snap) return snap;
            }

            // 2. Direct <canvas> inside the block itself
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
        }
    }

    // 3. Fallback: read persisted `custom-perfect-freehand` block attribute via SiYuan's read-only API
    //    and render offscreen (works even when the note is closed, unfocused, or scrolled out of view).
    return captureSavedFreehandBlockSnapshot(blockId, label, prefetchedAttr);
}

export interface EditorDrawingBlockInfo {
    blockId: string;
    index: number;
    kind: "iframe-svg" | "iframe-canvas" | "canvas" | "saved-freehand";
    hasInk: boolean;
}

function findOpenProtyleForDoc(docId?: string): HTMLElement | null {
    // 1. Prefer official managed Protyle instances (active editor first, then all open editors)
    const managed = getManagedProtyles();
    if (managed.length > 0) {
        if (docId) {
            const byRoot = managed.find((p) => p.block?.rootID === docId && p.element);
            if (byRoot?.element) return byRoot.element;

            const escapedId = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(docId) : docId.replace(/"/g, '\\"');
            const byBlock = managed.find((p) =>
                Boolean((p.wysiwyg?.element ?? p.element)?.querySelector(`[data-node-id="${escapedId}"]`)),
            );
            if (byBlock?.element) return byBlock.element;
        } else {
            const firstWithEl = managed.find((p) => Boolean(p.element));
            if (firstWithEl?.element) return firstWithEl.element;
        }
    }

    // 2. Last-resort DOM fallback
    if (typeof document === "undefined") return null;
    const visibleProtyles = Array.from(document.querySelectorAll(".protyle:not(.fn__none)")) as HTMLElement[];
    const candidateProtyles =
        visibleProtyles.length > 0
            ? visibleProtyles
            : (Array.from(document.querySelectorAll("#editor .protyle, .protyle")) as HTMLElement[]);
    if (candidateProtyles.length === 0) return null;

    if (docId) {
        const escapedId = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(docId) : docId.replace(/"/g, '\\"');
        const matchingTitle =
            candidateProtyles.find(
                (p) =>
                    p.closest(".layout__wnd--active") &&
                    (p.querySelector(".protyle-title") as HTMLElement | null)?.dataset?.nodeId === docId,
            ) ??
            candidateProtyles.find(
                (p) => (p.querySelector(".protyle-title") as HTMLElement | null)?.dataset?.nodeId === docId,
            );
        if (matchingTitle) return matchingTitle;

        const matchingBlock = candidateProtyles.find((p) => Boolean(p.querySelector(`[data-node-id="${escapedId}"]`)));
        if (matchingBlock) return matchingBlock;
        return null;
    }

    return (
        (document.querySelector(".layout__wnd--active .protyle:not(.fn__none)") as HTMLElement | null) ??
        (document.querySelector(".layout__center .protyle:not(.fn__none)") as HTMLElement | null) ??
        (document.querySelector("#editor .protyle") as HTMLElement | null) ??
        candidateProtyles[0] ??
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

    const candidates: Array<{ el: HTMLElement; blockEl: HTMLElement | null }> = [];
    for (const el of Array.from(wysiwyg.querySelectorAll("iframe, canvas")) as HTMLElement[]) {
        candidates.push({ el, blockEl: el.closest("[data-node-id]") as HTMLElement | null });
    }
    for (const htmlHost of Array.from(wysiwyg.querySelectorAll("protyle-html"))) {
        if (!htmlHost.shadowRoot) continue;
        const hostBlock = htmlHost.closest("[data-node-id]") as HTMLElement | null;
        for (const el of Array.from(htmlHost.shadowRoot.querySelectorAll("iframe, canvas")) as HTMLElement[]) {
            candidates.push({ el, blockEl: hostBlock });
        }
    }
    for (const { el, blockEl } of candidates) {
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
 * List drawing blocks for a SiYuan note, combining live editor DOM blocks with persisted
 * `custom-perfect-freehand` attributes (so closed or scrolled-away notes are also discovered).
 */
export async function listNoteDrawingBlocks(docId?: string): Promise<EditorDrawingBlockInfo[]> {
    const live = listEditorDrawingBlocks(docId);
    const resolvedDocId = docId ?? getActiveSiyuanDocId() ?? undefined;
    if (!resolvedDocId) return live;

    const saved = await listSavedFreehandBlocks(resolvedDocId);
    const merged = [...live];
    const seen = new Set(live.map((b) => b.blockId));

    for (const s of saved) {
        if (seen.has(s.blockId)) {
            const existing = merged.find((b) => b.blockId === s.blockId);
            if (existing && !existing.hasInk && s.hasInk) {
                existing.hasInk = true;
            }
            continue;
        }
        seen.add(s.blockId);
        merged.push({
            blockId: s.blockId,
            index: merged.length + 1,
            kind: "saved-freehand",
            hasInk: s.hasInk,
        });
    }
    return merged;
}

/**
 * Capture PNG snapshots of all freehand / whiteboard drawing blocks in `docId` (or the active
 * open note if omitted). Uses live editor DOM when available and seamlessly falls back to
 * persisted `custom-perfect-freehand` attributes for closed or offscreen blocks.
 */
export async function captureAllEditorDrawingSnapshots(
    docId?: string,
    maxCount = 4,
): Promise<Array<{ blockId: string; path: string; dataUrl: string }>> {
    const resolvedDocId = docId ?? getActiveSiyuanDocId() ?? undefined;
    const liveBlocks = listEditorDrawingBlocks(resolvedDocId);
    const savedBlocks = resolvedDocId ? await listSavedFreehandBlocks(resolvedDocId) : [];

    const savedAttrById = new Map<string, string>();
    for (const s of savedBlocks) {
        savedAttrById.set(s.blockId, s.rawAttr);
    }

    const orderedIds: string[] = [];
    const seen = new Set<string>();
    for (const blk of liveBlocks) {
        if (!seen.has(blk.blockId)) {
            seen.add(blk.blockId);
            orderedIds.push(blk.blockId);
        }
    }
    for (const s of savedBlocks) {
        if (s.hasInk && !seen.has(s.blockId)) {
            seen.add(s.blockId);
            orderedIds.push(s.blockId);
        }
    }

    const out: Array<{ blockId: string; path: string; dataUrl: string }> = [];
    for (const blockId of orderedIds) {
        if (out.length >= maxCount) break;
        const snap = await captureBlockDrawingSnapshot(blockId, "freehand", savedAttrById.get(blockId));
        if (snap) {
            out.push({ blockId, path: snap.path, dataUrl: snap.dataUrl });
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

