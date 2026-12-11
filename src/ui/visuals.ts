/**
 * Declarative Interactive Visual Renderer for LearnHarness (Physics, Math & Science).
 *
 * Supports two zero-raw-JS visual formats embedded via Markdown fenced blocks:
 *   1. ```mathboard```  Declarative JSON spec rendered with JSXGraph (curves, parametric/polar,
 *                       shaded integrals, tangents, vectors/arrows, polygons, circles,
 *                       vector/slope fields, interactive HTML sliders, and Play/Pause animation).
 *   2. ```mermaid```    Flowcharts, pathways, cycles, state machines rendered via SiYuan's
 *                       built-in Mermaid engine (/stage/protyle/js/mermaid/mermaid.min.js).
 *
 * SECURITY INVARIANT:
 *   No `eval` or `new Function` is ever used. All math expressions are parsed and evaluated
 *   by a strict, sandboxed recursive-descent math expression evaluator.
 */

import JXG from "jsxgraph";
import { showMessage } from "siyuan";
import { insertMarkdownAtCursor } from "../siyuan/client";
import { escapeHtml, renderMarkdown, splitMarkdownVisualSegments } from "./markdown";
import { mountSolveGraph, parseSolveGraphSpec, solveGraphToMermaid } from "./solve-graph";
import { extractVisualTitle, mountSandboxedVisual } from "./visual-iframe";

// ─── Safe Recursive-Descent Math Expression Evaluator ───────────────────────

type MathEnv = Record<string, number>;

const MATH_CONSTANTS: Record<string, number> = {
    pi: Math.PI,
    PI: Math.PI,
    e: Math.E,
    E: Math.E,
    tau: Math.PI * 2,
    TAU: Math.PI * 2,
    inf: Infinity,
};

const MATH_FUNCTIONS: Record<string, (...args: number[]) => number> = {
    sin: (a) => Math.sin(a),
    cos: (a) => Math.cos(a),
    tan: (a) => Math.tan(a),
    asin: (a) => Math.asin(a),
    acos: (a) => Math.acos(a),
    atan: (a) => Math.atan(a),
    atan2: (y, x) => Math.atan2(y, x),
    sinh: (a) => Math.sinh(a),
    cosh: (a) => Math.cosh(a),
    tanh: (a) => Math.tanh(a),
    sqrt: (a) => Math.sqrt(a),
    cbrt: (a) => Math.cbrt(a),
    abs: (a) => Math.abs(a),
    exp: (a) => Math.exp(a),
    ln: (a) => Math.log(a),
    log: (a, base) => (base !== undefined ? Math.log(a) / Math.log(base) : Math.log(a)),
    log10: (a) => Math.log10(a),
    log2: (a) => Math.log2(a),
    floor: (a) => Math.floor(a),
    ceil: (a) => Math.ceil(a),
    round: (a) => Math.round(a),
    sign: (a) => Math.sign(a),
    min: (...args) => Math.min(...args),
    max: (...args) => Math.max(...args),
    pow: (a, b) => Math.pow(a, b),
    clamp: (v, lo, hi) => Math.min(Math.max(v, lo), hi),
    step: (a) => (a >= 0 ? 1 : 0),
    heaviside: (a) => (a >= 0 ? 1 : 0),
    mod: (a, b) => ((a % b) + b) % b,
    sinc: (a) => (Math.abs(a) < 1e-8 ? 1 : Math.sin(a) / a),
    deg: (rad) => (rad * 180) / Math.PI,
    rad: (deg) => (deg * Math.PI) / 180,
};

type Token =
    | { type: "num"; value: number }
    | { type: "id"; value: string }
    | { type: "op"; value: string }
    | { type: "lparen" }
    | { type: "rparen" }
    | { type: "comma" };

function tokenizeMath(raw: string): Token[] {
    const expr = raw
        .replace(/π/g, "pi")
        .replace(/τ/g, "tau")
        .replace(/×/g, "*")
        .replace(/·/g, "*")
        .replace(/÷/g, "/")
        .replace(/−/g, "-")
        .replace(/\*\*/g, "^");

    const tokens: Token[] = [];
    let i = 0;
    while (i < expr.length) {
        const ch = expr[i]!;
        if (/\s/.test(ch)) {
            i++;
            continue;
        }
        if (/[0-9.]/.test(ch)) {
            let start = i;
            let seenDot = ch === ".";
            i++;
            while (i < expr.length && (/[0-9]/.test(expr[i]!) || (!seenDot && expr[i] === "."))) {
                if (expr[i] === ".") seenDot = true;
                i++;
            }
            // Scientific notation e.g. 1e-5
            if (i < expr.length && (expr[i] === "e" || expr[i] === "E")) {
                const next = expr[i + 1];
                const after = expr[i + 2];
                if ((next && /[0-9]/.test(next)) || ((next === "+" || next === "-") && after && /[0-9]/.test(after))) {
                    i++;
                    if (expr[i] === "+" || expr[i] === "-") i++;
                    while (i < expr.length && /[0-9]/.test(expr[i]!)) i++;
                }
            }
            const num = Number(expr.slice(start, i));
            tokens.push({ type: "num", value: Number.isFinite(num) ? num : NaN });
            continue;
        }
        if (/[A-Za-z_]/.test(ch)) {
            let start = i;
            i++;
            while (i < expr.length && /[A-Za-z0-9_]/.test(expr[i]!)) i++;
            tokens.push({ type: "id", value: expr.slice(start, i) });
            continue;
        }
        if (ch === "(") {
            tokens.push({ type: "lparen" });
            i++;
            continue;
        }
        if (ch === ")") {
            tokens.push({ type: "rparen" });
            i++;
            continue;
        }
        if (ch === ",") {
            tokens.push({ type: "comma" });
            i++;
            continue;
        }
        if ("+-*/^%".includes(ch)) {
            tokens.push({ type: "op", value: ch });
            i++;
            continue;
        }
        // Ignore unknown stray characters gracefully
        i++;
    }

    // Insert implicit multiplication: `2x`, `2(x+1)`, `(a)(b)`, `x sin(x)`, `pi x`
    const out: Token[] = [];
    for (let k = 0; k < tokens.length; k++) {
        const cur = tokens[k]!;
        if (out.length > 0) {
            const prev = out[out.length - 1]!;
            const prevIsVal = prev.type === "num" || prev.type === "rparen" || (prev.type === "id" && !(prev.value in MATH_FUNCTIONS));
            const curStartsVal = cur.type === "id" || cur.type === "lparen" || cur.type === "num";
            if (prevIsVal && curStartsVal) {
                // Avoid inserting `*` between a function name and its `(` (already excluded by prevIsVal)
                out.push({ type: "op", value: "*" });
            }
        }
        out.push(cur);
    }
    return out;
}

type AstNode =
    | { kind: "num"; value: number }
    | { kind: "var"; name: string }
    | { kind: "unary"; op: "+" | "-"; arg: AstNode }
    | { kind: "bin"; op: string; left: AstNode; right: AstNode }
    | { kind: "call"; name: string; args: AstNode[] };

