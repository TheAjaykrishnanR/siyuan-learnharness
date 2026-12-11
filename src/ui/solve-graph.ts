/**
 * Interactive High-Level "Concepts → Answer" Solution Flow Graph (`solvegraph`).
 *
 * Styled as an inline sibling of KnowledgeGraphView:
 *   - Clean top-to-bottom layered DAG capturing the overall chain of thought
 *   - Color-coded semantic dots (`cue`, `strategy`, `concept`, `bridge`, `answer`)
 *   - Smooth Bezier directional edges with arrowheads
 *   - Hover path-spotlighting (illuminates full ancestor + descendant reasoning chain)
 *   - Click-to-inspect frosted detail bar with KaTeX math rendering
 */

import { escapeHtml, renderInlineMarkdown } from "./markdown";

export type SolveNodeKind = "cue" | "strategy" | "concept" | "bridge" | "answer";

export interface SolveGraphNode {
    id: string;
    label: string;
    kind: SolveNodeKind;
    detail?: string;
}

export interface SolveGraphEdge {
    from: string;
    to: string;
}

export interface SolveGraphSpec {
    title: string;
    nodes: SolveGraphNode[];
    edges: SolveGraphEdge[];
}

const VALID_KINDS = new Set<SolveNodeKind>(["cue", "strategy", "concept", "bridge", "answer"]);

const KIND_META: Record<SolveNodeKind, { label: string; color: string; bg: string }> = {
    cue: { label: "Cue", color: "#38bdf8", bg: "rgba(56, 189, 248, 0.14)" },
    strategy: { label: "Strategy", color: "#a78bfa", bg: "rgba(167, 139, 250, 0.15)" },
    concept: { label: "Concept", color: "#60a5fa", bg: "rgba(96, 165, 250, 0.14)" },
    bridge: { label: "Bridge", color: "#fbbf24", bg: "rgba(251, 191, 36, 0.14)" },
    answer: { label: "Answer", color: "#34d399", bg: "rgba(52, 211, 153, 0.16)" },
};

function normalizeKind(raw: unknown, isSink: boolean, isRoot: boolean): SolveNodeKind {
    if (typeof raw === "string") {
        const lower = raw.trim().toLowerCase();
        if (VALID_KINDS.has(lower as SolveNodeKind)) return lower as SolveNodeKind;
        if (lower === "target" || lower === "result" || lower === "goal") return "answer";
        if (lower === "law" || lower === "principle" || lower === "formula") return "concept";
        if (lower === "move" || lower === "trick" || lower === "method" || lower === "technique") return "strategy";
        if (lower === "given" || lower === "clue") return "cue";
        if (lower === "step" || lower === "intermediate" || lower === "combine") return "bridge";
    }
    if (isSink) return "answer";
    if (isRoot) return "strategy";
    return "concept";
}

/**
 * Tolerant JSON parser for LLM-emitted `solvegraph` blocks.
 * Repairs trailing commas and unescaped LaTeX backslashes inside strings (e.g. `\vec`, `\rho`, `\frac`).
 */
export function parseSolveGraphSpec(raw: string): SolveGraphSpec | null {
    const trimmed = raw.trim().replace(/,\s*([}\]])/g, "$1");
    let parsed: any = null;
    try {
        parsed = JSON.parse(trimmed);
    } catch {
        // Attempt to heal single-escaped LaTeX commands inside JSON strings (e.g. "\vec" -> "\\vec")
        const healed = trimmed.replace(/\\(?!["\\/bfnrtu])/g, "\\\\");
        try {
            parsed = JSON.parse(healed);
        } catch {
            return null;
        }
    }

    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.nodes) || parsed.nodes.length === 0) {
        return null;
    }

    const rawEdges: SolveGraphEdge[] = Array.isArray(parsed.edges)
        ? parsed.edges
              .map((e: any) => ({
                  from: String(e?.from ?? e?.source ?? "").trim(),
                  to: String(e?.to ?? e?.target ?? "").trim(),
              }))
              .filter((e: SolveGraphEdge) => e.from && e.to && e.from !== e.to)
        : [];

    const hasOutgoing = new Set(rawEdges.map((e) => e.from));
    const hasIncoming = new Set(rawEdges.map((e) => e.to));

    const seenIds = new Set<string>();
    const nodes: SolveGraphNode[] = [];
    for (let i = 0; i < parsed.nodes.length; i++) {
        const n = parsed.nodes[i];
        if (!n || typeof n !== "object") continue;
        const id = String(n.id ?? `n${i + 1}`).trim();
        if (!id || seenIds.has(id)) continue;
        seenIds.add(id);
        const label = String(n.label ?? n.title ?? n.name ?? id).trim();
        if (!label) continue;
        const detail = typeof n.detail === "string" && n.detail.trim() ? n.detail.trim() : undefined;
        const isRoot = !hasIncoming.has(id);
        const isSink = !hasOutgoing.has(id) && parsed.nodes.length > 1;
        nodes.push({
            id,
            label,
            kind: normalizeKind(n.kind ?? n.type, isSink, isRoot),
            detail,
        });
    }

    if (nodes.length === 0) return null;
    const validIds = new Set(nodes.map((n) => n.id));
    const edges = rawEdges.filter((e) => validIds.has(e.from) && validIds.has(e.to));

    return {
        title: typeof parsed.title === "string" && parsed.title.trim() ? parsed.title.trim() : "Solution Flow",
        nodes,
        edges,
    };
}

