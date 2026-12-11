/**
 * Safe Markdown + Universal LaTeX (KaTeX) + Callout renderer using SiYuan's built-in Lute engine.
 *
 * Includes a model-agnostic presentation-time math healer (inspired by LearnHarness's
 * `math-delims.ts`) that repairs:
 *   1. JSON-swallowed backslashes (\f -> form feed in \frac, \t -> tab in \theta, \b -> \beta, \r -> \rho, \n -> \nabla)
 *   2. Over-escaped commands (\\frac, \\\\frac, \\sin, \\alpha) without breaking matrix row breaks
 *   3. Varied delimiters ($$...$$, \[...\], \(...\), $...$, and spaced $ \frac{1}{2} $)
 */

import katex from "katex";

let sharedLute: any = null;
let katexCssInjected = false;

function ensureKatexCss(): void {
    if (katexCssInjected || typeof document === "undefined") return;
    katexCssInjected = true;
    const existing = document.querySelector(
        'link[href*="katex.min.css"], link[href*="katex.css"], #lh-katex-css',
    );
    if (existing) return;
    const link = document.createElement("link");
    link.id = "lh-katex-css";
    link.rel = "stylesheet";
    link.href = "/stage/protyle/js/katex/katex.min.css";
    document.head?.appendChild(link);
}

function getLute(): any {
    if (sharedLute) return sharedLute;
    const win = window as any;
    if (win.Lute && typeof win.Lute.New === "function") {
        try {
            sharedLute = win.Lute.New();
            if (typeof sharedLute.SetInlineMathAllowDigitAfterOpenMarker === "function") {
                sharedLute.SetInlineMathAllowDigitAfterOpenMarker(true);
            }
            return sharedLute;
        } catch {
            sharedLute = null;
        }
    }
    return null;
}