function parseMathAst(tokens: Token[]): AstNode {
    let pos = 0;
    const peek = (): Token | undefined => tokens[pos];
    const consume = (): Token | undefined => tokens[pos++];

    function parseAdd(): AstNode {
        let left = parseMul();
        while (peek()?.type === "op" && ((peek() as any).value === "+" || (peek() as any).value === "-")) {
            const op = (consume() as { type: "op"; value: string }).value;
            const right = parseMul();
            left = { kind: "bin", op, left, right };
        }
        return left;
    }

    function parseMul(): AstNode {
        let left = parseUnary();
        while (
            peek()?.type === "op" &&
            ((peek() as any).value === "*" || (peek() as any).value === "/" || (peek() as any).value === "%")
        ) {
            const op = (consume() as { type: "op"; value: string }).value;
            const right = parseUnary();
            left = { kind: "bin", op, left, right };
        }
        return left;
    }

    function parseUnary(): AstNode {
        if (peek()?.type === "op" && ((peek() as any).value === "+" || (peek() as any).value === "-")) {
            const op = (consume() as { type: "op"; value: "+" | "-" }).value;
            return { kind: "unary", op, arg: parseUnary() };
        }
        return parsePow();
    }

    function parsePow(): AstNode {
        const base = parsePrimary();
        if (peek()?.type === "op" && (peek() as any).value === "^") {
            consume();
            const exp = parseUnary();
            return { kind: "bin", op: "^", left: base, right: exp };
        }
        return base;
    }

    function parsePrimary(): AstNode {
        const tok = peek();
        if (!tok) return { kind: "num", value: NaN };

        if (tok.type === "num") {
            consume();
            return { kind: "num", value: tok.value };
        }
        if (tok.type === "id") {
            consume();
            if (peek()?.type === "lparen") {
                consume(); // (
                const args: AstNode[] = [];
                if (peek() && peek()!.type !== "rparen") {
                    args.push(parseAdd());
                    while (peek()?.type === "comma") {
                        consume();
                        args.push(parseAdd());
                    }
                }
                if (peek()?.type === "rparen") consume();
                return { kind: "call", name: tok.value, args };
            }
            return { kind: "var", name: tok.value };
        }
        if (tok.type === "lparen") {
            consume();
            const inner = parseAdd();
            if (peek()?.type === "rparen") consume();
            return inner;
        }
        consume();
        return { kind: "num", value: NaN };
    }

    return parseAdd();
}

function evalAst(node: AstNode, env: MathEnv): number {
    switch (node.kind) {
        case "num":
            return node.value;
        case "var": {
            if (Object.prototype.hasOwnProperty.call(env, node.name)) return env[node.name]!;
            if (Object.prototype.hasOwnProperty.call(MATH_CONSTANTS, node.name)) return MATH_CONSTANTS[node.name]!;
            return NaN;
        }
        case "unary": {
            const v = evalAst(node.arg, env);
            return node.op === "-" ? -v : v;
        }
        case "bin": {
            const l = evalAst(node.left, env);
            const r = evalAst(node.right, env);
            switch (node.op) {
                case "+":
                    return l + r;
                case "-":
                    return l - r;
                case "*":
                    return l * r;
                case "/":
                    return r === 0 ? NaN : l / r;
                case "%":
                    return r === 0 ? NaN : l % r;
                case "^":
                    return Math.pow(l, r);
                default:
                    return NaN;
            }
        }
        case "call": {
            const fn = MATH_FUNCTIONS[node.name] ?? MATH_FUNCTIONS[node.name.toLowerCase()];
            if (!fn) return NaN;
            const args = node.args.map((a) => evalAst(a, env));
            return fn(...args);
        }
    }
}

type CompiledExpr = (env: MathEnv) => number;

function compileExpr(val: number | string | undefined, fallback = NaN): CompiledExpr {
    if (typeof val === "number") return () => val;
    if (typeof val !== "string" || !val.trim()) return () => fallback;
    const trimmed = val.trim().slice(0, 400);
    const asNum = Number(trimmed);
    if (Number.isFinite(asNum)) return () => asNum;
    try {
        const ast = parseMathAst(tokenizeMath(trimmed));
        return (env: MathEnv) => {
            try {
                const v = evalAst(ast, env);
                return Number.isFinite(v) ? v : NaN;
            } catch {
                return NaN;
            }
        };
    } catch {
        return () => fallback;
    }
}

// ─── Declarative MathBoard Schema ───────────────────────────────────────────

type NumOrExpr = number | string;

interface MathSliderSpec {
    name: string;
    label?: string;
    min: number;
    max: number;
    value?: number;
    step?: number;
}

interface MathAnimateSpec {
    var?: string;
    label?: string;
    min?: number;
    max?: number;
    step?: number;
    speed?: number;
    loop?: boolean;
}

type MathElementSpec =
    | {
          type: "curve" | "function";
          expr: string;
          range?: [NumOrExpr, NumOrExpr];
          color?: string;
          width?: number;
          dash?: number;
          label?: string;
      }
    | {
          type: "parametric";
          xExpr: string;
          yExpr: string;
          range?: [NumOrExpr, NumOrExpr];
          color?: string;
          width?: number;
          dash?: number;
          label?: string;
      }
    | {
          type: "polar";
          rExpr: string;
          range?: [NumOrExpr, NumOrExpr];
          color?: string;
          width?: number;
          dash?: number;
          label?: string;
      }
    | {
          type: "integral" | "area";
          expr: string;
          from: NumOrExpr;
          to: NumOrExpr;
          color?: string;
          opacity?: number;
          label?: string;
      }
    | {
          type: "tangent";
          expr: string;
          at: NumOrExpr;
          color?: string;
          dash?: number;
          label?: string;
      }
    | {
          type: "point";
          x: NumOrExpr;
          y: NumOrExpr;
          name?: string;
          label?: string;
          color?: string;
          size?: number;
          draggable?: boolean;
      }
    | {
          type: "vector" | "arrow" | "segment" | "line";
          from: [NumOrExpr, NumOrExpr];
          to: [NumOrExpr, NumOrExpr];
          color?: string;
          width?: number;
          dash?: number;
          label?: string;
      }
    | {
          type: "circle";
          center: [NumOrExpr, NumOrExpr];
          radius: NumOrExpr;
          color?: string;
          fill?: string;
          fillOpacity?: number;
          width?: number;
          dash?: number;
          label?: string;
      }
    | {
          type: "polygon";
          points: Array<[NumOrExpr, NumOrExpr]>;
          color?: string;
          fill?: string;
          fillOpacity?: number;
          width?: number;
          label?: string;
      }
    | {
          type: "vectorField" | "slopeField";
          dx: string;
          dy: string;
          density?: number;
          scale?: number;
          normalize?: boolean;
          color?: string;
      }
    | {
          type: "text";
          x: NumOrExpr;
          y: NumOrExpr;
          text: string;
          color?: string;
          size?: number;
      };

