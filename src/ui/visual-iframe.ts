/**
 * Sandboxed Interactive Visual Widget Renderer (`<iframe sandbox="allow-scripts">`).
 *
 * Renders self-contained HTML / SVG / Canvas / Three.js visuals in an opaque-origin
 * sandboxed iframe with:
 *   - Live SiYuan light/dark theme tokens injected as CSS variables
 *   - Offline Three.js (`window.THREE`) loaded lazily from `visuals/three.bundle.js`
 *   - Built-in `window.LH3D` Physics/Math 3D helper kit (orbit camera, 3D arrows,
 *     parametric surfaces, glowing 3D curves/loops, projected HTML labels)
 *   - Automatic height syncing via `postMessage` + ResizeObserver
 *   - Contained in-iframe error boundary (never leaks outside the plugin)
 */

let cachedThreeSource: string | null = null;
let threeLoadPromise: Promise<string | null> | null = null;
let frameSeq = 0;

const frameHeightHandlers = new Map<string, (height: number) => void>();
let messageListenerAttached = false;

function ensureMessageListener(): void {
    if (messageListenerAttached || typeof window === "undefined") return;
    messageListenerAttached = true;
    window.addEventListener("message", (ev: MessageEvent) => {
        const d = ev.data;
        if (!d || typeof d !== "object" || d.type !== "lh-visual-height") return;
        const handler = frameHeightHandlers.get(String(d.frameId ?? ""));
        const h = Number(d.height);
        if (handler && Number.isFinite(h) && h > 40) {
            handler(h);
        }
    });
}

async function loadThreeBundleSource(): Promise<string | null> {
    if (cachedThreeSource !== null) return cachedThreeSource;
    if (threeLoadPromise) return threeLoadPromise;

    threeLoadPromise = (async () => {
        // 1. Primary: SiYuan static plugin asset route
        try {
            const res = await fetch("/plugins/siyuan-learnharness/visuals/three.bundle.js");
            if (res.ok) {
                const txt = await res.text();
                if (txt.length > 50000 && !txt.trimStart().startsWith("<")) {
                    cachedThreeSource = txt;
                    return txt;
                }
            }
        } catch {
            // fall through to /api/file/getFile
        }

        // 2. Fallback: SiYuan kernel getFile API
        try {
            const res = await fetch("/api/file/getFile", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ path: "/data/plugins/siyuan-learnharness/visuals/three.bundle.js" }),
            });
            if (res.status === 200) {
                const txt = await res.text();
                if (txt.length > 50000) {
                    cachedThreeSource = txt;
                    return txt;
                }
            }
        } catch {
            // ignore
        }

        threeLoadPromise = null;
        return null;
    })();

    return threeLoadPromise;
}

export function extractVisualTitle(rawHtml: string): string {
    const m = rawHtml.match(/<!--\s*title\s*:\s*([^-\n\r][^>\n\r]*?)\s*-->/i);
    if (m?.[1]?.trim()) return m[1].trim();
    const h = rawHtml.match(/<title>([^<]+)<\/title>/i);
    if (h?.[1]?.trim()) return h[1].trim();
    return "Interactive Visual";
}

function needsThreeRuntime(rawHtml: string): boolean {
    return /\b(THREE|LH3D)\b/.test(rawHtml);
}

/**
 * Lightweight 3D Physics & Math Helper Kit injected into the sandboxed iframe
 * whenever Three.js is requested. Provides orbit controls, 3D surfaces, loops,
 * 3D arrows, and crisp HTML-projected labels with zero boilerplate.
 */