export function escapeHtml(str: string): string {
    return String(str ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

// ─── Universal Model-Agnostic TeX Healer ────────────────────────────────────

const knownCommandCache = new Map<string, boolean>();

function knownTexCommand(name: string): boolean {
    if (!/^[A-Za-z]+$/.test(name)) return false;
    const cached = knownCommandCache.get(name);
    if (cached !== undefined) return cached;
    let known = true;
    try {
        katex.renderToString("\\" + name, { throwOnError: true, trust: false, strict: false });
    } catch (err) {
        known = !String(err).includes("Undefined control sequence: \\" + name);
    }
    knownCommandCache.set(name, known);
    return known;
}

function canParseTex(body: string, displayMode: boolean): boolean {
    try {
        katex.renderToString(body, { throwOnError: true, trust: false, strict: false, displayMode });
        return true;
    } catch {
        return false;
    }
}

const CONTROL_DEBRIS: Record<string, string> = {
    "\b": "\\b",
    "\t": "\\t",
    "\v": "\\v",
    "\f": "\\f",
    "\r": "\\r",
};

/** Stage 1: Restore JSON-swallowed backslashes (\f->\frac, \t->\theta, \b->\beta, \r->\rho, inline \n->\nabla). */
function restoreMathEscapes(body: string, displayMode: boolean): string {
    if (!/[\b\t\n\v\f\r]/.test(body)) return body;
    let out = body.replace(/[\b\t\v\f\r]/g, (char, offset: number) => {
        if (char === "\r" && body[offset + 1] === "\n") return char;
        const suffix = /^[A-Za-z]+/.exec(body.slice(offset + 1))?.[0];
        if (suffix && knownTexCommand(CONTROL_DEBRIS[char]!.slice(1) + suffix)) {
            return CONTROL_DEBRIS[char]!;
        }
        return char;
    });
    if (!displayMode) {
        out = out.replace(/\n([A-Za-z]+)/g, (whole, suffix: string) =>
            knownTexCommand("n" + suffix) ? "\\n" + suffix : whole,
        );
    }
    return out;
}

/** Stage 2: Collapse over-escaped commands (\\frac -> \frac, \\\\frac -> \frac) while preserving valid matrix row breaks. */
function healOverescapedCommands(body: string, displayMode: boolean): string {
    if (!body.includes("\\\\")) return body;
    const recovered = body.replace(/(\\+)([A-Za-z]+|[,;:!|{}%])/g, (whole, run: string, next: string) => {
        if (run.length % 2 !== 0) return whole;
        if (/^[A-Za-z]+$/.test(next)) {
            if (next.length > 1 && knownTexCommand(next)) {
                return "\\" + next;
            }
            return whole;
        }
        // Over-escaped command symbol like \\{ or \\} or \\%
        return "\\" + next;
    });
    if (recovered !== body && !canParseTex(recovered, displayMode) && canParseTex(body, displayMode)) {
        return body;
    }
    return recovered;
}

export function healTexBody(tex: string, displayMode: boolean): string {
    const step1 = restoreMathEscapes(tex, displayMode);
    return healOverescapedCommands(step1, displayMode);
}

function renderTex(tex: string, displayMode: boolean): string {
    ensureKatexCss();
    const cleaned = healTexBody(tex, displayMode).trim();
    if (!cleaned) return "";
    try {
        const html = katex.renderToString(cleaned, {
            displayMode,
            throwOnError: false,
            strict: false,
            trust: false,
            output: "htmlAndMathml",
        });
        return displayMode
            ? `<div class="lh-math-block">${html}</div>`
            : `<span class="lh-math-inline">${html}</span>`;
    } catch {
        return displayMode
            ? `<div class="lh-math-block"><code>${escapeHtml(cleaned)}</code></div>`
            : `<span class="lh-math-inline"><code>${escapeHtml(cleaned)}</code></span>`;
    }
}

/**
 * Extract fenced/inline code spans first so `$` inside code is untouched,
 * then replace `$$...$$`, `\[...\]`, `\(...\)`, and `$...$` (including spaced `$ \frac{1}{2} $`)
 * with placeholders holding pre-rendered KaTeX HTML so Lute cannot mangle LaTeX.
 */
function extractMathPlaceholders(
    input: string,
    forceInline = false,
): { text: string; restore: (html: string) => string } {
    const codeStash: string[] = [];
    const mathStash: string[] = [];

    // 1. Stash fenced code blocks and inline code spans
    let work = input.replace(/```[\s\S]*?```|`[^`\n]+`/g, (m) => {
        const idx = codeStash.length;
        codeStash.push(m);
        return `@@LHCODE${idx}@@`;
    });

    const stashMath = (tex: string, displayMode: boolean): string => {
        const idx = mathStash.length;
        mathStash.push(renderTex(tex, displayMode));
        return `@@LHMATH${idx}@@`;
    };

    // 2. Display vs inline $$...$$: only use displayMode when $$...$$ is standalone on its own line(s);
    //    if embedded mid-sentence (e.g. "where $$x$$ is..."), render inline so no unwanted newlines appear.
    work = work.replace(/\$\$([\s\S]+?)\$\$/g, (match, tex: string, offset: number, full: string) => {
        const before = full.slice(0, offset);
        const after = full.slice(offset + match.length);
        const lineStart = /(?:^|\n)[ \t]*$/.test(before);
        const lineEnd = /^[ \t]*(?:\r?\n|$)/.test(after);
        const isStandalone = !forceInline && ((lineStart && lineEnd) || tex.includes("\n"));
        return stashMath(tex, isStandalone);
    });
    work = work.replace(/\\{1,2}\[([\s\S]+?)\\{1,2}\]/g, (match, tex: string, offset: number, full: string) => {
        const before = full.slice(0, offset);
        const after = full.slice(offset + match.length);
        const lineStart = /(?:^|\n)[ \t]*$/.test(before);
        const lineEnd = /^[ \t]*(?:\r?\n|$)/.test(after);
        const isStandalone = !forceInline && ((lineStart && lineEnd) || tex.includes("\n"));
        return stashMath(tex, isStandalone);
    });

    // 3. Inline math: \(...\) and over-escaped \\(...\\)
    work = work.replace(/\\{1,2}\(([\s\S]+?)\\{1,2}\)/g, (_m, tex) => stashMath(tex, false));

    // 4. Inline math: $...$ (single line; allows inner spaces like "$ \frac{1}{2} $" if it contains math/TeX)
    work = work.replace(/(^|[^\\$])\$([^$\n]+?)\$(?!\$)/g, (match, prefix, tex: string) => {
        const trimmed = tex.trim();
        if (!trimmed) return match;
        // Skip pure currency numbers like "$50" ... "$20"
        if (/^\d[\d,.\s]*$/.test(trimmed)) return match;
        const hasOuterSpace = /^\s|\s$/.test(tex);
        if (hasOuterSpace) {
            // Only treat spaced "$ ... $" as math if it clearly contains TeX commands, math operators, or swallowed escapes
            const looksLikeMath = /[\\^_{}=<>+\-*/\b\t\v\f\r]/.test(tex);
            if (!looksLikeMath) return match;
        }
        return `${prefix}${stashMath(tex, false)}`;
    });

    // 5. Restore stashed code spans before passing to Lute
    work = work.replace(/@@LHCODE(\d+)@@/g, (_m, idx) => codeStash[Number(idx)] ?? "");

    const restore = (html: string): string =>
        html
            .replace(/@@LHMATH(\d+)@@/g, (_m, idx) => mathStash[Number(idx)] ?? "")
            .replace(/<p>\s*(<div class="lh-math-block">[\s\S]*?<\/div>)\s*<\/p>/g, "$1");

    return { text: work, restore };
}

function encodeUtf8Base64(raw: string): string {
    try {
        const bytes = new TextEncoder().encode(raw);
        let bin = "";
        for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
        return btoa(bin);
    } catch {
        return "";
    }
}

function extractVisualPlaceholders(input: string): { text: string; restore: (html: string) => string } {
    const stash: string[] = [];

    // 1. Completed ```visual ... ```, ```mathboard ... ```, ```mermaid ... ```, or ```solvegraph ... ``` fenced blocks
    let work = input.replace(
        /^[ \t]*```(visual|mathboard|mermaid|solvegraph)[ \t]*\r?\n([\s\S]*?)^[ \t]*```[ \t]*$/gim,
        (_m, rawKind: string, body: string) => {
            const kind = rawKind.toLowerCase();
            const trimmed = body.trim();
            if (!trimmed) return "";
            const idx = stash.length;
            const encoded = encodeUtf8Base64(trimmed);
            const label =
                kind === "mermaid"
                    ? "diagram"
                    : kind === "solvegraph"
                      ? "solution flow graph"
                      : "interactive visual";
            stash.push(
                `<div class="lh-visual-mount" data-visual-kind="${escapeHtml(kind)}" data-visual-spec="${escapeHtml(
                    encoded,
                )}"><div class="lh-visual-pending">Rendering ${label}…</div></div>`,
            );
            return `\n@@LHVISUAL${idx}@@\n`;
        },
    );

    // 2. Unclosed trailing ```visual, ```mathboard, ```mermaid, or ```solvegraph fence during live streaming
    work = work.replace(/^[ \t]*```(visual|mathboard|mermaid|solvegraph)[ \t]*\r?\n[\s\S]*$/im, (_m, rawKind: string) => {
        const kind = rawKind.toLowerCase();
        const idx = stash.length;
        const label =
            kind === "mermaid"
                ? "diagram"
                : kind === "solvegraph"
                  ? "solution flow graph"
                  : "interactive visual";
        stash.push(`<div class="lh-visual-pending">Building ${label}…</div>`);
        return `\n@@LHVISUAL${idx}@@\n`;
    });

    const restore = (html: string): string =>
        html
            .replace(/<p>\s*@@LHVISUAL(\d+)@@\s*<\/p>/g, (_m, idx) => stash[Number(idx)] ?? "")
            .replace(/@@LHVISUAL(\d+)@@/g, (_m, idx) => stash[Number(idx)] ?? "");

    return { text: work, restore };
}

function mdFragmentToHtml(fragment: string): string {
    const lute = getLute();
    if (lute && typeof lute.Md2HTML === "function") {
        try {
            return lute.Md2HTML(fragment);
        } catch {
            // Fall through to lightweight fallback
        }
    }
    const paragraphs = fragment.split(/\n{2,}/);
    return paragraphs
        .map((p) => {
            if (
                p.trim().startsWith("@@LHCALLOUT") ||
                p.trim().startsWith("@@LHVISUAL") ||
                p.trim().startsWith("@@LHSOLUTION")
            ) {
                return p;
            }
            const escaped = escapeHtml(p)
                .replace(/\*\*([\s\S]+?)\*\*/g, "<strong>$1</strong>")
                .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
                .replace(/`([^`]+)`/g, "<code>$1</code>")
                .replace(/\n/g, "<br>");
            return `<p>${escaped}</p>`;
        })
        .join("\n");
}