export interface MathBoardSpec {
    title?: string;
    caption?: string;
    /** [xMin, yMax, xMax, yMin] (JSXGraph convention) OR [xMin, xMax, yMin, yMax] (auto-normalized!) */
    bounds?: [number, number, number, number];
    xRange?: [number, number];
    yRange?: [number, number];
    axis?: boolean;
    grid?: boolean;
    keepAspect?: boolean;
    xLabel?: string;
    yLabel?: string;
    height?: number;
    sliders?: MathSliderSpec[];
    animate?: MathAnimateSpec;
    elements: MathElementSpec[];
}

const DEFAULT_PALETTE = [
    "#4f8ef7",
    "#f59e0b",
    "#10b981",
    "#ef4444",
    "#a855f7",
    "#06b6d4",
    "#ec4899",
];

function isDarkTheme(): boolean {
    if (typeof document === "undefined") return false;
    const mode = document.documentElement.getAttribute("data-theme-mode");
    if (mode === "dark") return true;
    if (mode === "light") return false;
    return window.matchMedia?.("(prefers-color-scheme: dark)")?.matches ?? false;
}

/** Normalize bounds to JSXGraph's `[xMin, yMax, xMax, yMin]` regardless of which order the LLM wrote. */
function resolveBoundingBox(spec: MathBoardSpec): [number, number, number, number] {
    if (Array.isArray(spec.xRange) && Array.isArray(spec.yRange)) {
        const xMin = Number(spec.xRange[0]);
        const xMax = Number(spec.xRange[1]);
        const yMin = Number(spec.yRange[0]);
        const yMax = Number(spec.yRange[1]);
        if ([xMin, xMax, yMin, yMax].every(Number.isFinite) && xMax > xMin && yMax > yMin) {
            return [xMin, yMax, xMax, yMin];
        }
    }
    if (Array.isArray(spec.bounds) && spec.bounds.length === 4 && spec.bounds.every((n) => typeof n === "number" && Number.isFinite(n))) {
        const [a, b, c, d] = spec.bounds;
        // Standard JSXGraph order: [xMin, yMax, xMax, yMin] -> a < c and b > d
        if (a < c && b > d) return [a, b, c, d];
        // Common LLM order: [xMin, xMax, yMin, yMax] -> a < b and c < d
        if (a < b && c < d) return [a, d, b, c];
    }
    return [-6, 5, 6, -5];
}

// ─── Active Instance Registry (for clean teardown on re-render) ─────────────

interface VisualCleanupHandle {
    dispose: () => void;
}

const activeHandles = new WeakMap<HTMLElement, VisualCleanupHandle>();

function disposeVisualMount(el: HTMLElement): void {
    const handle = activeHandles.get(el);
    if (handle) {
        try {
            handle.dispose();
        } catch {
            // ignore
        }
        activeHandles.delete(el);
    }
    delete el.dataset.hydrated;
}

export function cleanupVisuals(root: ParentNode): void {
    const mounts = root.querySelectorAll<HTMLElement>(".lh-visual-mount[data-hydrated='1']");
    mounts.forEach((el) => disposeVisualMount(el));
}

/**
 * Replace `container.innerHTML` while preserving already-hydrated non-iframe visuals
 * (Mermaid SVGs & JSXGraph boards) whose spec hasn't changed, and cleanly disposing removed ones.
 */
export function replaceHtmlPreservingVisuals(container: HTMLElement, nextHtml: string): void {
    const preserved = new Map<string, HTMLElement[]>();
    const existing = container.querySelectorAll<HTMLElement>(".lh-visual-mount[data-hydrated='1']");
    existing.forEach((el) => {
        const kind = el.dataset.visualKind ?? "";
        // Note: re-attaching an <iframe> reloads it in Chromium, so only preserve non-iframe mounts here;
        // callers avoid replacing containers that hold live iframes via incremental patching.
        if (kind === "visual") {
            disposeVisualMount(el);
            return;
        }
        const key = `${kind}:${el.dataset.visualSpec ?? ""}`;
        const list = preserved.get(key) ?? [];
        list.push(el);
        preserved.set(key, list);
        el.remove();
    });

    container.innerHTML = nextHtml;

    const placeholders = container.querySelectorAll<HTMLElement>(".lh-visual-mount:not([data-hydrated='1'])");
    placeholders.forEach((ph) => {
        const key = `${ph.dataset.visualKind ?? ""}:${ph.dataset.visualSpec ?? ""}`;
        const list = preserved.get(key);
        const match = list?.shift();
        if (match) {
            ph.replaceWith(match);
        }
    });

    // Dispose any preserved visuals that were no longer present in nextHtml
    preserved.forEach((list) => {
        list.forEach((el) => disposeVisualMount(el));
    });

    hydrateVisuals(container);
}

/**
 * Incrementally render streaming Markdown into `container` without tearing down
 * already-completed visual blocks (3D iframes, Mermaid SVGs, JSXGraph boards)
 * as subsequent prose tokens stream in underneath them.
 */
export function patchStreamingMarkdown(container: HTMLElement, md: string): void {
    const segments = splitMarkdownVisualSegments(md);
    // Remove excess trailing children if stream shrank/reset
    while (container.children.length > segments.length) {
        const last = container.lastElementChild as HTMLElement | null;
        if (!last) break;
        cleanupVisuals(last);
        last.remove();
    }

    for (let i = 0; i < segments.length; i++) {
        const seg = segments[i]!;
        let child = container.children[i] as HTMLElement | undefined;
        if (child && child.dataset.segKind === seg.kind && child.dataset.segRaw === seg.raw) {
            continue;
        }
        if (!child) {
            child = document.createElement("div");
            child.className = "lh-stream-seg";
            container.appendChild(child);
        } else {
            cleanupVisuals(child);
        }
        child.dataset.segKind = seg.kind;
        child.dataset.segRaw = seg.raw;
        child.innerHTML = renderMarkdown(seg.raw);
        hydrateVisuals(child);
    }
}

// ─── Mermaid Dynamic Loader (uses SiYuan's built-in Mermaid bundle) ─────────

let mermaidLoadPromise: Promise<any> | null = null;
let mermaidRenderSeq = 0;

function loadSiyuanMermaid(): Promise<any> {
    const win = window as any;
    if (win.mermaid && typeof win.mermaid.render === "function") {
        return Promise.resolve(win.mermaid);
    }
    if (mermaidLoadPromise) return mermaidLoadPromise;

    mermaidLoadPromise = new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = "/stage/protyle/js/mermaid/mermaid.min.js";
        script.async = true;
        script.onload = () => {
            if (win.mermaid && typeof win.mermaid.render === "function") {
                resolve(win.mermaid);
            } else {
                mermaidLoadPromise = null;
                reject(new Error("SiYuan Mermaid script loaded but window.mermaid is unavailable."));
            }
        };
        script.onerror = () => {
            mermaidLoadPromise = null;
            reject(new Error("Could not load SiYuan's built-in Mermaid script."));
        };
        document.head?.appendChild(script);
    });
    return mermaidLoadPromise;
}