/** Export a `SolveGraphSpec` as a clean Mermaid flowchart for inserting into a SiYuan note. */
export function solveGraphToMermaid(spec: SolveGraphSpec): string {
    const safeId = (id: string, idx: number) => {
        const clean = id.replace(/[^a-zA-Z0-9_]/g, "_");
        return /^[a-zA-Z]/.test(clean) ? clean : `n_${idx}_${clean}`;
    };
    const idMap = new Map<string, string>();
    spec.nodes.forEach((n, i) => idMap.set(n.id, safeId(n.id, i)));

    const lines: string[] = ["flowchart TD"];
    for (const n of spec.nodes) {
        const sid = idMap.get(n.id)!;
        const cleanLabel = n.label.replace(/"/g, "'");
        lines.push(`    ${sid}["${cleanLabel}"]`);
    }
    for (const e of spec.edges) {
        const f = idMap.get(e.from);
        const t = idMap.get(e.to);
        if (f && t) lines.push(`    ${f} --> ${t}`);
    }
    return lines.join("\n");
}

interface PositionedNode {
    node: SolveGraphNode;
    rank: number;
    x: number;
    y: number;
    r: number;
    labelW: number;
    lines: string[];
}

function wrapLabel(text: string, maxCharsPerLine = 22): string[] {
    const words = text.trim().split(/\s+/);
    const lines: string[] = [];
    let cur = "";
    for (const w of words) {
        if (!cur) {
            cur = w;
        } else if (cur.length + 1 + w.length <= maxCharsPerLine) {
            cur += " " + w;
        } else {
            lines.push(cur);
            cur = w;
        }
    }
    if (cur) lines.push(cur);
    return lines.length > 0 ? lines.slice(0, 2) : [text];
}

function computeLayout(spec: SolveGraphSpec): {
    nodes: PositionedNode[];
    byId: Map<string, PositionedNode>;
    width: number;
    height: number;
} {
    const parents = new Map<string, string[]>();
    const children = new Map<string, string[]>();
    for (const n of spec.nodes) {
        parents.set(n.id, []);
        children.set(n.id, []);
    }
    for (const e of spec.edges) {
        parents.get(e.to)?.push(e.from);
        children.get(e.from)?.push(e.to);
    }

    // Longest-path rank assignment (cycle-safe)
    const rankMap = new Map<string, number>();
    const visiting = new Set<string>();
    const getRank = (id: string): number => {
        if (rankMap.has(id)) return rankMap.get(id)!;
        if (visiting.has(id)) return 0;
        visiting.add(id);
        const ps = parents.get(id) ?? [];
        const r = ps.length === 0 ? 0 : Math.max(...ps.map((p) => getRank(p) + 1));
        visiting.delete(id);
        rankMap.set(id, r);
        return r;
    };
    for (const n of spec.nodes) getRank(n.id);

    const maxRank = Math.max(0, ...Array.from(rankMap.values()));
    const ranks: SolveGraphNode[][] = Array.from({ length: maxRank + 1 }, (): SolveGraphNode[] => []);
    for (const n of spec.nodes) {
        ranks[rankMap.get(n.id) ?? 0]!.push(n);
    }

    // Order each rank by average parent index to minimize edge crossings
    const orderIdx = new Map<string, number>();
    ranks.forEach((row, rIdx) => {
        if (rIdx > 0 && row.length > 1) {
            row.sort((a, b) => {
                const pa = parents.get(a.id) ?? [];
                const pb = parents.get(b.id) ?? [];
                const avgA = pa.length ? pa.reduce((s, id) => s + (orderIdx.get(id) ?? 0), 0) / pa.length : 0;
                const avgB = pb.length ? pb.reduce((s, id) => s + (orderIdx.get(id) ?? 0), 0) / pb.length : 0;
                return avgA - avgB;
            });
        }
        row.forEach((n, i) => orderIdx.set(n.id, i));
    });

    const DOT_R = 6.8;
    const PAD_X = 32;
    const PAD_TOP = 26;
    const PAD_BOTTOM = 22;
    const GAP_X = 28;
    const RANK_STEP_Y = 74;

    const dims = new Map<string, { labelW: number; lines: string[] }>();
    for (const n of spec.nodes) {
        const lines = wrapLabel(n.label, 20);
        const maxLen = Math.max(...lines.map((l) => l.length));
        const labelW = Math.max(96, Math.min(168, Math.round(maxLen * 6.8 + 14)));
        dims.set(n.id, { labelW, lines });
    }

    const rowWidths = ranks.map((row) => {
        if (row.length === 0) return 0;
        const sumW = row.reduce((s, n) => s + dims.get(n.id)!.labelW, 0);
        return sumW + GAP_X * (row.length - 1);
    });
    const contentWidth = Math.max(300, ...rowWidths);
    const totalWidth = contentWidth + PAD_X * 2;

    const positioned: PositionedNode[] = [];
    const byId = new Map<string, PositionedNode>();

    ranks.forEach((row, rIdx) => {
        if (row.length === 0) return;
        const rowW = rowWidths[rIdx]!;
        let curX = (totalWidth - rowW) / 2;
        const cy = PAD_TOP + rIdx * RANK_STEP_Y;

        for (const n of row) {
            const d = dims.get(n.id)!;
            const pn: PositionedNode = {
                node: n,
                rank: rIdx,
                x: curX + d.labelW / 2,
                y: cy,
                r: DOT_R,
                labelW: d.labelW,
                lines: d.lines,
            };
            positioned.push(pn);
            byId.set(n.id, pn);
            curX += d.labelW + GAP_X;
        }
    });

    const lastRow = ranks[ranks.length - 1] ?? [];
    const lastLines = lastRow.length ? Math.max(...lastRow.map((n) => dims.get(n.id)!.lines.length)) : 1;
    const totalHeight = PAD_TOP + maxRank * RANK_STEP_Y + DOT_R + 14 + lastLines * 14 + PAD_BOTTOM;
    return { nodes: positioned, byId, width: totalWidth, height: totalHeight };
}

function collectReasoningPath(
    startId: string,
    edges: SolveGraphEdge[],
): { nodeIds: Set<string>; edgeKeys: Set<string> } {
    const nodeIds = new Set<string>([startId]);
    const edgeKeys = new Set<string>();

    // Walk upstream (ancestors)
    const upQueue = [startId];
    while (upQueue.length > 0) {
        const cur = upQueue.shift()!;
        for (const e of edges) {
            if (e.to === cur) {
                edgeKeys.add(`${e.from}->${e.to}`);
                if (!nodeIds.has(e.from)) {
                    nodeIds.add(e.from);
                    upQueue.push(e.from);
                }
            }
        }
    }

    // Walk downstream (descendants)
    const downQueue = [startId];
    while (downQueue.length > 0) {
        const cur = downQueue.shift()!;
        for (const e of edges) {
            if (e.from === cur) {
                edgeKeys.add(`${e.from}->${e.to}`);
                if (!nodeIds.has(e.to)) {
                    nodeIds.add(e.to);
                    downQueue.push(e.to);
                }
            }
        }
    }

    return { nodeIds, edgeKeys };
}

let solveGraphSeq = 0;

export function mountSolveGraph(
    host: HTMLElement,
    spec: SolveGraphSpec,
    opts: { expanded?: boolean } = {},
): { dispose: () => void } {
    const uid = `lh-sg-${++solveGraphSeq}`;
    const layout = computeLayout(spec);
    const hasAnyDetail = spec.nodes.some((n) => Boolean(n.detail));

    const usedKinds = Array.from(new Set(spec.nodes.map((n) => n.kind)));

    const edgesSvg = spec.edges
        .map((e) => {
            const s = layout.byId.get(e.from);
            const t = layout.byId.get(e.to);
            if (!s || !t) return "";
            const dx = t.x - s.x;
            const dy = t.y - s.y;
            const dist = Math.hypot(dx, dy) || 1;
            const ux = dx / dist;
            const uy = dy / dist;
            // Start at source dot edge, end just outside target dot so arrowhead kisses the dot cleanly
            const x1 = s.x + ux * (s.r + 2);
            const y1 = s.y + uy * (s.r + 2);
            const x2 = t.x - ux * (t.r + 5);
            const y2 = t.y - uy * (t.r + 5);
            const key = `${e.from}->${e.to}`;
            return `<line class="lh-sg-edge" data-edge="${escapeHtml(key)}" x1="${x1.toFixed(1)}" y1="${y1.toFixed(
                1,
            )}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" marker-end="url(#${uid}-arrow)" />`;
        })
        .join("");

    const nodesSvg = layout.nodes
        .map((pn) => {
            const meta = KIND_META[pn.node.kind];
            const labelStartY = pn.y + pn.r + 15;
            const tspans = pn.lines
                .map(
                    (line, idx) =>
                        `<tspan x="${pn.x.toFixed(1)}" y="${(labelStartY + idx * 14).toFixed(1)}">${escapeHtml(
                            line,
                        )}</tspan>`,
                )
                .join("");

            return `
                <g class="lh-sg-node ${pn.node.detail ? "lh-sg-node--inspectable" : ""}" data-node-id="${escapeHtml(
                    pn.node.id,
                )}" data-kind="${pn.node.kind}" tabindex="0" role="button" aria-label="${escapeHtml(pn.node.label)}">
                    <circle class="lh-sg-node__hit" cx="${pn.x.toFixed(1)}" cy="${pn.y.toFixed(1)}" r="22" />
                    <circle class="lh-sg-node__ambient" cx="${pn.x.toFixed(1)}" cy="${pn.y.toFixed(1)}" r="22" fill="${
                        meta.color
                    }" />
                    <circle class="lh-sg-node__ring" cx="${pn.x.toFixed(1)}" cy="${pn.y.toFixed(1)}" r="${
                        pn.r + 4.5
                    }" style="stroke:${meta.color}" />
                    <circle class="lh-sg-node__dot" cx="${pn.x.toFixed(1)}" cy="${pn.y.toFixed(1)}" r="${
                        pn.r
                    }" fill="${meta.color}" />
                    <text class="lh-sg-node__label" text-anchor="middle">${tspans}</text>
                </g>
            `;
        })
        .join("");

    const legendHtml = usedKinds
        .map((k) => {
            const m = KIND_META[k];
            return `<span class="lh-sg-legend__item"><span class="lh-sg-legend__dot" style="background:${m.color}"></span>${m.label}</span>`;
        })
        .join("");

    host.innerHTML = `
        <div class="lh-sg ${opts.expanded ? "lh-sg--expanded" : ""}">
            <div class="lh-sg__stage">
                <svg class="lh-sg__svg" viewBox="0 0 ${layout.width} ${layout.height}" preserveAspectRatio="xMidYMid meet">
                    <defs>
                        <marker id="${uid}-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                            <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" class="lh-sg-arrow-head" />
                        </marker>
                        <marker id="${uid}-arrow-hi" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
                            <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" class="lh-sg-arrow-head lh-sg-arrow-head--hi" />
                        </marker>
                    </defs>
                    <g class="lh-sg__edges">${edgesSvg}</g>
                    <g class="lh-sg__nodes">${nodesSvg}</g>
                </svg>
            </div>
            <div class="lh-sg__footer">
                <div class="lh-sg-legend">${legendHtml}</div>
                ${hasAnyDetail ? `<span class="lh-sg__hint">Click a node for details</span>` : ""}
            </div>
            <div class="lh-sg__inspector fn__none"></div>
        </div>
    `;

    const svgEl = host.querySelector<SVGSVGElement>(".lh-sg__svg")!;
    const inspectorEl = host.querySelector<HTMLElement>(".lh-sg__inspector")!;
    const nodeMap = new Map(spec.nodes.map((n) => [n.id, n]));

    let hoveredId: string | null = null;
    let selectedId: string | null = null;

    const applyHighlight = () => {
        const focusId = hoveredId ?? selectedId;
        const nodeEls = svgEl.querySelectorAll<SVGGElement>(".lh-sg-node");
        const edgeEls = svgEl.querySelectorAll<SVGLineElement>(".lh-sg-edge");

        if (!focusId) {
            nodeEls.forEach((el) => {
                el.classList.remove("lh-sg-node--dim", "lh-sg-node--active", "lh-sg-node--selected");
            });
            edgeEls.forEach((el) => {
                el.classList.remove("lh-sg-edge--dim", "lh-sg-edge--active");
                el.setAttribute("marker-end", `url(#${uid}-arrow)`);
            });
            return;
        }

        const { nodeIds, edgeKeys } = collectReasoningPath(focusId, spec.edges);
        nodeEls.forEach((el) => {
            const id = el.dataset.nodeId || "";
            const inPath = nodeIds.has(id);
            el.classList.toggle("lh-sg-node--dim", !inPath);
            el.classList.toggle("lh-sg-node--active", inPath);
            el.classList.toggle("lh-sg-node--selected", id === selectedId);
        });
        edgeEls.forEach((el) => {
            const key = el.dataset.edge || "";
            const inPath = edgeKeys.has(key);
            el.classList.toggle("lh-sg-edge--dim", !inPath);
            el.classList.toggle("lh-sg-edge--active", inPath);
            el.setAttribute("marker-end", inPath ? `url(#${uid}-arrow-hi)` : `url(#${uid}-arrow)`);
        });
    };

    const renderInspector = () => {
        if (!selectedId) {
            inspectorEl.classList.add("fn__none");
            inspectorEl.innerHTML = "";
            return;
        }
        const n = nodeMap.get(selectedId);
        if (!n) {
            inspectorEl.classList.add("fn__none");
            return;
        }
        const meta = KIND_META[n.kind];
        inspectorEl.classList.remove("fn__none");
        inspectorEl.innerHTML = `
            <div class="lh-sg__inspector-head">
                <span class="lh-sg__inspector-badge" style="color:${meta.color};background:${meta.bg};">${meta.label}</span>
                <span class="lh-sg__inspector-title">${escapeHtml(n.label)}</span>
                <button type="button" class="lh-sg__inspector-close" title="Close">×</button>
            </div>
            ${
                n.detail
                    ? `<div class="lh-sg__inspector-body">${renderInlineMarkdown(n.detail)}</div>`
                    : `<div class="lh-sg__inspector-body lh-sg__inspector-body--muted">Step in the reasoning flow.</div>`
            }
        `;
        inspectorEl.querySelector(".lh-sg__inspector-close")?.addEventListener("click", () => {
            selectedId = null;
            renderInspector();
            applyHighlight();
        });
    };

    const onPointerOver = (e: Event) => {
        const g = (e.target as Element | null)?.closest<SVGGElement>(".lh-sg-node");
        const next = g?.dataset.nodeId ?? null;
        if (next !== hoveredId) {
            hoveredId = next;
            applyHighlight();
        }
    };

    const onPointerLeave = () => {
        if (hoveredId !== null) {
            hoveredId = null;
            applyHighlight();
        }
    };

    const onClick = (e: Event) => {
        const g = (e.target as Element | null)?.closest<SVGGElement>(".lh-sg-node");
        if (!g) {
            if (selectedId !== null) {
                selectedId = null;
                renderInspector();
                applyHighlight();
            }
            return;
        }
        const id = g.dataset.nodeId ?? null;
        selectedId = selectedId === id ? null : id;
        renderInspector();
        applyHighlight();
    };

    const onKeyDown = (e: KeyboardEvent) => {
        if (e.key === "Enter" || e.key === " ") {
            const g = (e.target as Element | null)?.closest<SVGGElement>(".lh-sg-node");
            if (g) {
                e.preventDefault();
                const id = g.dataset.nodeId ?? null;
                selectedId = selectedId === id ? null : id;
                renderInspector();
                applyHighlight();
            }
        } else if (e.key === "Escape" && selectedId) {
            selectedId = null;
            renderInspector();
            applyHighlight();
        }
    };

    svgEl.addEventListener("pointerover", onPointerOver);
    svgEl.addEventListener("pointerleave", onPointerLeave);
    svgEl.addEventListener("click", onClick);
    svgEl.addEventListener("keydown", onKeyDown);

    return {
        dispose: () => {
            svgEl.removeEventListener("pointerover", onPointerOver);
            svgEl.removeEventListener("pointerleave", onPointerLeave);
            svgEl.removeEventListener("click", onClick);
            svgEl.removeEventListener("keydown", onKeyDown);
        },
    };
}