/**
 * Split Markdown into alternating prose segments and completed visual fenced blocks
 * (`visual`, `mathboard`, `mermaid`) so streaming renderers can patch only the trailing
 * prose segment without tearing down already-mounted 3D iframes or diagrams.
 */
export function splitMarkdownVisualSegments(md: string): Array<{ kind: "prose" | "visual"; raw: string }> {
    if (!md) return [];
    const re = /^[ \t]*```(?:visual|mathboard|mermaid|solvegraph)[ \t]*\r?\n[\s\S]*?^[ \t]*```[ \t]*$/gim;
    const out: Array<{ kind: "prose" | "visual"; raw: string }> = [];
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(md)) !== null) {
        if (m.index > last) {
            const prose = md.slice(last, m.index);
            if (prose.trim()) out.push({ kind: "prose", raw: prose });
        }
        out.push({ kind: "visual", raw: m[0] });
        last = m.index + m[0].length;
    }
    if (last < md.length) {
        const tail = md.slice(last);
        if (tail.trim()) out.push({ kind: "prose", raw: tail });
    }
    return out;
}

/** Render markdown + LaTeX text to HTML suitable for `.b3-typography` inside SiYuan. */
export function renderMarkdown(md: string): string {
    if (!md || !md.trim()) return "";

    // Strip any leaked plain-text `[Assistant called tool ...]` lines (including in older saved chats)
    const sanitizedMd = md.replace(/\[Assistant called tool\s+[A-Za-z0-9_.-]+\s+with arguments\s*\{[\s\S]*?\}\s*\]/g, "").trim();
    if (!sanitizedMd) return "";

    // Extract collapsible :::solution ... ::: drawers first so nested math/visuals render cleanly
    // and remain collapsed (spoiler-free) both during streaming and after completion.
    const solutionStash: string[] = [];
    const chevronSvg = `<svg class="lh-solution-drawer__chev" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>`;
    let solutionProtected = sanitizedMd.replace(
        /^[ \t]*:::solution(?:[ \t]+([^\r\n]+))?[ \t]*\r?\n([\s\S]*?)^[ \t]*:::[ \t]*$/gim,
        (_m, customTitle: string | undefined, inner: string) => {
            const title = (customTitle || "").trim() || "Show step-by-step solution";
            const innerHtml = renderMarkdown(inner.trim());
            const idx = solutionStash.length;
            solutionStash.push(
                `<details class="lh-solution-drawer"><summary class="lh-solution-drawer__summary">${chevronSvg}<span class="lh-solution-drawer__title">${escapeHtml(
                    title,
                )}</span><span class="lh-solution-drawer__hint">Click to expand</span></summary><div class="lh-solution-drawer__body">${innerHtml}</div></details>`,
            );
            return `\n@@LHSOLUTION${idx}@@\n`;
        },
    );
    // Unclosed trailing :::solution during live streaming — keep collapsed so the answer is never spoiled
    solutionProtected = solutionProtected.replace(
        /^[ \t]*:::solution(?:[ \t]+([^\r\n]+))?[ \t]*\r?\n([\s\S]*)$/im,
        (_m, customTitle: string | undefined, inner: string) => {
            const title = (customTitle || "").trim() || "Preparing step-by-step solution…";
            const innerHtml = inner.trim() ? renderMarkdown(inner.trim()) : "";
            const idx = solutionStash.length;
            solutionStash.push(
                `<details class="lh-solution-drawer lh-solution-drawer--streaming"><summary class="lh-solution-drawer__summary">${chevronSvg}<span class="lh-solution-drawer__title">${escapeHtml(
                    title,
                )}</span><span class="lh-solution-drawer__hint">Writing…</span></summary><div class="lh-solution-drawer__body">${innerHtml}</div></details>`,
            );
            return `\n@@LHSOLUTION${idx}@@\n`;
        },
    );

    const { text: visualProtected, restore: restoreVisuals } = extractVisualPlaceholders(solutionProtected);
    const { text: mathProtected, restore: restoreMath } = extractMathPlaceholders(visualProtected);

    // Transform SiYuan block references ((id "anchor")) / ((id 'anchor')) / ((id)) into interactive glass pills
    const docIconSvg = `<svg class="lh-svg-icon" viewBox="0 0 24 24" width="12" height="12"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>`;
    const withBlockRefs = mathProtected.replace(
        /\(\((\d{14}-[a-z0-9]{7})(?:\s+(?:"([^"]+)"|'([^']+)'))?\)\)/gi,
        (_m, blockId, dqAnchor, sqAnchor) => {
            const label = dqAnchor || sqAnchor || blockId;
            return `<span class="lh-block-ref" data-action="open-siyuan-doc" data-doc-id="${escapeHtml(
                blockId,
            )}" data-block-ref-id="${escapeHtml(blockId)}" title="SiYuan Block (${escapeHtml(
                blockId,
            )}) — Click to open, hover to preview">${docIconSvg}<span>${escapeHtml(label)}</span></span>`;
        },
    );

    // Transform GitHub-style > [!IMPORTANT] / > [!NOTE] callouts and render full Markdown inside their bodies
    const calloutStash: string[] = [];
    const processed = withBlockRefs.replace(
        /^>[ \t]*\[!(IMPORTANT|NOTE|TIP|WARNING|CAUTION)\][ \t]*\r?\n((?:>.*(?:\r?\n|$))*)/gm,
        (_match, kind: string, body: string) => {
            const cleanBody = String(body)
                .replace(/^>[ \t]?/gm, "")
                .trim();
            const renderedBody = mdFragmentToHtml(cleanBody);
            const idx = calloutStash.length;
            calloutStash.push(
                `<div class="lh-callout lh-callout--${kind.toLowerCase()}"><div class="lh-callout__title">${escapeHtml(
                    kind,
                )}</div><div class="lh-callout__body">${renderedBody}</div></div>`,
            );
            return `\n@@LHCALLOUT${idx}@@\n`;
        },
    );

    const fixAssetImgSrc = (html: string): string =>
        html.replace(/(<img\b[^>]*\bsrc=["'])(?:\.\/)?(assets\/[^"']+["'])/gi, "$1/$2");

    const restoreCallouts = (html: string): string =>
        html
            .replace(/<p>\s*@@LHCALLOUT(\d+)@@\s*<\/p>/g, (_m, idx) => calloutStash[Number(idx)] ?? "")
            .replace(/@@LHCALLOUT(\d+)@@/g, (_m, idx) => calloutStash[Number(idx)] ?? "");

    const restoreSolutions = (html: string): string =>
        html
            .replace(/<p>\s*@@LHSOLUTION(\d+)@@\s*<\/p>/g, (_m, idx) => solutionStash[Number(idx)] ?? "")
            .replace(/@@LHSOLUTION(\d+)@@/g, (_m, idx) => solutionStash[Number(idx)] ?? "");

    const rendered = mdFragmentToHtml(processed);
    return restoreSolutions(restoreVisuals(fixAssetImgSrc(restoreMath(restoreCallouts(rendered)))));
}

/**
 * Render single-line / badge / quote text with full universal KaTeX math healing,
 * forcing all math inline (no block <div>/<p> wrappers) so it fits cleanly inside badges & headers.
 */
export function renderInlineMarkdown(text: string): string {
    if (!text || !text.trim()) return "";
    // Collapse newlines so standalone $$...$$ is rendered inline inside compact badges/quotes
    const singleLine = text.replace(/\s+/g, " ").trim();
    const { text: mathProtected, restore: restoreMath } = extractMathPlaceholders(singleLine, true);
    const formatted = escapeHtml(mathProtected)
        .replace(/\*\*([\s\S]+?)\*\*/g, "<strong>$1</strong>")
        .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
        .replace(/`([^`]+)`/g, "<code>$1</code>");
    return `<span class="lh-inline-prose">${restoreMath(formatted)}</span>`;
}