// ─── Fullscreen Visual Modal ────────────────────────────────────────────────

function openVisualModal(title: string, renderBody: (bodyEl: HTMLElement) => (() => void) | void): void {
    const overlay = document.createElement("div");
    overlay.className = "lh-visual-modal-backdrop";
    overlay.innerHTML = `
        <div class="lh-visual-modal" role="dialog" aria-modal="true">
            <div class="lh-visual-modal__head">
                <span class="lh-visual-modal__title">${escapeHtml(title)}</span>
                <button class="lh-visual-btn" data-close="1" title="Close">✕</button>
            </div>
            <div class="lh-visual-modal__body"></div>
        </div>
    `;

    const bodyEl = overlay.querySelector<HTMLElement>(".lh-visual-modal__body")!;
    let disposeBody: (() => void) | void;

    const close = () => {
        try {
            if (typeof disposeBody === "function") disposeBody();
        } catch {
            // ignore
        }
        document.removeEventListener("keydown", onKey);
        overlay.remove();
    };

    const onKey = (e: KeyboardEvent) => {
        if (e.key === "Escape") close();
    };

    overlay.addEventListener("click", (e) => {
        if (e.target === overlay || (e.target as HTMLElement).closest("[data-close='1']")) {
            close();
        }
    });
    document.addEventListener("keydown", onKey);
    document.body.appendChild(overlay);
    disposeBody = renderBody(bodyEl);
}

// ─── MathBoard Renderer (JSXGraph) ──────────────────────────────────────────

let boardSeq = 0;