const LH3D_HELPER_SCRIPT = `
(function() {
  if (typeof window.THREE === "undefined") return;
  const THREE = window.THREE;

  function toVec3(v) {
    if (v instanceof THREE.Vector3) return v.clone();
    if (Array.isArray(v)) return new THREE.Vector3(v[0] || 0, v[1] || 0, v[2] || 0);
    return new THREE.Vector3(0, 0, 0);
  }

  function createScene(container, opts) {
    opts = opts || {};
    const el = typeof container === "string" ? document.querySelector(container) : container;
    if (!el) throw new Error("LH3D.createScene: container element not found.");

    el.style.position = "relative";
    el.style.overflow = "hidden";
    if (!el.style.height) el.style.height = (opts.height || 300) + "px";

    const scene = new THREE.Scene();
    const width = el.clientWidth || 380;
    const height = el.clientHeight || 300;

    const camera = new THREE.PerspectiveCamera(opts.fov || 42, width / height, 0.05, 200);
    const initPos = toVec3(opts.cameraPos || [4.2, 3.1, 4.6]);
    const target = toVec3(opts.target || [0, 0, 0]);

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height);
    renderer.domElement.style.display = "block";
    renderer.domElement.style.width = "100%";
    renderer.domElement.style.height = "100%";
    renderer.domElement.style.cursor = "grab";
    el.appendChild(renderer.domElement);

    // Label overlay container
    const labelLayer = document.createElement("div");
    labelLayer.style.cssText = "position:absolute;inset:0;pointer-events:none;overflow:hidden;";
    el.appendChild(labelLayer);

    // Subtle orbit hint badge
    const hint = document.createElement("div");
    hint.textContent = "Drag to rotate · Scroll to zoom";
    hint.style.cssText = "position:absolute;right:8px;bottom:6px;font-size:10px;padding:2px 7px;border-radius:999px;background:rgba(15,23,42,0.55);color:#cbd5e1;pointer-events:none;transition:opacity 0.4s;";
    el.appendChild(hint);

    // 3-point soft lighting
    scene.add(new THREE.AmbientLight(0xffffff, 0.72));
    const keyLight = new THREE.DirectionalLight(0xffffff, 0.95);
    keyLight.position.set(6, 10, 8);
    scene.add(keyLight);
    const rimLight = new THREE.DirectionalLight(0x93c5fd, 0.45);
    rimLight.position.set(-7, -4, -6);
    scene.add(rimLight);

    if (opts.grid) {
      const gridSize = typeof opts.grid === "number" ? opts.grid : 6;
      const g = new THREE.GridHelper(gridSize, gridSize * 2, 0x475569, 0x334155);
      g.material.opacity = 0.28;
      g.material.transparent = true;
      scene.add(g);
    }

    // Spherical orbit camera state
    const offset = initPos.clone().sub(target);
    const spherical = new THREE.Spherical().setFromVector3(offset);
    const initRadius = spherical.radius;
    const initPhi = spherical.phi;
    const initTheta = spherical.theta;

    function updateCamera() {
      spherical.phi = Math.max(0.08, Math.min(Math.PI - 0.08, spherical.phi));
      spherical.radius = Math.max(1.2, Math.min(40, spherical.radius));
      const pos = new THREE.Vector3().setFromSpherical(spherical).add(target);
      camera.position.copy(pos);
      camera.lookAt(target);
    }
    updateCamera();

    // Pointer drag + wheel zoom
    let dragging = false;
    let lastX = 0, lastY = 0;
    const dom = renderer.domElement;

    dom.addEventListener("pointerdown", function(e) {
      dragging = true;
      lastX = e.clientX;
      lastY = e.clientY;
      dom.style.cursor = "grabbing";
      hint.style.opacity = "0";
      try { dom.setPointerCapture(e.pointerId); } catch (_) {}
    });
    dom.addEventListener("pointermove", function(e) {
      if (!dragging) return;
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;
      spherical.theta -= dx * 0.0085;
      spherical.phi -= dy * 0.0085;
      updateCamera();
    });
    const endDrag = function() {
      dragging = false;
      dom.style.cursor = "grab";
    };
    dom.addEventListener("pointerup", endDrag);
    dom.addEventListener("pointercancel", endDrag);
    dom.addEventListener("wheel", function(e) {
      e.preventDefault();
      spherical.radius *= e.deltaY > 0 ? 1.08 : 0.92;
      hint.style.opacity = "0";
      updateCamera();
    }, { passive: false });
    dom.addEventListener("dblclick", function() {
      spherical.radius = initRadius;
      spherical.phi = initPhi;
      spherical.theta = initTheta;
      updateCamera();
    });

    // Projected 3D HTML labels
    const labels = [];
    function addLabel(posOrFn, text, lOpts) {
      lOpts = lOpts || {};
      const node = document.createElement("div");
      node.textContent = text;
      node.style.cssText =
        "position:absolute;transform:translate(-50%,-50%);font-size:" + (lOpts.size || 11.5) +
        "px;font-weight:600;white-space:nowrap;padding:1px 6px;border-radius:6px;line-height:1.3;" +
        "color:" + (lOpts.color || "#f8fafc") + ";" +
        "background:" + (lOpts.bg || "rgba(15,23,42,0.72)") + ";" +
        "border:1px solid rgba(148,163,184,0.22);backdrop-filter:blur(3px);";
      labelLayer.appendChild(node);
      const entry = { posOrFn: posOrFn, el: node };
      labels.push(entry);
      return entry;
    }

    function updateLabels() {
      const w = el.clientWidth || 1;
      const h = el.clientHeight || 1;
      for (let i = 0; i < labels.length; i++) {
        const lb = labels[i];
        const raw = typeof lb.posOrFn === "function" ? lb.posOrFn() : lb.posOrFn;
        const p = toVec3(raw).project(camera);
        if (p.z > 1) {
          lb.el.style.display = "none";
        } else {
          lb.el.style.display = "block";
          lb.el.style.left = ((p.x * 0.5 + 0.5) * w) + "px";
          lb.el.style.top = ((-p.y * 0.5 + 0.5) * h) + "px";
        }
      }
    }

    // 3D Arrow (cylinder shaft + cone head)
    function addArrow(from, to, aOpts) {
      aOpts = aOpts || {};
      const color = aOpts.color !== undefined ? aOpts.color : 0xef4444;
      const radius = aOpts.radius || 0.032;
      const headRad = aOpts.headRadius || radius * 2.9;
      const headLen = aOpts.headLength || radius * 7.2;

      const group = new THREE.Group();
      const mat = new THREE.MeshStandardMaterial({ color: color, roughness: 0.35, metalness: 0.15 });
      const shaftGeo = new THREE.CylinderGeometry(radius, radius, 1, 14);
      shaftGeo.translate(0, 0.5, 0);
      const shaft = new THREE.Mesh(shaftGeo, mat);

      const headGeo = new THREE.ConeGeometry(headRad, headLen, 16);
      headGeo.translate(0, headLen * 0.5, 0);
      const head = new THREE.Mesh(headGeo, mat);

      group.add(shaft, head);
      scene.add(group);

      let curTo = toVec3(to);
      function set(f, t) {
        const a = toVec3(f);
        const b = toVec3(t);
        curTo = b;
        const dir = b.clone().sub(a);
        const len = dir.length();
        if (len < 1e-4) {
          group.visible = false;
          return;
        }
        group.visible = true;
        group.position.copy(a);
        group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
        const shaftLen = Math.max(0.01, len - headLen);
        shaft.scale.set(1, shaftLen, 1);
        head.position.set(0, shaftLen, 0);
      }
      set(from, to);

      let labelEntry = null;
      if (aOpts.label) {
        const colStr = typeof color === "number" ? "#" + color.toString(16).padStart(6, "0") : String(color);
        labelEntry = addLabel(function() {
          return curTo.clone().add(new THREE.Vector3(0, 0.22, 0));
        }, aOpts.label, { color: aOpts.labelColor || colStr });
      }
      return { group: group, set: set, label: labelEntry };
    }

    // Parametric 3D Surface with smooth normals + optional subtle wireframe
    function addSurface(fn, sOpts) {
      sOpts = sOpts || {};
      const uRange = sOpts.uRange || [0, 1];
      const vRange = sOpts.vRange || [0, Math.PI * 2];
      const uSteps = sOpts.uSteps || 28;
      const vSteps = sOpts.vSteps || 44;

      const geo = new THREE.BufferGeometry();
      const verts = new Float32Array((uSteps + 1) * (vSteps + 1) * 3);
      const indices = [];
      for (let iu = 0; iu < uSteps; iu++) {
        for (let iv = 0; iv < vSteps; iv++) {
          const a = iu * (vSteps + 1) + iv;
          const b = (iu + 1) * (vSteps + 1) + iv;
          const c = (iu + 1) * (vSteps + 1) + (iv + 1);
          const d = iu * (vSteps + 1) + (iv + 1);
          indices.push(a, b, d, b, c, d);
        }
      }
      geo.setIndex(indices);
      const posAttr = new THREE.BufferAttribute(verts, 3);
      geo.setAttribute("position", posAttr);

      function update(nextFn) {
        const evalFn = nextFn || fn;
        let ptr = 0;
        for (let iu = 0; iu <= uSteps; iu++) {
          const u = uRange[0] + (uRange[1] - uRange[0]) * (iu / uSteps);
          for (let iv = 0; iv <= vSteps; iv++) {
            const v = vRange[0] + (vRange[1] - vRange[0]) * (iv / vSteps);
            const p = evalFn(u, v);
            verts[ptr++] = p[0] || 0;
            verts[ptr++] = p[1] || 0;
            verts[ptr++] = p[2] || 0;
          }
        }
        posAttr.needsUpdate = true;
        geo.computeVertexNormals();
      }
      update(fn);

      const mat = new THREE.MeshPhysicalMaterial({
        color: sOpts.color !== undefined ? sOpts.color : 0x3b82f6,
        transparent: true,
        opacity: sOpts.opacity !== undefined ? sOpts.opacity : 0.48,
        roughness: 0.3,
        metalness: 0.05,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(geo, mat);
      scene.add(mesh);

      let wire = null;
      if (sOpts.wireframe !== false) {
        const wMat = new THREE.MeshBasicMaterial({
          color: sOpts.wireColor !== undefined ? sOpts.wireColor : 0x93c5fd,
          wireframe: true,
          transparent: true,
          opacity: sOpts.wireframeOpacity !== undefined ? sOpts.wireframeOpacity : 0.22,
        });
        wire = new THREE.Mesh(geo, wMat);
        scene.add(wire);
      }

      return { mesh: mesh, wire: wire, geometry: geo, update: update };
    }

    // Smooth 3D Tube Curve / Loop with optional directional cones
    function addCurve(fn, cOpts) {
      cOpts = cOpts || {};
      const tRange = cOpts.tRange || [0, Math.PI * 2];
      const steps = cOpts.steps || 72;
      const closed = Boolean(cOpts.closed);
      const radius = cOpts.radius || 0.04;
      const color = cOpts.color !== undefined ? cOpts.color : 0x38bdf8;

      const pts = [];
      for (let i = 0; i <= steps; i++) {
        const t = tRange[0] + (tRange[1] - tRange[0]) * (i / steps);
        const p = fn(t);
        pts.push(new THREE.Vector3(p[0] || 0, p[1] || 0, p[2] || 0));
      }
      const curve = new THREE.CatmullRomCurve3(pts, closed);
      const geo = new THREE.TubeGeometry(curve, steps, radius, 10, closed);
      const mat = new THREE.MeshStandardMaterial({
        color: color,
        emissive: color,
        emissiveIntensity: 0.28,
        roughness: 0.3,
      });
      const mesh = new THREE.Mesh(geo, mat);
      scene.add(mesh);

      const arrowCount = Number(cOpts.arrows) || 0;
      if (arrowCount > 0) {
        const coneGeo = new THREE.ConeGeometry(radius * 2.8, radius * 6.8, 14);
        for (let k = 0; k < arrowCount; k++) {
          const u = (k + 0.5) / arrowCount;
          const pos = curve.getPointAt(u);
          const tan = curve.getTangentAt(u).normalize();
          const cone = new THREE.Mesh(coneGeo, mat);
          cone.position.copy(pos);
          cone.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), tan);
          scene.add(cone);
        }
      }
      return { mesh: mesh, curve: curve };
    }

    if (opts.axes) {
      const aLen = typeof opts.axes === "number" ? opts.axes : 2.2;
      addArrow([0, 0, 0], [aLen, 0, 0], { color: 0xef4444, radius: 0.018, label: "x" });
      addArrow([0, 0, 0], [0, aLen, 0], { color: 0x10b981, radius: 0.018, label: "y" });
      addArrow([0, 0, 0], [0, 0, aLen], { color: 0x3b82f6, radius: 0.018, label: "z" });
    }

    // Resize handling
    const ro = new ResizeObserver(function() {
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (w > 0 && h > 0) {
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h);
      }
    });
    ro.observe(el);

    const frameCallbacks = [];
    function onFrame(cb) { frameCallbacks.push(cb); }

    let lastTime = performance.now();
    let elapsed = 0;
    function loop(now) {
      requestAnimationFrame(loop);
      if (document.hidden) return;
      const dt = Math.min(0.05, (now - lastTime) / 1000);
      lastTime = now;
      elapsed += dt;
      for (let i = 0; i < frameCallbacks.length; i++) {
        try { frameCallbacks[i](dt, elapsed); } catch (_) {}
      }
      updateLabels();
      renderer.render(scene, camera);
    }
    requestAnimationFrame(loop);

    return {
      scene: scene,
      camera: camera,
      renderer: renderer,
      addArrow: addArrow,
      addSurface: addSurface,
      addCurve: addCurve,
      addLabel: addLabel,
      onFrame: onFrame,
      resetView: function() {
        spherical.radius = initRadius;
        spherical.phi = initPhi;
        spherical.theta = initTheta;
        updateCamera();
      },
    };
  }

  window.LH3D = { createScene: createScene };
})();
`;

