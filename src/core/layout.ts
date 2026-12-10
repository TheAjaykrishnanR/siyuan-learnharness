/**
 * Pure, deterministic force-directed layout engine for the Knowledge Graph.
 * Implements link springs (with half distance for implication nodes),
 * many-body charge repulsion, center gravity, cluster centroid pull,
 * and incremental warm-start anchor retention.
 */

import type { GraphNode, Position } from "./contracts";
import { seededRandom } from "./question-core";

export interface LayoutEdge {
    from: string;
    to: string;
}

export interface LayoutNode {
    id: string;
    x: number;
    y: number;
    vx: number;
    vy: number;
    fx?: number | null;
    fy?: number | null;
}

export const LINK_DISTANCE = 82;
export const CHARGE_STRENGTH = -460;
export const DEPTH_SPACING = 104;
export const SAME_RANK_MIN_X = 76;
const IMP_ID_PREFIX = "arg_";
const ANCHOR_RETENTION = 0.85;

export interface ImpLink {
    id: string;
    premises: ReadonlyArray<string>;
    conclusion: string;
}

export interface IncrementalLayoutOptions {
    ticks?: number;
    anchorRetention?: number;
    clusters?: ReadonlyArray<{ members: ReadonlyArray<string> }>;
    logicalEdges?: ReadonlyArray<LayoutEdge>;
    impLinks?: ReadonlyArray<ImpLink>;
    directional?: boolean;
}

/**
 * Cycle-safe DAG inference depth per proposition node (0 = foundational premise at top,
 * increasing downward toward derived conclusions). Uses iterative Tarjan SCC condensation
 * so mutual-implication cycles share the same row cleanly.
 */
export function inferenceDepths(
    nodes: ReadonlyArray<Pick<GraphNode, "id">>,
    edges: ReadonlyArray<LayoutEdge>,
): Map<string, number> {
    const valid = new Set(nodes.map((n) => n.id));
    const adj = new Map<string, string[]>();
    for (const e of edges) {
        if (e.from === e.to || !valid.has(e.from) || !valid.has(e.to)) continue;
        let list = adj.get(e.from);
        if (!list) adj.set(e.from, (list = []));
        list.push(e.to);
    }

    const num = new Map<string, number>();
    const low = new Map<string, number>();
    const onStack = new Set<string>();
    const stack: string[] = [];
    const comp = new Map<string, number>();
    let counter = 0;
    let compCount = 0;

    for (const start of valid) {
        if (num.has(start)) continue;
        num.set(start, counter);
        low.set(start, counter);
        counter++;
        stack.push(start);
        onStack.add(start);
        const work: Array<[string, number]> = [[start, 0]];
        while (work.length > 0) {
            const frame = work[work.length - 1]!;
            const v = frame[0];
            const outs = adj.get(v) ?? [];
            if (frame[1] < outs.length) {
                const i = frame[1]++;
                const w = outs[i]!;
                if (!num.has(w)) {
                    num.set(w, counter);
                    low.set(w, counter);
                    counter++;
                    stack.push(w);
                    onStack.add(w);
                    work.push([w, 0]);
                } else if (onStack.has(w)) {
                    low.set(v, Math.min(low.get(v)!, num.get(w)!));
                }
            } else {
                work.pop();
                if (low.get(v) === num.get(v)) {
                    let w: string;
                    do {
                        w = stack.pop()!;
                        onStack.delete(w);
                        comp.set(w, compCount);
                    } while (w !== v);
                    compCount++;
                }
                if (work.length > 0) {
                    const parent = work[work.length - 1]![0];
                    low.set(parent, Math.min(low.get(parent)!, low.get(v)!));
                }
            }
        }
    }

    const preds: Set<number>[] = Array.from({ length: compCount }, () => new Set<number>());
    for (const e of edges) {
        const a = comp.get(e.from);
        const b = comp.get(e.to);
        if (a == null || b == null || a === b) continue;
        preds[b]!.add(a);
    }

    const depth = new Array<number>(compCount).fill(0);
    for (let c = compCount - 1; c >= 0; c--) {
        let d = 0;
        for (const p of preds[c]!) d = Math.max(d, depth[p]! + 1);
        depth[c] = d;
    }

    const out = new Map<string, number>();
    for (const n of nodes) out.set(n.id, depth[comp.get(n.id)!] ?? 0);
    return out;
}