function mountMathBoard(
    container: HTMLElement,
    spec: MathBoardSpec,
    opts: { expanded?: boolean } = {},
): VisualCleanupHandle {
    const dark = isDarkTheme();
    const fgColor = dark ? "#e2e8f0" : "#1e293b";
    const axisColor = dark ? "#64748b" : "#94a3b8";
    const gridColor = dark ? "rgba(148,163,184,0.16)" : "rgba(100,116,139,0.15)";

    const boardId = `lh-jxg-${++boardSeq}-${Math.random().toString(36).slice(2, 6)}`;
    const heightPx = opts.expanded
        ? Math.max(420, Math.min(640, Math.round(window.innerHeight * 0.62)))
        : Math.max(180, Math.min(420, Number(spec.height) || 260));

    const canvasWrap = document.createElement("div");
    canvasWrap.className = "lh-mathboard__stage";
    canvasWrap.id = boardId;
    canvasWrap.style.height = `${heightPx}px`;
    container.appendChild(canvasWrap);

    const env: MathEnv = {};
    const initialEnv: MathEnv = {};

    // Initialize sliders + animate variable in env
    const sliders = Array.isArray(spec.sliders) ? spec.sliders : [];
    for (const s of sliders) {
        if (!s || typeof s.name !== "string") continue;
        const min = Number.isFinite(s.min) ? s.min : -5;
        const max = Number.isFinite(s.max) ? s.max : 5;
        const val = typeof s.value === "number" && Number.isFinite(s.value) ? s.value : (min + max) / 2;
        env[s.name] = val;
        initialEnv[s.name] = val;
    }

    const anim = spec.animate;
    const animVar = anim ? (anim.var || "t") : null;
    const animMin = anim && Number.isFinite(anim.min) ? Number(anim.min) : 0;
    const animMax = anim && Number.isFinite(anim.max) ? Number(anim.max) : 10;
    const animStep = anim && Number.isFinite(anim.step) && Number(anim.step) > 0 ? Number(anim.step) : (animMax - animMin) / 200;
    const animSpeed = anim && Number.isFinite(anim.speed) && Number(anim.speed) > 0 ? Number(anim.speed) : 1;
    if (animVar) {
        env[animVar] = animMin;
        initialEnv[animVar] = animMin;
    }

    const bbox = resolveBoundingBox(spec);
    const showAxis = spec.axis !== false;
    const showGrid = spec.grid !== false;

    const board = JXG.JSXGraph.initBoard(boardId, {
        boundingbox: bbox,
        axis: false,
        grid: false,
        keepaspectratio: Boolean(spec.keepAspect),
        showCopyright: false,
        showNavigation: true,
        pan: { enabled: true, needShift: false },
        zoom: { wheel: true, needShift: true, pinchHorizontal: true, pinchVertical: true },
        renderer: "svg",
    });

    if (showGrid) {
        board.create("grid", [], {
            strokeColor: gridColor,
            strokeWidth: 1,
            majorStep: "auto",
        });
    }

    if (showAxis) {
        const xAxis = board.create("axis", [[0, 0], [1, 0]], {
            strokeColor: axisColor,
            strokeWidth: 1.2,
            ticks: {
                strokeColor: axisColor,
                label: { strokeColor: fgColor, fontSize: 11, offset: [0, -12] },
            },
            name: spec.xLabel || "",
            withLabel: Boolean(spec.xLabel),
            label: { position: "rt", offset: [-12, 14], strokeColor: fgColor, fontSize: 12 },
        });
        const yAxis = board.create("axis", [[0, 0], [0, 1]], {
            strokeColor: axisColor,
            strokeWidth: 1.2,
            ticks: {
                strokeColor: axisColor,
                label: { strokeColor: fgColor, fontSize: 11, offset: [-16, 0] },
            },
            name: spec.yLabel || "",
            withLabel: Boolean(spec.yLabel),
            label: { position: "rt", offset: [10, -10], strokeColor: fgColor, fontSize: 12 },
        });
        void xAxis;
        void yAxis;
    }

    // Track draggable points so other expressions can reference `<name>_x` and `<name>_y`
    const draggablePoints: Array<{ name: string; pt: any; initX: number; initY: number }> = [];
    const elements = Array.isArray(spec.elements) ? spec.elements : [];

    const syncDraggablesToEnv = () => {
        for (const dp of draggablePoints) {
            env[`${dp.name}_x`] = dp.pt.X();
            env[`${dp.name}_y`] = dp.pt.Y();
        }
    };

    const evalNum = (compiled: CompiledExpr, extra?: MathEnv): number => {
        syncDraggablesToEnv();
        if (!extra) return compiled(env);
        return compiled({ ...env, ...extra });
    };

    // First pass: register draggable points so dependent curves/vectors can reference them
    const deferredElements: Array<{ el: MathElementSpec; idx: number }> = [];
    elements.forEach((el, idx) => {
        if (el.type === "point" && el.draggable) {
            const xFn = compileExpr(el.x, 0);
            const yFn = compileExpr(el.y, 0);
            const initX = evalNum(xFn);
            const initY = evalNum(yFn);
            const color = el.color || DEFAULT_PALETTE[idx % DEFAULT_PALETTE.length]!;
            const pt = board.create("point", [initX, initY], {
                name: el.label ?? el.name ?? "",
                size: el.size ?? 4,
                fillColor: color,
                strokeColor: color,
                fixed: false,
                label: { strokeColor: fgColor, fontSize: 12, offset: [8, 8] },
            });
            if (el.name) {
                env[`${el.name}_x`] = initX;
                env[`${el.name}_y`] = initY;
                draggablePoints.push({ name: el.name, pt, initX, initY });
            }
            pt.on("drag", () => {
                syncDraggablesToEnv();
                board.update();
            });
        } else {
            deferredElements.push({ el, idx });
        }
    });

    // Second pass: render all remaining elements
    for (const { el, idx } of deferredElements) {
        const color = ("color" in el && el.color) || DEFAULT_PALETTE[idx % DEFAULT_PALETTE.length]!;
        try {
            switch (el.type) {
                case "curve":
                case "function": {
                    const fn = compileExpr(el.expr);
                    const minFn = el.range ? compileExpr(el.range[0]) : null;
                    const maxFn = el.range ? compileExpr(el.range[1]) : null;
                    const args: any[] = [(x: number) => evalNum(fn, { x })];
                    if (minFn && maxFn) {
                        args.push(() => evalNum(minFn), () => evalNum(maxFn));
                    }
                    board.create("functiongraph", args, {
                        strokeColor: color,
                        strokeWidth: el.width ?? 2.2,
                        dash: el.dash ?? 0,
                        name: el.label || "",
                        withLabel: Boolean(el.label),
                        label: { strokeColor: color, fontSize: 12, position: "rt", offset: [-10, 12] },
                    });
                    break;
                }

                case "parametric": {
                    const xFn = compileExpr(el.xExpr);
                    const yFn = compileExpr(el.yExpr);
                    const tMinFn = el.range ? compileExpr(el.range[0], 0) : () => 0;
                    const tMaxFn = el.range ? compileExpr(el.range[1], Math.PI * 2) : () => Math.PI * 2;
                    board.create(
                        "curve",
                        [
                            (u: number) => evalNum(xFn, { t: u, u }),
                            (u: number) => evalNum(yFn, { t: u, u }),
                            () => evalNum(tMinFn),
                            () => evalNum(tMaxFn),
                        ],
                        {
                            strokeColor: color,
                            strokeWidth: el.width ?? 2.2,
                            dash: el.dash ?? 0,
                            name: el.label || "",
                            withLabel: Boolean(el.label),
                            label: { strokeColor: color, fontSize: 12 },
                        },
                    );
                    break;
                }

                case "polar": {
                    const rFn = compileExpr(el.rExpr);
                    const tMinFn = el.range ? compileExpr(el.range[0], 0) : () => 0;
                    const tMaxFn = el.range ? compileExpr(el.range[1], Math.PI * 2) : () => Math.PI * 2;
                    board.create(
                        "curve",
                        [
                            (theta: number) => {
                                const r = evalNum(rFn, { t: theta, theta });
                                return r * Math.cos(theta);
                            },
                            (theta: number) => {
                                const r = evalNum(rFn, { t: theta, theta });
                                return r * Math.sin(theta);
                            },
                            () => evalNum(tMinFn),
                            () => evalNum(tMaxFn),
                        ],
                        {
                            strokeColor: color,
                            strokeWidth: el.width ?? 2.2,
                            dash: el.dash ?? 0,
                            name: el.label || "",
                            withLabel: Boolean(el.label),
                            label: { strokeColor: color, fontSize: 12 },
                        },
                    );
                    break;
                }

                case "integral":
                case "area": {
                    const fn = compileExpr(el.expr);
                    const fromFn = compileExpr(el.from, 0);
                    const toFn = compileExpr(el.to, 1);
                    const graph = board.create("functiongraph", [(x: number) => evalNum(fn, { x })], {
                        strokeColor: color,
                        strokeWidth: 1.5,
                        visible: false,
                    });
                    board.create("integral", [[() => evalNum(fromFn), () => evalNum(toFn)], graph], {
                        fillColor: color,
                        fillOpacity: el.opacity ?? 0.22,
                        strokeColor: color,
                        strokeWidth: 1,
                        curveLeft: { visible: false },
                        curveRight: { visible: false },
                        baseLeft: { visible: false },
                        baseRight: { visible: false },
                        label: el.label ? { strokeColor: fgColor, fontSize: 11 } : { visible: false },
                        name: el.label || "",
                    });
                    break;
                }

                case "tangent": {
                    const fn = compileExpr(el.expr);
                    const atFn = compileExpr(el.at, 0);
                    const h = 1e-4;
                    const p1 = board.create(
                        "point",
                        [() => evalNum(atFn), () => evalNum(fn, { x: evalNum(atFn) })],
                        {
                            name: el.label || "",
                            size: 3.5,
                            fillColor: color,
                            strokeColor: color,
                            fixed: true,
                            label: { strokeColor: color, fontSize: 12, offset: [8, 8] },
                        },
                    );
                    const p2 = board.create(
                        "point",
                        [
                            () => evalNum(atFn) + 1,
                            () => {
                                const x0 = evalNum(atFn);
                                const y0 = evalNum(fn, { x: x0 });
                                const slope = (evalNum(fn, { x: x0 + h }) - evalNum(fn, { x: x0 - h })) / (2 * h);
                                return y0 + slope;
                            },
                        ],
                        { visible: false, fixed: true },
                    );
                    board.create("line", [p1, p2], {
                        strokeColor: color,
                        strokeWidth: 1.8,
                        dash: el.dash ?? 2,
                    });
                    break;
                }

                case "point": {
                    const xFn = compileExpr(el.x, 0);
                    const yFn = compileExpr(el.y, 0);
                    board.create("point", [() => evalNum(xFn), () => evalNum(yFn)], {
                        name: el.label ?? el.name ?? "",
                        size: el.size ?? 3.5,
                        fillColor: color,
                        strokeColor: color,
                        fixed: true,
                        label: { strokeColor: fgColor, fontSize: 12, offset: [8, 8] },
                    });
                    break;
                }

                case "vector":
                case "arrow":
                case "segment":
                case "line": {
                    const x1 = compileExpr(el.from?.[0], 0);
                    const y1 = compileExpr(el.from?.[1], 0);
                    const x2 = compileExpr(el.to?.[0], 1);
                    const y2 = compileExpr(el.to?.[1], 1);
                    const jxgType =
                        el.type === "vector" || el.type === "arrow"
                            ? "arrow"
                            : el.type === "line"
                              ? "line"
                              : "segment";
                    board.create(
                        jxgType,
                        [
                            [() => evalNum(x1), () => evalNum(y1)],
                            [() => evalNum(x2), () => evalNum(y2)],
                        ],
                        {
                            strokeColor: color,
                            strokeWidth: el.width ?? 2.2,
                            dash: el.dash ?? 0,
                            name: el.label || "",
                            withLabel: Boolean(el.label),
                            label: { strokeColor: color, fontSize: 12, offset: [6, 8] },
                        },
                    );
                    break;
                }

                case "circle": {
                    const cx = compileExpr(el.center?.[0], 0);
                    const cy = compileExpr(el.center?.[1], 0);
                    const r = compileExpr(el.radius, 1);
                    board.create("circle", [[() => evalNum(cx), () => evalNum(cy)], () => Math.abs(evalNum(r))], {
                        strokeColor: color,
                        strokeWidth: el.width ?? 2,
                        dash: el.dash ?? 0,
                        fillColor: el.fill ?? color,
                        fillOpacity: el.fillOpacity ?? (el.fill ? 0.16 : 0),
                        name: el.label || "",
                        withLabel: Boolean(el.label),
                        label: { strokeColor: fgColor, fontSize: 12 },
                    });
                    break;
                }

                case "polygon": {
                    const pts = (el.points ?? []).map((p) => {
                        const px = compileExpr(p[0], 0);
                        const py = compileExpr(p[1], 0);
                        return board.create("point", [() => evalNum(px), () => evalNum(py)], {
                            visible: false,
                            fixed: true,
                        });
                    });
                    if (pts.length >= 3) {
                        board.create("polygon", pts, {
                            fillColor: el.fill ?? color,
                            fillOpacity: el.fillOpacity ?? 0.18,
                            borders: { strokeColor: color, strokeWidth: el.width ?? 1.8 },
                            name: el.label || "",
                            withLabel: Boolean(el.label),
                            label: { strokeColor: fgColor, fontSize: 12 },
                        });
                    }
                    break;
                }

                case "vectorField":
                case "slopeField": {
                    const dxFn = compileExpr(el.dx, 1);
                    const dyFn = compileExpr(el.dy, 0);
                    const density = Math.max(4, Math.min(18, Math.round(el.density ?? 10)));
                    const scale = Number.isFinite(el.scale) ? Number(el.scale) : 0.65;
                    const normalize = el.normalize !== false;
                    const [xMin, yMax, xMax, yMin] = bbox;
                    const stepX = (xMax - xMin) / density;
                    const stepY = (yMax - yMin) / density;
                    const arrowLen = Math.min(stepX, stepY) * scale;

                    for (let ix = 0; ix <= density; ix++) {
                        for (let iy = 0; iy <= density; iy++) {
                            const gx = xMin + (ix + 0.5) * stepX;
                            const gy = yMin + (iy + 0.5) * stepY;
                            if (gx >= xMax || gy >= yMax) continue;
                            board.create(
                                el.type === "slopeField" ? "segment" : "arrow",
                                [
                                    [gx, gy],
                                    [
                                        () => {
                                            const vx = evalNum(dxFn, { x: gx, y: gy });
                                            const vy = evalNum(dyFn, { x: gx, y: gy });
                                            const mag = Math.hypot(vx, vy);
                                            if (!Number.isFinite(mag) || mag < 1e-8) return gx;
                                            return gx + (normalize ? (vx / mag) * arrowLen : vx * scale * 0.25);
                                        },
                                        () => {
                                            const vx = evalNum(dxFn, { x: gx, y: gy });
                                            const vy = evalNum(dyFn, { x: gx, y: gy });
                                            const mag = Math.hypot(vx, vy);
                                            if (!Number.isFinite(mag) || mag < 1e-8) return gy;
                                            return gy + (normalize ? (vy / mag) * arrowLen : vy * scale * 0.25);
                                        },
                                    ],
                                ],
                                {
                                    strokeColor: color,
                                    strokeWidth: 1.3,
                                    strokeOpacity: 0.78,
                                    lastArrow: el.type === "vectorField" ? { type: 2, size: 4 } : false,
                                },
                            );
                        }
                    }
                    break;
                }

                case "text": {
                    const tx = compileExpr(el.x, 0);
                    const ty = compileExpr(el.y, 0);
                    board.create("text", [() => evalNum(tx), () => evalNum(ty), el.text ?? ""], {
                        strokeColor: el.color || fgColor,
                        fontSize: el.size ?? 12,
                        fixed: true,
                    });
                    break;
                }
            }
        } catch (err) {
            console.warn("[LearnHarness Visual] Failed to render element:", el, err);
        }
    }

    // ─── Interactive HTML Controls (Sliders + Animation Bar) ─────────────────
    const sliderInputs: Array<{ name: string; input: HTMLInputElement; readout: HTMLElement; init: number }> = [];
    let rafId: number | null = null;
    let playing = false;
    let lastFrameMs = 0;

    if (sliders.length > 0 || animVar) {
        const controls = document.createElement("div");
        controls.className = "lh-mathboard__controls";

        if (animVar) {
            const row = document.createElement("div");
            row.className = "lh-mathboard__anim-row";

            const playBtn = document.createElement("button");
            playBtn.type = "button";
            playBtn.className = "lh-visual-btn lh-visual-btn--play";
            playBtn.textContent = "▶ Play";

            const labelEl = document.createElement("span");
            labelEl.className = "lh-mathboard__slider-label";
            labelEl.textContent = anim?.label || animVar;

            const range = document.createElement("input");
            range.type = "range";
            range.className = "lh-mathboard__range";
            range.min = String(animMin);
            range.max = String(animMax);
            range.step = String(animStep);
            range.value = String(env[animVar]);

            const readout = document.createElement("span");
            readout.className = "lh-mathboard__readout";
            readout.textContent = Number(env[animVar]).toFixed(2);

            const stopAnim = () => {
                playing = false;
                playBtn.textContent = "▶ Play";
                if (rafId !== null) {
                    cancelAnimationFrame(rafId);
                    rafId = null;
                }
            };

            const tick = (now: number) => {
                if (!playing) return;
                if (!document.body.contains(canvasWrap)) {
                    stopAnim();
                    return;
                }
                const dtSec = lastFrameMs ? Math.min(0.1, (now - lastFrameMs) / 1000) : 0.016;
                lastFrameMs = now;
                let nextVal = (env[animVar] ?? animMin) + dtSec * animSpeed * ((animMax - animMin) / 6);
                if (nextVal > animMax) {
                    if (anim?.loop !== false) {
                        nextVal = animMin;
                    } else {
                        nextVal = animMax;
                        stopAnim();
                    }
                }
                env[animVar] = nextVal;
                range.value = String(nextVal);
                readout.textContent = nextVal.toFixed(2);
                board.update();
                if (playing) rafId = requestAnimationFrame(tick);
            };

            playBtn.addEventListener("click", () => {
                if (playing) {
                    stopAnim();
                } else {
                    playing = true;
                    lastFrameMs = 0;
                    playBtn.textContent = "⏸ Pause";
                    rafId = requestAnimationFrame(tick);
                }
            });

            range.addEventListener("input", () => {
                const v = Number(range.value);
                env[animVar] = v;
                readout.textContent = v.toFixed(2);
                board.update();
            });

            sliderInputs.push({ name: animVar, input: range, readout, init: animMin });
            row.append(playBtn, labelEl, range, readout);
            controls.appendChild(row);
        }

        for (const s of sliders) {
            if (!s || typeof s.name !== "string") continue;
            const row = document.createElement("div");
            row.className = "lh-mathboard__slider-row";

            const labelEl = document.createElement("span");
            labelEl.className = "lh-mathboard__slider-label";
            labelEl.textContent = s.label || s.name;

            const range = document.createElement("input");
            range.type = "range";
            range.className = "lh-mathboard__range";
            range.min = String(s.min);
            range.max = String(s.max);
            range.step = String(s.step ?? (s.max - s.min) / 100);
            range.value = String(env[s.name]);

            const readout = document.createElement("span");
            readout.className = "lh-mathboard__readout";
            readout.textContent = Number(env[s.name]).toFixed(2).replace(/\.00$/, "");

            range.addEventListener("input", () => {
                const v = Number(range.value);
                env[s.name] = v;
                readout.textContent = v.toFixed(2).replace(/\.00$/, "");
                board.update();
            });

            sliderInputs.push({ name: s.name, input: range, readout, init: initialEnv[s.name]! });
            row.append(labelEl, range, readout);
            controls.appendChild(row);
        }

        container.appendChild(controls);
    }

    // Attach reset helper on container for the card's Reset button
    (container as any).__lhResetBoard = () => {
        if (rafId !== null) {
            cancelAnimationFrame(rafId);
            rafId = null;
            playing = false;
            const playBtn = container.querySelector<HTMLButtonElement>(".lh-visual-btn--play");
            if (playBtn) playBtn.textContent = "▶ Play";
        }
        for (const s of sliderInputs) {
            env[s.name] = s.init;
            s.input.value = String(s.init);
            s.readout.textContent = s.init.toFixed(2).replace(/\.00$/, "");
        }
        for (const dp of draggablePoints) {
            dp.pt.moveTo([dp.initX, dp.initY], 0);
        }
        syncDraggablesToEnv();
        board.setBoundingBox(bbox, Boolean(spec.keepAspect));
        board.update();
    };

    return {
        dispose: () => {
            if (rafId !== null) {
                cancelAnimationFrame(rafId);
                rafId = null;
            }
            playing = false;
            try {
                JXG.JSXGraph.freeBoard(board);
            } catch {
                // ignore
            }
        },
    };
}