function buildVisualSrcdoc(
    userHtml: string,
    opts: { frameId: string; dark: boolean; threeSource: string | null; expanded: boolean },
): string {
    const { frameId, dark, threeSource, expanded } = opts;
    const safeThree = threeSource ? threeSource.replace(/<\/script/gi, "<\\/script") : "";
    const safeHelper = LH3D_HELPER_SCRIPT.replace(/<\/script/gi, "<\\/script");

    const themeVars = dark
        ? `
          --bg: #161822;
          --surface: #1e2130;
          --surface-2: #262a3d;
          --text: #e2e8f0;
          --muted: #94a3b8;
          --border: rgba(148, 163, 184, 0.22);
          --accent: #60a5fa;
          --red: #f87171;
          --green: #34d399;
          --amber: #fbbf24;
          --purple: #c084fc;
          --cyan: #22d3ee;
        `
        : `
          --bg: #f8fafc;
          --surface: #ffffff;
          --surface-2: #f1f5f9;
          --text: #0f172a;
          --muted: #475569;
          --border: rgba(15, 23, 42, 0.14);
          --accent: #2563eb;
          --red: #dc2626;
          --green: #059669;
          --amber: #d97706;
          --purple: #9333ea;
          --cyan: #0891b2;
        `;

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<style>
  :root { ${themeVars} }
  *, *::before, *::after { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: var(--bg);
    color: var(--text);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    font-size: 13px;
    line-height: 1.45;
    overflow-x: hidden;
  }
  #lh-root {
    width: 100%;
    padding: ${expanded ? "12px" : "8px"};
  }
  svg { max-width: 100%; height: auto; display: block; margin: 0 auto; }
  canvas { max-width: 100%; display: block; }
  .ctrl-bar {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin-top: 8px;
    padding: 8px 10px;
    border-radius: 8px;
    background: var(--surface);
    border: 1px solid var(--border);
  }
  .ctrl-row {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 12px;
  }
  .ctrl-row label {
    color: var(--muted);
    min-width: 72px;
    font-weight: 500;
  }
  .ctrl-row .val {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 11.5px;
    color: var(--text);
    min-width: 44px;
    text-align: right;
  }
  input[type="range"] {
    flex: 1;
    accent-color: var(--accent);
    cursor: pointer;
  }
  button {
    appearance: none;
    border: 1px solid var(--border);
    background: var(--surface-2);
    color: var(--text);
    border-radius: 6px;
    padding: 4px 10px;
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
  }
  button:hover { border-color: var(--accent); color: var(--accent); }
  .lh-err {
    margin: 8px;
    padding: 10px 12px;
    border-radius: 8px;
    border: 1px solid rgba(239,68,68,0.45);
    background: rgba(239,68,68,0.12);
    color: var(--red);
    font-size: 12px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    white-space: pre-wrap;
  }