export function incrementalLayout(
    nodes: ReadonlyArray<Pick<GraphNode, "id">>,
    edges: ReadonlyArray<LayoutEdge>,
    previous: ReadonlyMap<string, Position>,
    options: IncrementalLayoutOptions = {},
): Map<string, Position> {
    const ticks = options.ticks ?? 180;
    const retention = options.anchorRetention ?? ANCHOR_RETENTION;

    const anchors = new Map<string, Position>();
    for (const node of nodes) {
        const prev = previous.get(node.id);
        if (prev) anchors.set(node.id, { x: prev.x, y: prev.y });
    }

    let cx = 0;
    let cy = 0;
    const hasCore = anchors.size > 0;
    if (hasCore) {
        for (const a of anchors.values()) {
            cx += a.x;
            cy += a.y;
        }
        cx /= anchors.size;
        cy /= anchors.size;
    }

    const adjacency = new Map<string, string[]>();
    const degree = new Map<string, number>();
    const linkTo = (a: string, b: string): void => {
        if (a === b) return;
        let list = adjacency.get(a);
        if (!list) adjacency.set(a, (list = []));
        list.push(b);
        degree.set(a, (degree.get(a) ?? 0) + 1);
    };
    for (const e of edges) {
        linkTo(e.from, e.to);
        linkTo(e.to, e.from);
    }

    const simNodes: LayoutNode[] = nodes.map((node, index) => {
        const rand = seededRandom(node.id);
        const anchor = anchors.get(node.id);
        if (anchor) {
            return { id: node.id, x: anchor.x, y: anchor.y, vx: 0, vy: 0 };
        }
        let sx = 0;
        let sy = 0;
        let found = 0;
        for (const nbr of adjacency.get(node.id) ?? []) {
            const na = anchors.get(nbr);
            if (na) {
                sx += na.x;
                sy += na.y;
                found++;
            }
        }
        if (found > 0) {
            return {
                id: node.id,
                x: sx / found + (rand() - 0.5) * 16,
                y: sy / found + (rand() - 0.5) * 16,
                vx: 0,
                vy: 0,
            };
        }
        const angle = (index / Math.max(1, nodes.length)) * Math.PI * 2 + rand() * 0.4;
        const radius = 80 + Math.sqrt(index + 1) * 32;
        return {
            id: node.id,
            x: cx + Math.cos(angle) * radius,
            y: cy + Math.sin(angle) * radius,
            vx: 0,
            vy: 0,
        };
    });

    const byId = new Map(simNodes.map((n) => [n.id, n]));
    const validEdges = edges
        .map((e) => ({ source: byId.get(e.from), target: byId.get(e.to) }))
        .filter((e): e is { source: LayoutNode; target: LayoutNode } => Boolean(e.source && e.target));

    const clusters = options.clusters ?? [];
    const clusterIdx = new Map<string, number>();
    clusters.forEach((c, idx) => {
        for (const m of c.members) clusterIdx.set(m, idx);
    });

    const directional = options.directional !== false;
    const propNodes = nodes.filter((n) => !n.id.startsWith(IMP_ID_PREFIX));
    const depthEdges = options.logicalEdges ?? edges;
    const depths = directional ? inferenceDepths(propNodes, depthEdges) : new Map<string, number>();
    let meanDepth = 0;
    if (depths.size > 0) {
        for (const d of depths.values()) meanDepth += d;
        meanDepth /= depths.size;
    }
    const impLinks = options.impLinks ?? [];

    for (let tick = 0; tick < ticks; tick++) {
        const alpha = Math.pow(1 - tick / ticks, 1.3);

        // 1. Repulsion (many-body)
        for (let i = 0; i < simNodes.length; i++) {
            const a = simNodes[i]!;
            for (let j = i + 1; j < simNodes.length; j++) {
                const b = simNodes[j]!;
                let dx = b.x - a.x;
                let dy = b.y - a.y;
                let distSq = dx * dx + dy * dy;
                if (distSq < 1) {
                    dx = (i % 2 === 0 ? 1 : -1) * 0.5;
                    dy = (j % 2 === 0 ? 1 : -1) * 0.5;
                    distSq = 1;
                }
                if (distSq > 250000) continue; // distance cutoff for speed
                const force = (CHARGE_STRENGTH * alpha) / distSq;
                const dist = Math.sqrt(distSq);
                const fx = (dx / dist) * force;
                const fy = (dy / dist) * force;
                a.vx += fx;
                a.vy += fy;
                b.vx -= fx;
                b.vy -= fy;

                // Extra horizontal breathing room for proposition nodes sharing a similar depth row
                if (
                    directional &&
                    !a.id.startsWith(IMP_ID_PREFIX) &&
                    !b.id.startsWith(IMP_ID_PREFIX) &&
                    Math.abs(dy) < DEPTH_SPACING * 0.55 &&
                    Math.abs(dx) < SAME_RANK_MIN_X
                ) {
                    const dir = dx === 0 ? (i % 2 === 0 ? 1 : -1) : Math.sign(dx);
                    const push = ((SAME_RANK_MIN_X - Math.abs(dx)) / SAME_RANK_MIN_X) * 2.4 * alpha;
                    a.vx -= dir * push;
                    b.vx += dir * push;
                }
            }
        }

        // 2. Link springs
        for (const link of validEdges) {
            const { source, target } = link;
            const dx = target.x - source.x;
            const dy = target.y - source.y;
            const dist = Math.hypot(dx, dy) || 1;
            const rest =
                source.id.startsWith(IMP_ID_PREFIX) || target.id.startsWith(IMP_ID_PREFIX)
                    ? LINK_DISTANCE / 2
                    : LINK_DISTANCE;
            const minDeg = Math.min(degree.get(source.id) ?? 1, degree.get(target.id) ?? 1);
            const k = (0.35 / Math.max(1, minDeg)) * alpha;
            const f = ((dist - rest) / dist) * k;
            const fx = dx * f;
            const fy = dy * f;
            source.vx += fx;
            source.vy += fy;
            target.vx -= fx;
            target.vy -= fy;
        }

        // 3. Cluster centroid pull
        if (clusters.length > 0) {
            const sumX = new Float64Array(clusters.length);
            const sumY = new Float64Array(clusters.length);
            const cnt = new Float64Array(clusters.length);
            for (const n of simNodes) {
                const ci = clusterIdx.get(n.id);
                if (ci === undefined) continue;
                sumX[ci] += n.x;
                sumY[ci] += n.y;
                cnt[ci] += 1;
            }
            for (const n of simNodes) {
                const ci = clusterIdx.get(n.id);
                if (ci === undefined || cnt[ci]! < 2) continue;
                n.vx += (sumX[ci]! / cnt[ci]! - n.x) * 0.08 * alpha;
                n.vy += (sumY[ci]! / cnt[ci]! - n.y) * 0.08 * alpha;
            }
        }

        // 4. Top-to-bottom DAG depth force (premises above -> conclusions below) + junction midpoint pull
        if (directional && depths.size > 0) {
            for (const n of simNodes) {
                if (n.id.startsWith(IMP_ID_PREFIX)) continue;
                const d = depths.get(n.id);
                if (d === undefined) continue;
                const targetY = cy + (d - meanDepth) * DEPTH_SPACING;
                n.vy += (targetY - n.y) * 0.22 * alpha;
            }
            for (const imp of impLinks) {
                const jNode = byId.get(imp.id);
                const cNode = byId.get(imp.conclusion);
                if (!jNode || !cNode || imp.premises.length === 0) continue;
                let px = 0,
                    py = 0,
                    pCount = 0;
                for (const pid of imp.premises) {
                    const pNode = byId.get(pid);
                    if (pNode) {
                        px += pNode.x;
                        py += pNode.y;
                        pCount++;
                    }
                }
                if (pCount > 0) {
                    const midX = 0.5 * (px / pCount + cNode.x);
                    const midY = 0.5 * (py / pCount + cNode.y);
                    jNode.vx += (midX - jNode.x) * 0.28 * alpha;
                    jNode.vy += (midY - jNode.y) * 0.32 * alpha;
                }
            }
        }

        // 5. Center gravity + integrate velocities
        const gravity = hasCore ? 0.04 : 0.08;
        for (const n of simNodes) {
            if (n.fx != null && n.fy != null) {
                n.x = n.fx;
                n.y = n.fy;
                n.vx = 0;
                n.vy = 0;
                continue;
            }
            n.vx += (cx - n.x) * (directional ? gravity * 0.35 : gravity) * alpha;
            if (!directional) {
                n.vy += (cy - n.y) * gravity * alpha;
            } else {
                n.vy += (cy - n.y) * (gravity * 0.25) * alpha;
            }
            n.vx *= 0.6;
            n.vy *= 0.6;
            n.x += n.vx;
            n.y += n.vy;

            if (hasCore && retention < 1) {
                const anchor = anchors.get(n.id);
                if (anchor) {
                    n.x = anchor.x + (n.x - anchor.x) * retention;
                    n.y = anchor.y + (n.y - anchor.y) * retention;
                }
            }
        }
    }

    const out = new Map<string, Position>();
    for (const n of simNodes) {
        out.set(n.id, { x: Math.round(n.x * 10) / 10, y: Math.round(n.y * 10) / 10 });
    }
    return out;
}