// ─── Mermaid Renderer ───────────────────────────────────────────────────────

function healMermaidSyntax(raw: string): string {
    // Auto-quote unquoted `subgraph Title (with spaces/parens)` lines that Mermaid v12 rejects
    return raw
        .trim()
        .replace(/^([ \t]*subgraph[ \t]+)(?!")([^[\r\n]+?)[ \t]*$/gm, (whole, prefix: string, title: string) => {
            const trimmed = title.trim();
            if (!trimmed || trimmed.startsWith('"') || trimmed.includes("[")) return whole;
            if (/[\s()[\]{}:,;]/.test(trimmed)) {
                return `${prefix}"${trimmed.replace(/"/g, "'")}"`;
            }
            return whole;
        });
}

async function renderMermaidInto(target: HTMLElement, code: string): Promise<void> {
    const id = `lh-mmd-${++mermaidRenderSeq}-${Math.random().toString(36).slice(2, 6)}`;
    const sandbox = document.createElement("div");
    sandbox.style.cssText = "position:fixed;left:-99999px;top:-99999px;visibility:hidden;pointer-events:none;";
    document.body.appendChild(sandbox);

    try {
        const mermaid = await loadSiyuanMermaid();
        const dark = isDarkTheme();
        mermaid.initialize({
            startOnLoad: false,
            securityLevel: "strict",
            suppressErrorRendering: true,
            theme: dark ? "dark" : "default",
            flowchart: { useMaxWidth: true, htmlLabels: true },
        });
        const healed = healMermaidSyntax(code);
        const result = await mermaid.render(id, healed, sandbox);
        const svg = typeof result === "string" ? result : result?.svg ?? "";
        if (!svg) throw new Error("Empty SVG returned by Mermaid.");
        target.innerHTML = `<div class="lh-mermaid__svg">${svg}</div>`;
    } catch (err) {
        target.innerHTML = `
            <div class="lh-visual-error">
                <div class="lh-visual-error__msg">Could not render Mermaid diagram: ${escapeHtml(
                    err instanceof Error ? err.message : String(err),
                )}</div>
                <pre class="lh-visual-error__raw"><code>${escapeHtml(code)}</code></pre>
            </div>
        `;
    } finally {
        sandbox.remove();
        // Clean up any stray error SVGs Mermaid v10-12 may still inject into document.body
        document.getElementById(`d${id}`)?.remove();
        document.getElementById(id)?.remove();
    }
}