</style>
<script>
  (function() {
    var FRAME_ID = ${JSON.stringify(frameId)};
    function reportErr(msg) {
      var box = document.getElementById("lh-err-box");
      if (!box) {
        box = document.createElement("div");
        box.id = "lh-err-box";
        box.className = "lh-err";
        document.body.appendChild(box);
      }
      box.textContent = "Visual error: " + String(msg || "Unknown error");
      reportHeight();
    }
    window.addEventListener("error", function(e) {
      reportErr(e.message || (e.error && e.error.message) || "Script error");
    });
    window.addEventListener("unhandledrejection", function(e) {
      reportErr(e.reason && e.reason.message ? e.reason.message : e.reason);
    });
    function reportHeight() {
      var root = document.getElementById("lh-root") || document.body;
      var h = Math.ceil(Math.max(root.scrollHeight, document.body.scrollHeight));
      if (h > 40) {
        try { window.parent.postMessage({ type: "lh-visual-height", frameId: FRAME_ID, height: h }, "*"); } catch (_) {}
      }
    }
    window.addEventListener("DOMContentLoaded", function() {
      reportHeight();
      setTimeout(reportHeight, 120);
      setTimeout(reportHeight, 450);
      if (typeof ResizeObserver !== "undefined") {
        var ro = new ResizeObserver(reportHeight);
        ro.observe(document.getElementById("lh-root") || document.body);
      }
    });
  })();