// ─── Spec Decoding & Card Hydration ─────────────────────────────────────────

function decodeVisualSpec(encoded: string): string {
    try {
        const bin = atob(encoded);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return new TextDecoder().decode(bytes);
    } catch {
        return "";
    }
}

export function encodeVisualSpec(raw: string): string {
    const bytes = new TextEncoder().encode(raw);
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
    return btoa(bin);
}

function parseMathBoardJson(raw: string): MathBoardSpec | null {
    const cleaned = raw
        .trim()
        // Strip trailing commas if an LLM emits slightly loose JSON
        .replace(/,\s*([}\]])/g, "$1");
    try {
        const parsed = JSON.parse(cleaned);
        if (parsed && typeof parsed === "object" && Array.isArray(parsed.elements)) {
            return parsed as MathBoardSpec;
        }
        return null;
    } catch {
        return null;
    }
}

/**
 * Hydrate all `.lh-visual-mount` placeholders inside `root` into live JSXGraph / Mermaid cards.
 * Skips already-hydrated mounts so streaming updates don't flicker or reset user sliders.
 */
export function hydrateVisuals(root: ParentNode): void {
    const mounts = root.querySelectorAll<HTMLElement>(".lh-visual-mount:not([data-hydrated='1'])");
    mounts.forEach((mount) => {
        const kind = mount.dataset.visualKind;
        const encoded = mount.dataset.visualSpec || "";
        const raw = decodeVisualSpec(encoded);
        mount.dataset.hydrated = "1";

        if (kind === "visual") {
            const title = extractVisualTitle(raw);
            mount.innerHTML = `
                <div class="lh-visual-card">
                    <div class="lh-visual-card__head">
                        <span class="lh-visual-card__title">${escapeHtml(title)}</span>
                        <div class="lh-visual-card__actions">
                            <button type="button" class="lh-visual-btn" data-vact="reload" title="Reset visual">↺</button>
                            <button type="button" class="lh-visual-btn" data-vact="expand" title="Expand fullscreen">⤢</button>
                        </div>
                    </div>
                    <div class="lh-visual-card__body lh-visual-card__body--iframe"></div>
                </div>
            `;

            const body = mount.querySelector<HTMLElement>(".lh-visual-card__body")!;
            const dark = isDarkTheme();
            const handle = mountSandboxedVisual(body, raw, { dark, expanded: false });
            activeHandles.set(mount, { dispose: handle.dispose });

            mount.querySelector<HTMLButtonElement>("[data-vact='reload']")?.addEventListener("click", () => {
                handle.reload();
            });
            mount.querySelector<HTMLButtonElement>("[data-vact='expand']")?.addEventListener("click", () => {
                openVisualModal(title, (modalBody) => {
                    const modalHandle = mountSandboxedVisual(modalBody, raw, { dark: isDarkTheme(), expanded: true });
                    return () => modalHandle.dispose();
                });
            });
            return;
        }

        if (kind === "mathboard") {
            const spec = parseMathBoardJson(raw);
            if (!spec) {
                mount.innerHTML = `
                    <div class="lh-visual-card">
                        <div class="lh-visual-card__head">
                            <span class="lh-visual-card__title">Interactive Visual</span>
                        </div>
                        <div class="lh-visual-error">
                            <div class="lh-visual-error__msg">Could not parse mathboard JSON spec.</div>
                            <pre class="lh-visual-error__raw"><code>${escapeHtml(raw)}</code></pre>
                        </div>
                    </div>
                `;
                return;
            }

            const title = spec.title || "Interactive Math Board";
            const hasControls = Boolean(spec.sliders?.length || spec.animate);

            mount.innerHTML = `
                <div class="lh-visual-card">
                    <div class="lh-visual-card__head">
                        <span class="lh-visual-card__title">${escapeHtml(title)}</span>
                        <div class="lh-visual-card__actions">
                            ${hasControls ? `<button type="button" class="lh-visual-btn" data-vact="reset" title="Reset sliders & view">↺</button>` : ""}
                            <button type="button" class="lh-visual-btn" data-vact="expand" title="Expand fullscreen">⤢</button>
                        </div>
                    </div>
                    <div class="lh-visual-card__body"></div>
                    ${spec.caption ? `<div class="lh-visual-card__caption">${escapeHtml(spec.caption)}</div>` : ""}
                </div>
            `;

            const body = mount.querySelector<HTMLElement>(".lh-visual-card__body")!;
            const handle = mountMathBoard(body, spec, { expanded: false });
            activeHandles.set(mount, handle);

            mount.querySelector<HTMLButtonElement>("[data-vact='reset']")?.addEventListener("click", () => {
                (body as any).__lhResetBoard?.();
            });
            mount.querySelector<HTMLButtonElement>("[data-vact='expand']")?.addEventListener("click", () => {
                openVisualModal(title, (modalBody) => {
                    const modalHandle = mountMathBoard(modalBody, spec, { expanded: true });
                    return () => modalHandle.dispose();
                });
            });
            return;
        }

        if (kind === "mermaid") {
            mount.innerHTML = `
                <div class="lh-visual-card">
                    <div class="lh-visual-card__head">
                        <span class="lh-visual-card__title">Diagram</span>
                        <div class="lh-visual-card__actions">
                            <button type="button" class="lh-visual-btn" data-vact="insert-note" title="Insert Mermaid block into active SiYuan note">＋ Note</button>
                            <button type="button" class="lh-visual-btn" data-vact="expand" title="Expand fullscreen">⤢</button>
                        </div>
                    </div>
                    <div class="lh-visual-card__body lh-mermaid__body">
                        <div class="lh-visual-pending">Rendering diagram…</div>
                    </div>
                </div>
            `;

            const body = mount.querySelector<HTMLElement>(".lh-visual-card__body")!;
            void renderMermaidInto(body, raw);

            mount.querySelector<HTMLButtonElement>("[data-vact='insert-note']")?.addEventListener("click", () => {
                const res = insertMarkdownAtCursor("```mermaid\n" + raw.trim() + "\n```");
                if (res.ok) {
                    showMessage("Inserted Mermaid diagram into active SiYuan note.", 2400, "info");
                } else {
                    showMessage(res.reason || "Could not insert diagram into note.", 3000, "error");
                }
            });

            mount.querySelector<HTMLButtonElement>("[data-vact='expand']")?.addEventListener("click", () => {
                openVisualModal("Diagram", (modalBody) => {
                    const host = document.createElement("div");
                    host.className = "lh-mermaid__body lh-mermaid__body--expanded";
                    modalBody.appendChild(host);
                    void renderMermaidInto(host, raw);
                });
            });
            return;
        }

        if (kind === "solvegraph") {
            const spec = parseSolveGraphSpec(raw);
            if (!spec) {
                mount.innerHTML = `
                    <div class="lh-visual-card">
                        <div class="lh-visual-card__head">
                            <span class="lh-visual-card__title">Solution Flow</span>
                        </div>
                        <div class="lh-visual-error">
                            <div class="lh-visual-error__msg">Could not parse solution flow graph.</div>
                            <pre class="lh-visual-error__raw"><code>${escapeHtml(raw)}</code></pre>
                        </div>
                    </div>
                `;
                return;
            }

            mount.innerHTML = `
                <div class="lh-visual-card lh-visual-card--solvegraph">
                    <div class="lh-visual-card__head">
                        <span class="lh-visual-card__title">${escapeHtml(spec.title)}</span>
                        <div class="lh-visual-card__actions">
                            <button type="button" class="lh-visual-btn" data-vact="insert-note" title="Insert flow graph into active SiYuan note as Mermaid">＋ Note</button>
                            <button type="button" class="lh-visual-btn" data-vact="expand" title="Expand fullscreen">⤢</button>
                        </div>
                    </div>
                    <div class="lh-visual-card__body lh-visual-card__body--solvegraph"></div>
                </div>
            `;

            const body = mount.querySelector<HTMLElement>(".lh-visual-card__body")!;
            const handle = mountSolveGraph(body, spec, { expanded: false });
            activeHandles.set(mount, handle);

            mount.querySelector<HTMLButtonElement>("[data-vact='insert-note']")?.addEventListener("click", () => {
                const mermaidCode = solveGraphToMermaid(spec);
                const res = insertMarkdownAtCursor("```mermaid\n" + mermaidCode + "\n```");
                if (res.ok) {
                    showMessage("Inserted solution flow graph into active SiYuan note.", 2400, "info");
                } else {
                    showMessage(res.reason || "Could not insert flow graph into note.", 3000, "error");
                }
            });

            mount.querySelector<HTMLButtonElement>("[data-vact='expand']")?.addEventListener("click", () => {
                openVisualModal(spec.title, (modalBody) => {
                    const host = document.createElement("div");
                    host.className = "lh-visual-card__body lh-visual-card__body--solvegraph";
                    modalBody.appendChild(host);
                    const modalHandle = mountSolveGraph(host, spec, { expanded: true });
                    return () => modalHandle.dispose();
                });
            });
        }
    });
}