</script>
${safeThree ? `<script>${safeThree}</script><script>${safeHelper}</script>` : ""}
</head>
<body>
<div id="lh-root">
${userHtml}
</div>
</body>
</html>`;
}

export function mountSandboxedVisual(
    container: HTMLElement,
    rawHtml: string,
    opts: { dark: boolean; expanded?: boolean },
): { dispose: () => void; reload: () => void } {
    ensureMessageListener();
    let disposed = false;
    let currentFrameId: string | null = null;
    let iframe: HTMLIFrameElement | null = null;

    const minH = opts.expanded ? 460 : 220;
    const maxH = opts.expanded ? Math.max(540, Math.round(window.innerHeight * 0.74)) : 540;

    const mountFrame = async () => {
        if (disposed) return;
        if (currentFrameId) {
            frameHeightHandlers.delete(currentFrameId);
            currentFrameId = null;
        }
        container.innerHTML = `<div class="lh-visual-pending">Loading interactive visual…</div>`;

        const wantThree = needsThreeRuntime(rawHtml);
        const threeSource = wantThree ? await loadThreeBundleSource() : null;
        if (disposed) return;

        const frameId = `lh-vf-${++frameSeq}-${Math.random().toString(36).slice(2, 6)}`;
        currentFrameId = frameId;

        iframe = document.createElement("iframe");
        iframe.className = "lh-visual-iframe";
        iframe.setAttribute("sandbox", "allow-scripts");
        iframe.setAttribute("referrerpolicy", "no-referrer");
        iframe.style.height = `${opts.expanded ? Math.min(580, maxH) : 320}px`;

        frameHeightHandlers.set(frameId, (reportedHeight) => {
            if (!iframe || disposed) return;
            const clamped = Math.max(minH, Math.min(maxH, reportedHeight + 4));
            iframe.style.height = `${clamped}px`;
        });

        iframe.srcdoc = buildVisualSrcdoc(rawHtml, {
            frameId,
            dark: opts.dark,
            threeSource,
            expanded: Boolean(opts.expanded),
        });

        container.innerHTML = "";
        container.appendChild(iframe);
    };

    void mountFrame();

    return {
        reload: () => {
            void mountFrame();
        },
        dispose: () => {
            disposed = true;
            if (currentFrameId) {
                frameHeightHandlers.delete(currentFrameId);
                currentFrameId = null;
            }
            if (iframe) {
                iframe.srcdoc = "";
                iframe.remove();
                iframe = null;
            }
        },
    };
}
