    /* ============================================================
       VectoSculpt Studio — rebuilt editor engine
       Highlights of this version:
       - Real SVG path parser; all paths normalized to ABSOLUTE coords
       - Anchor points vs. bezier control points are distinguished
       - Whole-shape dragging (translate) in Pointer mode
       - Node drag + node delete that stitches neighbours (keeps layer)
       - Transform-aware handle overlay (handles track rotate/translate)
       - Full-snapshot undo/redo (preserves every attribute)
       - navigator.clipboard for copy (execCommand fallback)
       ============================================================ */

    const SVGNS = "http://www.w3.org/2000/svg";
    const createNS = (t) => document.createElementNS(SVGNS, t);
    const round2 = (n) => Math.round((+n + Number.EPSILON) * 100) / 100;

    // ---------- Global state ----------
    let zoomLevel = 1.0;
    let selectedPath = null;
    let documentDirty = false;             // true while the drawing has edits that are not in Saved Images yet
    let dirtySeq = 0;                      // counts edits, so a save can tell whether it wrote the latest one
    function markDirty() { documentDirty = true; dirtySeq++; }
    let currentMode = 'select';           // select | node | draw-path | draw-rect | draw-circle
    let panX = 0, panY = 0, dragStartX = 0, dragStartY = 0;
    // Viewport pan is triggered by Ctrl/Cmd + left-drag, or a middle-mouse drag
    const isPanTrigger = (e) => e.button === 1 || ((e.ctrlKey || e.metaKey) && e.button === 0);

    // Unified interaction state
    let dragMode = null;                   // 'pan' | 'shape' | 'anchor' | 'control'
    let dragIndex = null;
    let shapeDragStart = null;
    let selectedHandle = null;             // { kind:'anchor', index } or null
    let selectedSegment = null;            // { cmdIdx } — a whole segment selected in node mode

    // Active geometry model for the selected element
    let activeCommands = [];               // absolute path command objects (paths only)
    let activeHandles = [];                // anchor handles (paths) OR shape handles
    let activeControls = [];               // bezier control-point handles (paths, node mode)
    let activeArcHandles = [];             // arc radius handles (one per A command, node mode)

    // Handle-overlay DOM references (kept so drags update in place instead of rebuilding)
    let overlayGroup = null;               // the <g> holding all handle elements (mirrors selectedPath transform)
    let outlineDom = null;                 // dashed selection outline element
    let anchorDoms = [];                   // parallel to activeHandles  → anchor circle elements
    let controlDoms = [];                  // parallel to activeControls → control circle elements
    let arcDoms = [];                      // parallel to activeArcHandles → arc rect elements
    let lineRecs = [];                     // control-connector lines: { el, aIdx, cmdIdx, xi, yi }
    let overlaySig = '';                   // structural signature of what drawHandles last drew
    let selectedAnchorDom = null;          // the anchor circle currently drawn as the selected node
    let overlayParentTf = '';              // transform of the selected shape's parent, as the overlay group's prefix
    let overlayVs = 1;                     // 1 / the selected shape's total scale (keeps handles a constant size)
    let multiOutlines = [];                // multi-selection overlay: { el, g } per selected shape
    let multiFrame = null;                 // multi-selection frame: { el, x, y } as last drawn

    // Pen drawing
    let drawingPoints = [];
    let lineStartSnap = null;               // snap node the Line tool's first click landed on (for line→path joining)
    let penSnapGrid = null;                 // Map<cellKey, node[]> uniform spatial grid over the snap targets
    let penSnapCell = 32;                   // grid cell size in svg-user units (sized to the drawing, see rebuildSnapIndex)
    let penAttach = null;                   // { el, end:'start'|'end' } when the pen extends an open path

    // Layer list virtualization
    let layerModel = [];                    // element refs backing the layer list (source of truth for count)
    let layerRowHeight = 0;                 // measured fixed row height (px)
    let layerScrollRaf = null;              // rAF handle coalescing scroll re-renders
    let layerListWired = false;             // one-time event wiring flag

    // Canvas / artboard selection + resize
    let canvasSelected = false;
    let canvasResizeDir = null;
    let canvasResizeStart = null;

    // Multi-selection + marquee + group drag
    let selection = [];              // all currently selected elements
    let groupDragStart = null;
    let marquePending = null;        // {x,y} client — potential marquee before threshold
    let marqueeOrigin = null, marqueeLast = null, marqueeBox = null;
    let didMarquee = false;          // suppress the click that follows a marquee drag
    let didShapeInteract = false;    // suppress viewport click deselection after shape/node mousedown

    // ---------- DOM ----------
    const svgSandbox = document.getElementById('svg-sandbox');
    const handlesOverlay = document.getElementById('handles-overlay');
    const canvasWrapper = document.getElementById('canvas-wrapper');
    const layerItemsContainer = document.getElementById('layer-items-container');
    const layersEmpty = document.getElementById('layers-empty');
    const layerCountBadge = document.getElementById('layer-count');
    const canvasLayerRow = document.getElementById('canvas-layer-row');
    const canvasLayerDims = document.getElementById('canvas-layer-dims');
    const landingSplash = document.getElementById('landing-splash');
    const liveCodeInspector = document.getElementById('live-code-inspector');

    const contextMenu = document.getElementById('context-menu');
    const ctxDeleteNode = document.getElementById('ctx-delete-node');
    const ctxDeleteElement = document.getElementById('ctx-delete-element');
    const ctxDuplicateElement = document.getElementById('ctx-duplicate-element');
    const ctxBringFront = document.getElementById('ctx-bring-front');
    const ctxSendBack = document.getElementById('ctx-send-back');
    const ctxConvertPath = document.getElementById('ctx-convert-path');

    const toolSelect = document.getElementById('tool-select');
    const toolNodes = document.getElementById('tool-nodes');
    // Hand-drawn shape icons for the floating draw toolbar. `currentColor` makes them track
    // each button's text colour, so hover / active / light-dark theming all work for free.
    const ICON_ATTRS = 'viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"';
    const NODE_DOT = (x, y) => `<circle cx="${x}" cy="${y}" r="1.7" fill="currentColor" stroke="none"/>`;
    const DRAW_TOOL_ICONS = {
        'draw-path':    `<svg ${ICON_ATTRS}><polyline points="4,18 10,8 15,14 20,5"/>${NODE_DOT(4,18)}${NODE_DOT(10,8)}${NODE_DOT(15,14)}${NODE_DOT(20,5)}</svg>`,
        'draw-line':    `<svg ${ICON_ATTRS}><line x1="5" y1="19" x2="19" y2="5"/>${NODE_DOT(5,19)}${NODE_DOT(19,5)}</svg>`,
        'draw-arc':     `<svg ${ICON_ATTRS}><path d="M4 18 A 13 13 0 0 1 20 6"/>${NODE_DOT(4,18)}${NODE_DOT(20,6)}</svg>`,
        'draw-rect':    `<svg ${ICON_ATTRS}><rect x="4" y="6" width="16" height="12" rx="1.5"/></svg>`,
        'draw-circle':  `<svg ${ICON_ATTRS}><circle cx="12" cy="12" r="8"/></svg>`,
        'draw-ellipse': `<svg ${ICON_ATTRS}><ellipse cx="12" cy="12" rx="9" ry="6"/></svg>`,
    };
    // Populate the floating toolbar buttons with their SVG icons.
    function paintDrawToolIcons() {
        document.querySelectorAll('.draw-tool-btn').forEach(b => {
            const ic = DRAW_TOOL_ICONS[b.dataset.draw]; if (ic) b.innerHTML = ic;
        });
    }
    const btnUndo = document.getElementById('action-undo');
    const btnRedo = document.getElementById('action-redo');

    const selectionPlaceholder = document.getElementById('selection-placeholder');
    const propertiesCard = document.getElementById('properties-card');
    const propId = document.getElementById('prop-id');
    const propType = document.getElementById('prop-type');
    const propColorInput = document.getElementById('prop-color-input');
    const propColorHex = document.getElementById('prop-color-hex');
    const propStrokeColor = document.getElementById('prop-stroke-color');
    const propStrokeWidth = document.getElementById('prop-stroke-width');
    const propStrokeDash = document.getElementById('prop-stroke-dash');
    const propOpacity = document.getElementById('prop-opacity');
    const propRotate = document.getElementById('prop-rotate');
    const rotateVal = document.getElementById('rotate-val');

    // Generic modal dialog — one template in the HTML, configured per call. Pass a left icon
    // (with a colour tone), title, message, and an array of buttons { label, icon?, variant?,
    // onClick? }. Clicking a button (or the backdrop / Esc) closes the dialog first; a button's
    // onClick then runs. Replaces the old one-modal-per-question markup.
    const DIALOG_TONES = {
        danger:  'bg-red-500/10 border-red-500/20 text-red-500',
        primary: 'bg-emerald-500/10 border-emerald-500/20 text-emerald-400',
        info:    'bg-sky-500/10 border-sky-500/20 text-sky-400',
    };
    const DIALOG_VARIANTS = {
        neutral:       'bg-zinc-800 hover:bg-zinc-700 text-zinc-200',
        primary:       'bg-emerald-500 hover:bg-emerald-400 text-zinc-950',
        danger:        'bg-red-500 hover:bg-red-400 text-white',
        'danger-ghost':'bg-zinc-800 hover:bg-zinc-700 text-red-400',
    };
    let _dialogOnCancel = null;
    function showDialog(opts) {
        const iconBox = document.getElementById('app-dialog-icon');
        iconBox.className = 'h-10 w-10 rounded-lg flex items-center justify-center shrink-0 border ' + (DIALOG_TONES[opts.tone] || DIALOG_TONES.primary);
        iconBox.innerHTML = `<i class="${opts.icon || 'fa-solid fa-circle-info'} text-lg"></i>`;
        document.getElementById('app-dialog-title').innerText = opts.title || '';
        const msgEl = document.getElementById('app-dialog-message');
        msgEl.innerText = opts.message || '';
        msgEl.classList.toggle('hidden', !opts.message);

        const btnRow = document.getElementById('app-dialog-buttons');
        btnRow.replaceChildren();
        (opts.buttons || [{ label: 'OK', variant: 'neutral' }]).forEach(b => {
            const btn = document.createElement('button');
            btn.className = 'px-4 py-2 text-xs font-semibold rounded-lg transition flex items-center gap-1.5 ' + (DIALOG_VARIANTS[b.variant] || DIALOG_VARIANTS.neutral);
            if (b.icon) { const i = document.createElement('i'); i.className = b.icon; btn.appendChild(i); }
            btn.appendChild(document.createTextNode(b.label));
            btn.addEventListener('click', () => { closeAppDialog(); if (b.onClick) b.onClick(); });
            btnRow.appendChild(btn);
        });

        _dialogOnCancel = opts.onCancel || null;
        document.getElementById('app-dialog').classList.remove('hidden');
    }
    // Close without invoking a button. Used by Cancel affordances (backdrop, Esc); runs onCancel.
    function closeAppDialog(cancelled) {
        document.getElementById('app-dialog').classList.add('hidden');
        if (cancelled && _dialogOnCancel) _dialogOnCancel();
        _dialogOnCancel = null;
    }
    function dialogIsOpen() { return !document.getElementById('app-dialog').classList.contains('hidden'); }

    function triggerAlert(title, message) {
        showDialog({ tone: 'danger', icon: 'fa-solid fa-triangle-exclamation', title, message, buttons: [{ label: 'OK', variant: 'neutral' }] });
    }
    function hideModeNotice() { const b = document.getElementById('mode-notice-bar'); if (b) b.classList.add('hidden'); }
    function modeHintsHidden() { try { return localStorage.getItem('vs_hideModeHints') === '1'; } catch (_) { return false; } }
    function showModeNotice() { if (!modeHintsHidden()) document.getElementById('mode-notice-bar').classList.remove('hidden'); }

    function getSvg() { return svgSandbox.querySelector('svg'); }

    // The element types the editor treats as layers…
    const SHAPE_TAGS = 'path, polygon, polyline, rect, circle, ellipse, line';
    const SHAPE_TAG_SET = new Set(['path', 'polygon', 'polyline', 'rect', 'circle', 'ellipse', 'line']);
    // …unless they sit inside a definition (clip paths, patterns, symbols, markers…): those
    // are never drawn on their own, so they are not layers and must not be selected,
    // snapped to, listed or deleted.
    const NON_LAYER_PARENTS = 'defs, clipPath, mask, pattern, marker, symbol';
    function isLayerShape(el) { return !!el && SHAPE_TAG_SET.has(el.tagName) && !el.closest(NON_LAYER_PARENTS); }
    function layerShapes(root) { return root ? [...root.querySelectorAll(SHAPE_TAGS)].filter(el => !el.closest(NON_LAYER_PARENTS)) : []; }
    // The layer shape under an event target (or null).
    function shapeFromTarget(t) {
        const el = t && t.closest ? t.closest(SHAPE_TAGS) : null;
        return el && svgSandbox.contains(el) && isLayerShape(el) ? el : null;
    }

    // Ids inside the drawing are looked up INSIDE the drawing only — never document-wide,
    // where an imported id could resolve to one of the editor's own elements.
    function findSvgElementById(id) {
        const svg = getSvg();
        if (!svg || !id) return null;
        try { return svg.querySelector('#' + CSS.escape(id)); } catch (_) { return null; }
    }
    // Ids used by the editor's own UI (captured at startup, before any drawing is loaded).
    // A drawing may not reuse them: page code relies on document.getElementById for these.
    let PAGE_IDS = new Set();
    // Tailwind's in-browser compiler rebuilds its stylesheet the first time it meets a class
    // name, and a replaced stylesheet restyles every shape in the drawing: about 100 ms on a
    // large one, once for each of these names as it first appeared (first click, first node
    // handle, first snap...). Showing it the names the editor adds from script now, while the
    // page is still empty, gets that over with. The probe element is removed again at once.
    const SCRIPT_ONLY_CLASSES = 'canvas-selected selection-outline marching node-handle selected-node control-handle control-line ' +
        'arc-handle segment-selected snap-indicator multi-frame canvas-frame canvas-handle drawing-indicator drawing-preview-line ' +
        'outline-mode saved-card group group-hover:opacity-100 object-contain max-h-full max-w-full h-32 w-6 px-2.5 top-1.5 right-1.5 ' +
        'opacity-100 bg-cyan-400/10 bg-cyan-500/5 bg-emerald-500/5 bg-violet-500/5 bg-red-600/90 hover:bg-red-500 border-cyan-400 ' +
        'border-cyan-500/30 border-emerald-500/30 border-violet-500/30 border-zinc-700/40 border-zinc-700/50 hover:border-emerald-500/60';
    function primeScriptClasses() {
        const probe = document.createElement('div');
        probe.hidden = true;
        probe.className = SCRIPT_ONLY_CLASSES;
        document.body.appendChild(probe);
        setTimeout(() => probe.remove(), 0);
    }

    function capturePageIds() { PAGE_IDS = new Set([...document.querySelectorAll('[id]')].map(e => e.id)); }
    // Make every id in a freshly parsed drawing unique and distinct from the page's ids.
    //  · a later duplicate gets a new id (references keep pointing at the first, as browsers resolve them)
    //  · an id that collides with the page is renamed and every reference to it is rewritten
    function uniquifyIds(root) {
        const withId = [root, ...root.querySelectorAll('[id]')].filter(el => el.hasAttribute('id'));
        const all = new Set(withId.map(el => el.id));
        const seen = new Set();
        const renamed = new Map();
        const fresh = (base) => { let i = 2, c; do { c = `${base}-${i++}`; } while (all.has(c) || PAGE_IDS.has(c)); all.add(c); return c; };
        for (const el of withId) {
            const id = el.id;
            if (!id) { el.removeAttribute('id'); continue; }
            if (seen.has(id)) { el.id = fresh(id); seen.add(el.id); continue; }
            if (PAGE_IDS.has(id)) { const nid = fresh(id); renamed.set(id, nid); el.id = nid; seen.add(id); seen.add(nid); continue; }
            seen.add(id);
        }
        if (!renamed.size) return;
        const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const rules = [...renamed].map(([from, to]) => [new RegExp('#' + esc(from) + '(?![\\w-])', 'g'), '#' + to]);
        const rewrite = (v) => { let out = v; for (const [re, to] of rules) out = out.replace(re, to); return out; };
        for (const el of [root, ...root.querySelectorAll('*')]) {
            for (const attr of el.attributes) {
                if (attr.value.includes('#')) { const v = rewrite(attr.value); if (v !== attr.value) attr.value = v; }
            }
            if (el.localName === 'style' && el.textContent.includes('#')) { const t = rewrite(el.textContent); if (t !== el.textContent) el.textContent = t; }
        }
    }
    function showToast() {}
    function generateId() { return 'layer-' + Math.random().toString(36).substr(2, 9); }

    // =============================================================
    //  UNTRUSTED SVG  (imports, saved images, Raw Code edits)
    // =============================================================
    // An SVG file is markup from somewhere else: it can carry <script>, on* handlers,
    // HTML inside <foreignObject> and javascript: links. Everything that enters the page
    // is parsed in an INERT document (DOMParser never runs script or loads resources),
    // cleaned by sanitizeSvgTree, and only then imported into the live DOM.
    const XHTMLNS = 'http://www.w3.org/1999/xhtml';
    const URL_ATTRS = new Set(['href', 'xlink:href', 'src', 'action', 'formaction', 'data']);
    function isScriptUrl(v) {
        // Browsers ignore whitespace/control characters inside the scheme.
        return /^(javascript|vbscript):/i.test(String(v).replace(/[\u0000-\u0020\u007f-\u009f]+/g, ''));
    }
    function sanitizeSvgTree(root) {
        const doomed = [];
        const all = [root, ...root.querySelectorAll('*')];
        for (const el of all) {
            const name = (el.localName || '').toLowerCase();
            if (el !== root && (name === 'script' || name === 'foreignobject' || el.namespaceURI === XHTMLNS)) { doomed.push(el); continue; }
            for (const attr of [...el.attributes]) {
                const an = attr.name.toLowerCase();
                if (an.startsWith('on')) el.removeAttributeNode(attr);
                else if (URL_ATTRS.has(an) && isScriptUrl(attr.value)) el.removeAttributeNode(attr);
            }
            // SMIL can write an attribute later: <set attributeName="href" to="javascript:…">.
            if (name === 'set' || name === 'animate' || name === 'animatetransform' || name === 'animatemotion') {
                const target = (el.getAttribute('attributeName') || '').toLowerCase();
                if (target.startsWith('on') || URL_ATTRS.has(target)) doomed.push(el);
            }
            // Editor leftovers from older versions' saves: a stale selection mark, and the
            // outline toggle's bookkeeping (plus the inline styles it left while switched on).
            if (el.classList && el.classList.contains('canvas-selected')) unmarkSelected(el);
            if (el.hasAttribute('data-_of')) {
                el.removeAttribute('data-_of');
                const st = el.style;
                if (st && st.strokeWidth === '1px' && st.fillOpacity === '0.25' && /^(#10b981|rgb\(16, ?185, ?129\))$/i.test(st.stroke)) {
                    st.removeProperty('stroke'); st.removeProperty('stroke-width'); st.removeProperty('fill-opacity');
                    if (!el.getAttribute('style')) el.removeAttribute('style');
                }
            }
        }
        doomed.forEach(el => el.remove());
        return root;
    }
    // Parse an SVG document string into a sanitised <svg> element owned by an inert
    // document, or null. Well-formed files go through the XML parser (exact, namespace-aware);
    // anything it rejects gets the lenient HTML parser, as browsers do for inline SVG.
    function parseSvgDocument(str) {
        const text = String(str || '').replace(/^\uFEFF/, '').trim();
        if (!text) return null;
        let root = null;
        try {
            const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
            const r = doc.documentElement;
            if (r && r.namespaceURI === SVGNS && r.localName === 'svg' && !doc.getElementsByTagName('parsererror').length) root = r;
        } catch (_) {}
        if (!root) {
            try {
                const doc = new DOMParser().parseFromString(text.replace(/<\?xml[\s\S]*?\?>/i, '').replace(/<!DOCTYPE[^>\[]*(\[[^\]]*\])?[^>]*>/i, ''), 'text/html');
                root = doc.querySelector('svg');
            } catch (_) {}
        }
        return root ? sanitizeSvgTree(root) : null;
    }

    // The selection mark is a class on the live element. It is editor state, not part of
    // the drawing, so it is never allowed into snapshots, saves, exports or Raw Code.
    function markSelected(el) { el.classList.add('canvas-selected'); }
    function unmarkSelected(el) {
        el.classList.remove('canvas-selected');
        if (!el.classList.length) el.removeAttribute('class');
    }
    // Run fn() with every selection mark temporarily lifted from the live SVG.
    function withoutSelectionMarks(fn) {
        const svg = getSvg();
        const marked = svg ? [...svg.getElementsByClassName('canvas-selected')] : [];
        marked.forEach(unmarkSelected);
        try { return fn(); } finally { marked.forEach(markSelected); }
    }
    // An element's markup as the user should see it (no editor state).
    function cleanOuterHTML(el) {
        if (!el.classList.contains('canvas-selected')) return el.outerHTML;
        const c = el.cloneNode(true); unmarkSelected(c); return c.outerHTML;
    }

    // =============================================================
    //  PATH PARSING / SERIALIZATION  (everything kept ABSOLUTE)
    // =============================================================
    const PARAM_COUNTS = { M:2, L:2, H:1, V:1, C:6, S:4, Q:4, T:2, A:7, Z:0 };

    // A scanner rather than a tokenising regex, because path data is not regular: the two
    // flags of an arc are single characters ("0"/"1") that need no separator, so minified
    // files write "a5 5 0 0110 0" for flags 0,1 then x=10. Numbers may also run together
    // ("1.5.5", "4-1"), carry a sign or an exponent.
    const PATH_NUMBER = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;
    function parsePath(d) {
        const src = d || '', n = src.length;
        const cmds = [];
        let i = 0, cur = null;
        const skipSeparators = () => { while (i < n) { const ch = src.charCodeAt(i); if (ch === 32 || ch === 44 || (ch >= 9 && ch <= 13)) i++; else break; } };
        const readNumber = () => {
            skipSeparators();
            PATH_NUMBER.lastIndex = i;
            const m = PATH_NUMBER.exec(src);
            if (!m) return null;
            i = PATH_NUMBER.lastIndex;
            return parseFloat(m[0]);
        };
        const readFlag = () => {
            skipSeparators();
            const ch = src[i];
            if (ch !== '0' && ch !== '1') return null;
            i++;
            return ch === '1' ? 1 : 0;
        };
        while (true) {
            skipSeparators();
            if (i >= n) break;
            const ch = src[i];
            if (PARAM_COUNTS[ch.toUpperCase()] !== undefined) { cur = ch; i++; }
            else if (cur == null || !/[\d.+-]/.test(ch)) { i++; continue; }   // stray character → skip it
            const up = cur.toUpperCase();
            const count = PARAM_COUNTS[up];
            if (count === 0) { cmds.push({ type: cur, args: [] }); cur = null; continue; }
            const args = [];
            for (let k = 0; k < count; k++) {
                const v = (up === 'A' && (k === 3 || k === 4)) ? readFlag() : readNumber();
                if (v === null) break;
                args.push(v);
            }
            if (args.length < count) break;          // truncated / malformed → keep what parsed so far
            cmds.push({ type: cur, args });
            if (up === 'M') cur = (cur === 'M') ? 'L' : 'l'; // implicit lineto after moveto
        }
        return cmds;
    }

    // Endpoint-parameterization → center-parameterization for an SVG elliptical arc.
    // Returns { cx, cy, theta1, dTheta, rx, ry, phi } or null. Used to place the radius handle.
    function arcCenterParams(x1, y1, rx, ry, angleDeg, largeArc, sweep, x2, y2) {
        rx = Math.abs(rx); ry = Math.abs(ry);
        if (!rx || !ry || (x1 === x2 && y1 === y2)) return null;
        const fa = !!largeArc, fs = !!sweep;
        const phi = angleDeg * Math.PI / 180;
        const cosPhi = Math.cos(phi), sinPhi = Math.sin(phi);
        const dx2 = (x1 - x2) / 2, dy2 = (y1 - y2) / 2;
        const x1p =  cosPhi * dx2 + sinPhi * dy2;
        const y1p = -sinPhi * dx2 + cosPhi * dy2;
        let rxs = rx*rx, rys = ry*ry;
        const x1ps = x1p*x1p, y1ps = y1p*y1p;
        const cr = x1ps/rxs + y1ps/rys;
        if (cr > 1) { const s = Math.sqrt(cr); rx *= s; ry *= s; rxs = rx*rx; rys = ry*ry; }
        const dq = rxs*y1ps + rys*x1ps;
        let q = Math.sqrt(Math.max(0, (rxs*rys - dq) / dq));
        if (fa === fs) q = -q;
        const cxp = q * rx * y1p / ry;
        const cyp = -q * ry * x1p / rx;
        const cx = cosPhi*cxp - sinPhi*cyp + (x1 + x2)/2;
        const cy = sinPhi*cxp + cosPhi*cyp + (y1 + y2)/2;
        const ang = (ux, uy, vx, vy) => {
            const d = Math.sqrt((ux*ux + uy*uy) * (vx*vx + vy*vy)) || 1;
            let a = Math.acos(Math.max(-1, Math.min(1, (ux*vx + uy*vy) / d)));
            if (ux*vy - uy*vx < 0) a = -a;
            return a;
        };
        const theta1 = ang(1, 0, (x1p - cxp)/rx, (y1p - cyp)/ry);
        let dTheta = ang((x1p - cxp)/rx, (y1p - cyp)/ry, (-x1p - cxp)/rx, (-y1p - cyp)/ry);
        if (!fs && dTheta > 0) dTheta -= 2*Math.PI;
        if (fs && dTheta < 0) dTheta += 2*Math.PI;
        return { cx, cy, theta1, dTheta, rx, ry, phi };
    }
    // Point on the arc at its angular midpoint (where the radius handle sits)
    function arcMidpoint(x1, y1, cmd) {
        const info = arcCenterParams(x1, y1, cmd.args[0], cmd.args[1], cmd.args[2], cmd.args[3], cmd.args[4], cmd.args[5], cmd.args[6]);
        if (!info) return null;
        const th = info.theta1 + info.dTheta / 2;
        const cph = Math.cos(info.phi), sph = Math.sin(info.phi);
        const ux = Math.cos(th) * info.rx, uy = Math.sin(th) * info.ry;
        return { x: info.cx + ux*cph - uy*sph, y: info.cy + ux*sph + uy*cph };
    }

    // Convert a mixed/relative command list to a clean absolute list.
    // H/V become L so every drawn node is a real (x,y) anchor. Arcs (A) stay arcs.
    function toAbsolute(cmds) {
        let x = 0, y = 0, sx = 0, sy = 0;
        const out = [];
        for (const c of cmds) {
            const isRel = c.type >= 'a' && c.type <= 'z';
            const t = c.type.toUpperCase();
            const a = c.args.slice();
            switch (t) {
                case 'M':
                    if (isRel) { a[0]+=x; a[1]+=y; } x=a[0]; y=a[1]; sx=x; sy=y;
                    out.push({ type:'M', args:[x,y] }); break;
                case 'L':
                    if (isRel) { a[0]+=x; a[1]+=y; } x=a[0]; y=a[1];
                    out.push({ type:'L', args:[x,y] }); break;
                case 'H':
                    x = isRel ? x + a[0] : a[0]; out.push({ type:'L', args:[x,y] }); break;
                case 'V':
                    y = isRel ? y + a[0] : a[0]; out.push({ type:'L', args:[x,y] }); break;
                case 'C':
                    if (isRel) { a[0]+=x;a[1]+=y;a[2]+=x;a[3]+=y;a[4]+=x;a[5]+=y; }
                    out.push({ type:'C', args:a.slice(0,6) }); x=a[4]; y=a[5]; break;
                case 'S':
                    if (isRel) { a[0]+=x;a[1]+=y;a[2]+=x;a[3]+=y; }
                    out.push({ type:'S', args:a.slice(0,4) }); x=a[2]; y=a[3]; break;
                case 'Q':
                    if (isRel) { a[0]+=x;a[1]+=y;a[2]+=x;a[3]+=y; }
                    out.push({ type:'Q', args:a.slice(0,4) }); x=a[2]; y=a[3]; break;
                case 'T':
                    if (isRel) { a[0]+=x;a[1]+=y; }
                    out.push({ type:'T', args:[a[0],a[1]] }); x=a[0]; y=a[1]; break;
                case 'A':
                    if (isRel) { a[5]+=x; a[6]+=y; }
                    out.push({ type:'A', args:a.slice(0,7) }); x=a[5]; y=a[6]; break;
                case 'Z':
                    out.push({ type:'Z', args:[] }); x=sx; y=sy; break;
            }
        }
        return out;
    }

    // Path data is written with a precision that fits the DRAWING, not a fixed two decimals:
    // about 1/10,000 of the artboard's larger side, measured in the path's own units. On a
    // 500-unit canvas that is 2 decimals (as before); on a 24-unit icon 3; on a 1-unit drawing 4.
    // A path inside a scaled group is measured through that scale, so its numbers are neither
    // starved nor padded. Never fewer than 2 decimals.
    let coordDecimalsByEl = new WeakMap();         // element → decimals
    let coordDecimalsFor = '';                     // the artboard size the cache was built for
    function coordDecimalsCacheReset() { coordDecimalsByEl = new WeakMap(); }
    function coordDecimals(el) {
        const vb = getCanvasVB();
        const size = vb ? Math.max(vb.w, vb.h) : 500;
        const forSpan = (span) => Math.min(12, Math.max(2, Math.ceil(4 - Math.log10(span > 0 && isFinite(span) ? span : 500))));
        if (!el || !el.isConnected) return forSpan(size);
        if (coordDecimalsFor !== String(size)) { coordDecimalsFor = String(size); coordDecimalsCacheReset(); }
        let dec = coordDecimalsByEl.get(el);
        if (dec === undefined) {
            // How many artboard units one of the element's own units covers (its CTM's scale).
            let scale = 1;
            const svg = getSvg(), m = el.getScreenCTM && el.getScreenCTM(), sm = svg && svg.getScreenCTM();
            if (m && sm) { const M = sm.inverse().multiply(m); scale = Math.sqrt(Math.abs(M.a * M.d - M.b * M.c)) || 1; }
            dec = forSpan(size / scale);
            coordDecimalsByEl.set(el, dec);
        }
        return dec;
    }
    function roundTo(n, decimals) { const f = Math.pow(10, decimals); return Math.round((+n + Number.EPSILON) * f) / f; }
    // Round a coordinate for `el` (or for the artboard itself when no element is given).
    function roundCoord(n, el) { return roundTo(n, coordDecimals(el)); }

    // `el` is the path the data is for; it sets the precision (see coordDecimals).
    function serializePath(cmds, el) {
        const f = Math.pow(10, coordDecimals(el));
        const r = (n) => Math.round((+n + Number.EPSILON) * f) / f;
        return cmds.map(c => c.type === 'Z' ? 'Z'
            : c.type + ' ' + c.args.map(r).join(' ')).join(' ');
    }

    // Anchor + control slot maps for a single (absolute) command
    function anchorSlot(c) {
        switch (c.type) {
            case 'C': return [4,5];
            case 'S': case 'Q': return [2,3];
            case 'A': return [5,6];
            default:  return [0,1];   // M, L, T
        }
    }
    function anchorOf(c) { const s = anchorSlot(c); return { x:c.args[s[0]], y:c.args[s[1]] }; }
    // control that terminates AT this command's anchor (incoming tangent)
    function incomingControlSlot(c) {
        if (c.type === 'C') return [2,3];
        if (c.type === 'S') return [0,1];
        if (c.type === 'Q') return [0,1];
        return null;
    }
    // cp1 that leaves the PREVIOUS anchor (outgoing tangent)
    function outgoingControlSlot(c) {
        if (c.type === 'C') return [0,1];
        return null;
    }
    function controlSlots(c) {
        if (c.type === 'C') return [[0,1],[2,3]];
        if (c.type === 'S') return [[0,1]];
        if (c.type === 'Q') return [[0,1]];
        return [];
    }

    // =============================================================
    //  TRANSFORM STATE
    // =============================================================
    // What the editor does to a shape is a move, a rotation and a uniform scale about a pivot.
    // It keeps them at the FRONT of the transform attribute, in a fixed form:
    //
    //     translate(tx ty)  translate(px py) rotate(deg) scale(sc) translate(-px -py)  <base>
    //
    // Whatever else the attribute holds is the shape's own transform as its file wrote it
    // (matrix(), skewX(), a non-uniform scale, several steps...). That is the `base`: it is
    // never interpreted, only carried along behind the editor's part, so moving or rotating
    // such a shape composes with what was there instead of replacing it.
    //
    // The attribute itself is the only state: it is parsed on every read, so Raw Code edits,
    // undo and files written by older versions (same form, no base) need no special care.
    // The pivot is part of that state. It moves to the shape's current centre only when the
    // rotation or scale is CHANGED, and then the move is corrected so nothing jumps on screen.
    function readTransformFn(str) {
        const m = /^[\s,]*([a-zA-Z]+)\s*\(([^)]*)\)/.exec(str);
        if (!m) return null;
        const args = m[2].trim().split(/[\s,]+/).filter(Boolean).map(Number);
        if (!args.length || args.some(n => !isFinite(n))) return null;
        return { name: m[1], args, rest: str.slice(m[0].length) };
    }
    // "translate(px py) [rotate(deg)] [scale(sc)] translate(-px -py)" (or the equivalent
    // rotate(deg px py)) at the start of `str`, or null.
    function readPivotGroup(str) {
        const f = readTransformFn(str);
        if (!f) return null;
        if (f.name === 'rotate' && f.args.length === 3 && f.args[0]) return { deg: f.args[0], sc: 1, px: f.args[1], py: f.args[2], rest: f.rest };
        if (f.name !== 'translate' || f.args.length > 2) return null;
        const px = f.args[0], py = f.args[1] || 0;
        let g = readTransformFn(f.rest), deg = 0, sc = 1;
        if (g && g.name === 'rotate' && g.args.length === 1) { deg = g.args[0]; g = readTransformFn(g.rest); }
        if (g && g.name === 'scale' && (g.args.length === 1 || (g.args.length === 2 && g.args[0] === g.args[1]))) { sc = g.args[0]; g = readTransformFn(g.rest); }
        if (!g || g.name !== 'translate' || g.args.length > 2 || (!deg && sc === 1)) return null;
        const back = (a, b) => Math.abs(a + b) <= 1e-6 * Math.max(1, Math.abs(a));
        if (!back(px, g.args[0]) || !back(py, g.args[1] || 0)) return null;
        return { deg, sc, px, py, rest: g.rest };
    }
    function parseTransform(str) {
        const st = { tx: 0, ty: 0, deg: 0, sc: 1, px: 0, py: 0, base: '' };
        let rest = str || '';
        let g = readPivotGroup(rest);
        if (!g) {
            const f = readTransformFn(rest);
            if (f && f.name === 'translate' && f.args.length <= 2) { st.tx = f.args[0]; st.ty = f.args[1] || 0; rest = f.rest; g = readPivotGroup(rest); }
        }
        if (g) { st.deg = g.deg; st.sc = g.sc; st.px = g.px; st.py = g.py; rest = g.rest; }
        st.base = rest.replace(/^[\s,]+/, '').trim();
        return st;
    }
    // A base transform as a matrix (null for none, or for one the browser cannot read).
    const baseMatrixCache = new Map();
    function baseMatrix(base) {
        if (!base) return null;
        let m = baseMatrixCache.get(base);
        if (m === undefined) {
            const probe = createNS('g');
            probe.setAttribute('transform', base);
            const list = probe.transform.baseVal;
            m = list.numberOfItems ? list.consolidate().matrix : null;
            if (baseMatrixCache.size > 500) baseMatrixCache.clear();
            baseMatrixCache.set(base, m);
        }
        return m;
    }
    // The Rotate slider shows how far the shape is turned as drawn: the editor's own rotation
    // plus whatever turn the shape came with in its base transform (the direction its x axis
    // points; 0 for a base that only moves, scales or skews along x).
    function baseAngle(base) {
        const B = baseMatrix(base);
        if (!B) return 0;
        const a = roundTo(Math.atan2(B.b, B.a) * 180 / Math.PI, 2);
        return ((a % 360) + 360) % 360;
    }
    // The slider moves in whole degrees, so the base's turn is counted to the nearest degree:
    // the value a shape first shows is then exactly the state it came in (editor rotation 0),
    // and stepping away and back returns to it. (Counting 22.5° exactly would leave no slider
    // position for "as imported".) The label can be up to half a degree off the true angle.
    function shownBaseAngle(base) { return Math.round(baseAngle(base)) % 360; }
    function shownRotation(st) {
        const b = shownBaseAngle(st.base);
        return b ? (((st.deg + b) % 360) + 360) % 360 : st.deg;
    }
    // The editor rotation that makes the shape show `shown` degrees on the slider.
    function rotationFromShown(shown, base) {
        const deg = shown - shownBaseAngle(base);
        return deg < 0 ? deg + 360 : deg;
    }
    function getTransformState(el) {
        const st = parseTransform(el.getAttribute('transform'));
        // A transform the browser rejects is ignored as a whole when drawing: read it as none.
        if (st.base && !baseMatrix(st.base)) return { tx: 0, ty: 0, deg: 0, sc: 1, px: 0, py: 0, base: '' };
        return st;
    }
    // Translate and pivot are written in the space of the shape's parent, with the precision
    // that fits it (2 decimals on an ordinary canvas, as always).
    function transformDecimals(el) {
        const p = el.parentNode;
        return coordDecimals(p && p.nodeType === 1 && p.isConnected && typeof p.getScreenCTM === 'function' ? p : null);
    }
    function writeTransformState(el, st) {
        const dec = transformDecimals(el), r = (n) => roundTo(n, dec);
        const spun = st.deg || st.sc !== 1;
        const parts = [];
        // The move comes first whenever anything follows it, so it reads back unambiguously.
        if (st.tx || st.ty || spun) parts.push(`translate(${r(st.tx)} ${r(st.ty)})`);
        if (spun) {
            parts.push(`translate(${r(st.px)} ${r(st.py)})`);
            if (st.deg)      parts.push(`rotate(${roundTo(st.deg, 2)})`);
            if (st.sc !== 1) parts.push(`scale(${roundTo(st.sc, 4)})`);
            parts.push(`translate(${r(-st.px)} ${r(-st.py)})`);
        }
        if (st.base) parts.push(st.base);
        if (parts.length) el.setAttribute('transform', parts.join(' '));
        else el.removeAttribute('transform');
    }
    // Where a rotation/scale of `el` should turn: the centre of the shape as it is drawn
    // before the editor's own part applies (its local box centre, seen through its base).
    function shapePivot(el, base) {
        let bb;
        try { bb = el.getBBox(); } catch (_) { return { x: 0, y: 0 }; }   // local, pre-transform
        const B = baseMatrix(base);
        const c = B ? applyMatrix(B, bb.x + bb.width/2, bb.y + bb.height/2) : { x: bb.x + bb.width/2, y: bb.y + bb.height/2 };
        const dec = transformDecimals(el);
        return { x: roundTo(c.x, dec), y: roundTo(c.y, dec) };
    }
    // Change some of tx / ty / deg / sc; everything not given (and the base) is kept.
    function setTransformState(el, st) {
        const cur = getTransformState(el);
        const next = Object.assign({}, cur);
        for (const k of ['tx', 'ty', 'deg', 'sc']) if (st[k] != null) next[k] = st[k];
        const spun = next.deg || next.sc !== 1, wasSpun = cur.deg || cur.sc !== 1;
        if (spun && (!wasSpun || next.deg !== cur.deg || next.sc !== cur.sc)) {
            // The rotation or scale is changing: turn about the shape's centre as it is NOW
            // (its nodes may have been edited since the pivot was set). Re-centring the pivot
            // of an already rotated shape shifts it, so the move takes that shift back:
            //     T(t)·K(P) = T(t')·K(P')   ⇒   t' = t + (I − RS)(P − P')
            const c = shapePivot(el, cur.base);
            if (wasSpun) {
                const rad = cur.deg * Math.PI / 180, a = cur.sc * Math.cos(rad), b = cur.sc * Math.sin(rad);
                const dx = cur.px - c.x, dy = cur.py - c.y;
                next.tx += dx - (a * dx - b * dy);
                next.ty += dy - (b * dx + a * dy);
            }
            next.px = c.x; next.py = c.y;
        }
        writeTransformState(el, next);
    }
    // The space a shape's transform is written in (its parent's) against the artboard's.
    // null when they are the same, which is the usual case of a shape directly on the artboard.
    // Inside a transformed <g> they differ, and a distance measured on the artboard has to be
    // converted before it is added to the shape's translate.
    function parentSpace(el) {
        const p = el.parentNode, svg = getSvg();
        if (!p || p === svg || typeof p.getScreenCTM !== 'function') return null;
        const S = svgMatrices(), pm = p.getScreenCTM();
        if (!S || !pm) return null;
        const toUser = S.inv.multiply(pm);
        const near = (v, w) => Math.abs(v - w) < 1e-9;
        if (near(toUser.a, 1) && near(toUser.b, 0) && near(toUser.c, 0) && near(toUser.d, 1) && near(toUser.e, 0) && near(toUser.f, 0)) return null;
        const det = toUser.a * toUser.d - toUser.b * toUser.c;
        if (!det || !isFinite(det)) return null;
        return { toUser, fromUser: toUser.inverse() };
    }
    // A displacement (not a point) through a matrix; null matrix = unchanged.
    const applyDelta = (M, dx, dy) => M ? { x: M.a*dx + M.c*dy, y: M.b*dx + M.d*dy } : { x: dx, y: dy };
    // Move a shape by a distance measured on the artboard.
    function moveByUser(el, dux, duy) {
        const ps = parentSpace(el), d = applyDelta(ps && ps.fromUser, dux, duy);
        const st = getTransformState(el);
        st.tx += d.x; st.ty += d.y;
        writeTransformState(el, st);
    }
    // How the overlay must place a copy of `el`'s geometry so it lands on the shape: the
    // parent's matrix (as a transform prefix; the shape's own transform follows it), and the
    // factor that undoes the shape's total scale so handles and outlines keep their size.
    function overlayPlacement(el, S) {
        S = S || svgMatrices();
        const p = el.parentNode, svg = getSvg();
        let parentTf = '';
        if (S && p && p !== svg && typeof p.getScreenCTM === 'function') {
            const pm = p.getScreenCTM();
            if (pm) {
                const m = S.inv.multiply(pm), near = (v, w) => Math.abs(v - w) < 1e-9;
                if (!(near(m.a, 1) && near(m.b, 0) && near(m.c, 0) && near(m.d, 1) && near(m.e, 0) && near(m.f, 0))) parentTf = `matrix(${m.a} ${m.b} ${m.c} ${m.d} ${m.e} ${m.f})`;
            }
        }
        const em = S && el.getScreenCTM();
        const M = em ? S.inv.multiply(em) : null;
        const scale = M ? Math.sqrt(Math.abs(M.a * M.d - M.b * M.c)) : 1;
        return { parentTf, vs: (scale > 1e-9 && isFinite(scale) && Math.abs(scale - 1) > 1e-6) ? 1 / scale : 1 };
    }
    const overlayTransform = (parentTf, el) => ((parentTf ? parentTf + ' ' : '') + (el.getAttribute('transform') || ''));

    // =============================================================
    //  COORDINATE CONVERSION
    // =============================================================
    function snapMaybe(x, y) {
        if (document.getElementById('snap-toggle').checked) {
            return { x: Math.round(x/10)*10, y: Math.round(y/10)*10 };
        }
        // Snap off: round to a step that stays roughly one screen pixel, so nodes move smoothly
        // when zoomed far in instead of jumping across whole units (which looked like grid-snap
        // at ~10000% zoom). At normal zoom the step is 1 → clean integer coords as before; zoomed
        // in it drops toward the precision serializePath keeps, so every pixel is reachable.
        const step = Math.min(1, Math.max(Math.pow(10, -coordDecimals()), 1 / zoomLevel));
        return { x: Math.round(x/step)*step, y: Math.round(y/step)*step };
    }
    // Screen matrices, read through a small cache while a drag is running. Reading a CTM
    // straight after a DOM write forces a style + layout pass, and one mousemove used to do
    // that three to five times. During a drag the artboard's matrix cannot change without
    // going through updateViewportScale (which drops the cache), and a node drag never
    // touches the dragged shape's own transform, so each is read once per drag.
    let ctmHold = null;                     // { svg:{m,inv}, el, elM:{m,inv} } while a drag is armed
    function holdCTMs() { ctmHold = {}; }
    function releaseCTMs() { ctmHold = null; }
    function svgMatrices() {
        if (ctmHold && ctmHold.svg) return ctmHold.svg;
        const svg = getSvg(); const m = svg && svg.getScreenCTM();
        if (!m) return null;
        const r = { m, inv: m.inverse() };
        if (ctmHold) ctmHold.svg = r;
        return r;
    }
    function elMatrices(el) {
        const steady = ctmHold && (dragMode === 'anchor' || dragMode === 'control' || dragMode === 'arc-radius');
        if (steady && ctmHold.el === el) return ctmHold.elM;
        const m = el.getScreenCTM();
        if (!m) return null;
        const r = { m, inv: m.inverse() };
        if (steady) { ctmHold.el = el; ctmHold.elM = r; }
        return r;
    }
    const applyMatrix = (M, x, y) => ({ x: M.a*x + M.c*y + M.e, y: M.b*x + M.d*y + M.f });

    // Screen → the element's own local space (accounts for its transform)
    function clientToLocal(el, clientX, clientY) {
        const M = elMatrices(el);
        if (!M) return { x:0, y:0 };
        const p = applyMatrix(M.inv, clientX, clientY);
        return snapMaybe(p.x, p.y);
    }
    // Screen → svg user space (viewBox space, no snapping)
    function clientToSvgUser(clientX, clientY) {
        const S = svgMatrices();
        if (!S) return { x:0, y:0 };
        return applyMatrix(S.inv, clientX, clientY);
    }
    // svg user space → an element's local space (inverse of its transform)
    function svgUserToLocal(el, ux, uy) {
        const S = svgMatrices(), M = elMatrices(el);
        if (!S || !M) return { x: ux, y: uy };
        const scr = applyMatrix(S.m, ux, uy);
        return applyMatrix(M.inv, scr.x, scr.y);
    }
    // an element's local → svg-user matrix (applies its transform), or null
    function localToUserMatrix(el) {
        const S = svgMatrices(), M = elMatrices(el);
        return (S && M) ? S.inv.multiply(M.m) : null;
    }
    // an element's local space → svg user space (applies its transform)
    function localToSvgUser(el, x, y) {
        const M = localToUserMatrix(el);
        return M ? applyMatrix(M, x, y) : { x, y };
    }

    // =============================================================
    //  SNAP TARGETS  (existing nodes that drawing and dragging can attach to)
    // =============================================================
    // Every path anchor + rect corner + circle/ellipse cardinal point + line end.
    // Open-path endpoints carry openEnd:'start'|'end' so the pen can merge & close a path.
    // One shape's snap points in its OWN local coordinates.
    function shapeSnapPoints(el) {
        const out = [];
        const num = (a) => +el.getAttribute(a) || 0;
        switch (el.tagName) {
            case 'path': {
                const cmds = toAbsolute(parsePath(el.getAttribute('d') || ''));
                let hasZ = false, lastDrawable = -1;
                for (let i = 0; i < cmds.length; i++) { if (cmds[i].type === 'Z') hasZ = true; else lastDrawable = i; }
                for (let i = 0; i < cmds.length; i++) {
                    const c = cmds[i];
                    if (c.type === 'Z') continue;
                    const s = anchorSlot(c);
                    let openEnd = null;
                    if (!hasZ) { if (i === 0) openEnd = 'start'; else if (i === lastDrawable) openEnd = 'end'; }
                    out.push({ x: c.args[s[0]], y: c.args[s[1]], openEnd, cmdIdx: i });
                }
                break;
            }
            case 'rect': {
                const x = num('x'), y = num('y'), w = num('width'), h = num('height');
                out.push({ x, y, openEnd: null }, { x: x+w, y, openEnd: null }, { x, y: y+h, openEnd: null }, { x: x+w, y: y+h, openEnd: null });
                break;
            }
            case 'circle': case 'ellipse': {
                const cx = num('cx'), cy = num('cy');
                const rx = el.tagName === 'circle' ? num('r') : num('rx'), ry = el.tagName === 'circle' ? rx : num('ry');
                out.push({ x: cx+rx, y: cy, openEnd: null }, { x: cx-rx, y: cy, openEnd: null }, { x: cx, y: cy+ry, openEnd: null }, { x: cx, y: cy-ry, openEnd: null });
                break;
            }
            case 'line':    // both endpoints are open ends (used for line→path merging)
                out.push({ x: num('x1'), y: num('y1'), openEnd: 'start' }, { x: num('x2'), y: num('y2'), openEnd: 'end' });
                break;
        }
        return out;
    }
    // Current snap nodes of a SINGLE element in svg-user coords, using its live transform.
    function elementSnapNodes(el) {
        const M = el && localToUserMatrix(el);
        if (!M) return [];
        return shapeSnapPoints(el).map(p => ({ ux: M.a*p.x + M.c*p.y + M.e, uy: M.b*p.x + M.d*p.y + M.f, el, openEnd: p.openEnd, cmdIdx: p.cmdIdx }));
    }

    // The index of every snap target in the drawing: a uniform grid in svg-user space. It is
    // kept between gestures. Re-reading all the geometry of a large drawing took a quarter of
    // a second on every mouse press, so a MutationObserver notes which shapes changed and
    // refreshSnapTargets() re-reads just those.
    const SNAP_GEOMETRY_ATTRS = ['d', 'transform', 'style', 'x', 'y', 'width', 'height', 'cx', 'cy', 'r', 'rx', 'ry', 'x1', 'y1', 'x2', 'y2'];
    const snapIndex = { byEl: new Map(), count: 0, svg: null, stale: true, touched: new Set(), observer: null };
    const snapKey = (ux, uy) => Math.floor(ux / penSnapCell) * 4194304 + Math.floor(uy / penSnapCell);
    function noteSnapMutations(records) {
        const ix = snapIndex;
        const touch = (n) => {
            if (n.nodeType !== 1) return;
            if (SHAPE_TAG_SET.has(n.tagName)) ix.touched.add(n);
            else ix.stale = true;             // a group or the root changed: everything under it may have moved
        };
        for (const r of records) {
            if (ix.stale) return;
            if (r.type === 'attributes') touch(r.target);
            else { r.addedNodes.forEach(touch); r.removedNodes.forEach(touch); }
            if (ix.touched.size > 2000) ix.stale = true;   // cheaper to start over
        }
    }
    function snapIndexDrop(el) {
        const old = snapIndex.byEl.get(el);
        if (!old) return;
        for (const n of old) {
            const bucket = penSnapGrid.get(n.k);
            const i = bucket ? bucket.indexOf(n) : -1;
            if (i >= 0) { if (bucket.length === 1) penSnapGrid.delete(n.k); else bucket.splice(i, 1); }
        }
        snapIndex.count -= old.length;
        snapIndex.byEl.delete(el);
    }
    function snapIndexAdd(el, svgInv) {
        if (!el.isConnected || el.style.display === 'none' || !isLayerShape(el)) return;
        const m = el.getScreenCTM(); if (!m) return;
        const M = svgInv.multiply(m);       // local → svg-user: plain affine arithmetic per node
        const pts = shapeSnapPoints(el);
        if (!pts.length) return;
        const nodes = new Array(pts.length);
        for (let i = 0; i < pts.length; i++) {
            const p = pts[i];
            const ux = M.a*p.x + M.c*p.y + M.e, uy = M.b*p.x + M.d*p.y + M.f;
            const n = nodes[i] = { ux, uy, el, openEnd: p.openEnd, k: 0 };
            if (penSnapGrid) snapIndexPlace(n);
        }
        snapIndex.byEl.set(el, nodes);
        snapIndex.count += nodes.length;
    }
    function snapIndexPlace(n) {
        n.k = snapKey(n.ux, n.uy);
        const bucket = penSnapGrid.get(n.k);
        if (bucket) bucket.push(n); else penSnapGrid.set(n.k, [n]);
    }
    function rebuildSnapIndex(svg, svgInv) {
        const ix = snapIndex;
        ix.byEl = new Map(); ix.count = 0; ix.svg = svg;
        penSnapGrid = null;                 // nodes are gathered first: the cell size depends on them
        svg.querySelectorAll('path, rect, circle, ellipse, line').forEach(el => snapIndexAdd(el, svgInv));
        // Cell size follows the drawing's node density (about 8 nodes a cell). A fixed 32-unit
        // cell held ~600 nodes in a dense drawing, and every lookup walked nine of them.
        let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity;
        for (const nodes of ix.byEl.values()) for (const n of nodes) {
            if (n.ux < l) l = n.ux; if (n.ux > r) r = n.ux; if (n.uy < t) t = n.uy; if (n.uy > b) b = n.uy;
        }
        const area = ix.count ? (r - l) * (b - t) : 0;
        penSnapCell = (area > 0 && isFinite(area)) ? Math.min(32, Math.sqrt(8 * area / ix.count)) : 32;
        penSnapGrid = new Map();
        for (const nodes of ix.byEl.values()) for (const n of nodes) snapIndexPlace(n);
    }
    // Bring the shared snap-target index up to date with the drawing. Used by BOTH the draw
    // tools and the select/node drag weld system; cheap when nothing changed.
    function refreshSnapTargets() {
        const ix = snapIndex;
        if (!ix.observer) {
            ix.observer = new MutationObserver(noteSnapMutations);
            ix.observer.observe(svgSandbox, { subtree: true, childList: true, attributes: true, attributeFilter: SNAP_GEOMETRY_ATTRS });
        } else {
            noteSnapMutations(ix.observer.takeRecords());   // changes made earlier in this same task
        }
        const svg = getSvg(); const m = svg && svg.getScreenCTM();
        if (!m) { penSnapGrid = null; ix.byEl = new Map(); ix.count = 0; ix.svg = null; ix.stale = true; ix.touched.clear(); return; }
        const svgInv = m.inverse();
        if (ix.stale || ix.svg !== svg || !penSnapGrid) rebuildSnapIndex(svg, svgInv);
        else ix.touched.forEach(el => { snapIndexDrop(el); snapIndexAdd(el, svgInv); });
        ix.stale = false; ix.touched.clear();
    }

    // Is `el` excluded from snapping? `excludeEl` may be a single element or a Set.
    function isSnapExcluded(excludeEl, el) {
        if (!excludeEl) return false;
        if (excludeEl === el) return true;
        return (excludeEl instanceof Set) && excludeEl.has(el);
    }

    // Nearest snap node to a USER-space point, within ~10px (svg-user), or null.
    // `excludeEl` (element or Set) is never returned — never snap to the dragged geometry.
    function findSnapNodeUser(ux, uy, excludeEl, maxD) {
        if (!penSnapGrid || !snapIndex.count) return null;
        const tol = 10 / zoomLevel;
        let best = null, bestD = maxD != null ? Math.min(maxD, tol) : tol;
        const consider = (bucket) => {
            for (const n of bucket) {
                const d = Math.hypot(n.ux - ux, n.uy - uy);
                if (d <= bestD && !isSnapExcluded(excludeEl, n.el)) { bestD = d; best = n; }
            }
        };
        // Only inspect the grid cells that can hold a node within reach.
        const cell = penSnapCell, reach = bestD;
        const x0 = Math.floor((ux - reach) / cell), x1 = Math.floor((ux + reach) / cell);
        const y0 = Math.floor((uy - reach) / cell), y1 = Math.floor((uy + reach) / cell);
        if ((x1 - x0 + 1) * (y1 - y0 + 1) >= penSnapGrid.size) {   // zoomed far out: fewer cells than slots to probe
            for (const bucket of penSnapGrid.values()) consider(bucket);
            return best;
        }
        for (let gx = x0; gx <= x1; gx++) {
            for (let gy = y0; gy <= y1; gy++) {
                const bucket = penSnapGrid.get(gx * 4194304 + gy);
                if (bucket) consider(bucket);
            }
        }
        return best;
    }
    // Nearest snap node to a SCREEN point, within ~10px, or null. `excludeEl` optional
    // (draw-tool callers pass nothing → unchanged behaviour).
    function findSnapNode(clientX, clientY, excludeEl) {
        const u = clientToSvgUser(clientX, clientY);
        return findSnapNodeUser(u.x, u.y, excludeEl);
    }

    // Closest (member node, target node) pair within tolerance between the shapes being
    // dragged and everything else. `members` are the dragged shapes' snap nodes as they were
    // when the drag started (see dragSnapMembers); (dx,dy) is how far they have moved since.
    function findDragSnapPair(members, dx, dy, exclude) {
        let best = null, bestD = 10 / zoomLevel;
        for (const mn of members) {
            const ux = mn.ux + dx, uy = mn.uy + dy;
            const t = findSnapNodeUser(ux, uy, exclude, bestD);
            if (!t) continue;
            bestD = Math.hypot(t.ux - ux, t.uy - uy);
            best = { el: { ux, uy, el: mn.el, openEnd: mn.openEnd, cmdIdx: mn.cmdIdx }, target: t };
            if (bestD === 0) break;          // cannot do better than exactly on a node
        }
        return best;
    }

    // Classify the dragged anchor's role in a single open subpath (null if closed/interior).
    function anchorOpenEnd(cmds, cmdIdx) {
        if (cmds.some(c => c.type === 'Z')) return null;
        let lastDrawable = -1; cmds.forEach((c, i) => { if (c.type !== 'Z') lastDrawable = i; });
        if (cmdIdx === 0) return 'start';
        if (cmdIdx === lastDrawable) return 'end';
        return null;
    }

    // Snap candidate for a dragged anchor: other elements' nodes (dragged path excluded),
    // PLUS this path's OTHER open endpoint (so an open end can be dropped onto the same
    // path's other end to self-close). Returns a node {ux,uy,el,openEnd} or null.
    function anchorSnapCandidate(clientX, clientY, path, draggedCmdIdx) {
        let cand = findSnapNode(clientX, clientY, path);
        const u = clientToSvgUser(clientX, clientY);
        const tol = 10 / zoomLevel;
        let candD = cand ? Math.hypot(cand.ux - u.x, cand.uy - u.y) : Infinity;
        if (anchorOpenEnd(activeCommands, draggedCmdIdx)) {
            for (const en of elementSnapNodes(path)) {
                if (en.cmdIdx === draggedCmdIdx || !en.openEnd) continue;   // not itself, only other open end
                const d = Math.hypot(en.ux - u.x, en.uy - u.y);
                if (d <= tol && d < candD) { candD = d; cand = { ux: en.ux, uy: en.uy, el: path, openEnd: en.openEnd }; }
            }
        }
        return cand;
    }

    // ---------- live snap highlight (green square over the target during a drag) ----------
    let snapHighlightEl = null;
    function showSnapHighlight(node) {
        clearSnapHighlight();
        if (!node) return;
        const sz = 12 / zoomLevel;
        const sq = createNS('rect');
        sq.setAttribute('x', node.ux - sz/2); sq.setAttribute('y', node.uy - sz/2);
        sq.setAttribute('width', sz); sq.setAttribute('height', sz);
        sq.setAttribute('class', 'snap-indicator');
        handlesOverlay.appendChild(sq);   // svg-user space, same as the draw preview
        snapHighlightEl = sq;
    }
    function clearSnapHighlight() {
        if (snapHighlightEl && snapHighlightEl.parentNode) snapHighlightEl.parentNode.removeChild(snapHighlightEl);
        snapHighlightEl = null;
    }

    // =============================================================
    //  WELD / MERGE  (open-path endpoints joined on drag release)
    // =============================================================
    // Reverse an ABSOLUTE command list for a single open subpath (starts with M, no Z).
    // Returns reversed cmds tracing the same geometry backward, or null if unsupported.
    function reversePathCommands(cmds) {
        if (!cmds.length || cmds[0].type !== 'M') return null;
        if (cmds.some((c, i) => c.type === 'Z' || (i > 0 && c.type === 'M') || c.type === 'S' || c.type === 'T')) return null;
        const pts = cmds.map(anchorOf);              // pts[i] = anchor of cmds[i]; pts[0] is the M
        const n = cmds.length;
        const out = [{ type:'M', args:[pts[n-1].x, pts[n-1].y] }];
        for (let k = n-1; k >= 1; k--) {
            const c = cmds[k], to = pts[k-1];         // reversed segment goes P_k -> P_{k-1}
            if (c.type === 'L') out.push({ type:'L', args:[to.x, to.y] });
            else if (c.type === 'C') out.push({ type:'C', args:[c.args[2],c.args[3], c.args[0],c.args[1], to.x,to.y] });
            else if (c.type === 'Q') out.push({ type:'Q', args:[c.args[0],c.args[1], to.x,to.y] });
            else if (c.type === 'A') out.push({ type:'A', args:[c.args[0],c.args[1],c.args[2],c.args[3], c.args[4]?0:1, to.x,to.y] });
            else return null;
        }
        return out;
    }

    // A path's absolute commands mapped into svg-user coords (every point pair transformed;
    // arc rx/ry/rotation kept as-is — exact under translation, which is all drawn paths carry).
    function pathCommandsInUserSpace(el) {
        const cmds = toAbsolute(parsePath(el.getAttribute('d') || ''));
        return cmds.map(c => {
            if (c.type === 'Z') return { type:'Z', args:[] };
            const a = c.args.slice();
            const pairs = c.type === 'C' ? [[0,1],[2,3],[4,5]]
                        : c.type === 'S' || c.type === 'Q' ? [[0,1],[2,3]]
                        : c.type === 'A' ? [[5,6]] : [[0,1]];
            for (const [xi, yi] of pairs) { const u = localToSvgUser(el, a[xi], a[yi]); a[xi] = u.x; a[yi] = u.y; }
            return { type: c.type, args: a };
        });
    }

    // The dragged open end met the SAME path's other open end → append Z and fill it.
    function closePathIntoShape(path) {
        const cmds = toAbsolute(parsePath(path.getAttribute('d') || ''));
        if (cmds.some(c => c.type === 'Z')) return;
        let lastDrawable = -1; cmds.forEach((c, i) => { if (c.type !== 'Z') lastDrawable = i; });
        if (lastDrawable <= 0) return;
        const m = anchorOf(cmds[0]);
        const s = anchorSlot(cmds[lastDrawable]);
        cmds[lastDrawable].args[s[0]] = m.x; cmds[lastDrawable].args[s[1]] = m.y;   // snap end exactly onto M
        cmds.push({ type:'Z', args:[] });
        const fill = path.getAttribute('fill');
        if (!fill || fill === 'none') path.setAttribute('fill', '#10b981');
        path.setAttribute('d', serializePath(cmds, path));
        syncCanvasDataUI(); refreshSnapTargets();
        buildHandles(path); drawHandles();
        showToast('Shape closed');
    }

    // Merge two open paths that meet at (endA of pathA) == (endB of pathB) into ONE path
    // baked in svg-user space. Returns true on success, false (align-only fallback) if a
    // command type can't be reversed. Encloses+fills if the merged ends coincide.
    function mergeOpenPaths(pathA, endA, pathB, endB) {
        let aU = pathCommandsInUserSpace(pathA);
        let bU = pathCommandsInUserSpace(pathB);
        if (endA === 'start') aU = reversePathCommands(aU);   // orient A to END at the join
        if (endB === 'end')   bU = reversePathCommands(bU);   // orient B to START at the join
        if (!aU || !bU) return false;
        if (aU.some(c => c.type === 'S' || c.type === 'T') || bU.some(c => c.type === 'S' || c.type === 'T')) return false;
        const aLast = anchorOf(aU[aU.length - 1]);
        bU[0].args[0] = aLast.x; bU[0].args[1] = aLast.y;      // force exact coincidence
        const merged = aU.concat(bU.slice(1));                // drop B's M
        // Bake into pathA and drop its transform, remove pathB. Without its own transform
        // pathA lives in its PARENT's space, which is the artboard's unless it sits in a
        // transformed group: then the user-space geometry is taken into that group's space.
        const ps = parentSpace(pathA);
        if (ps) merged.forEach(c => {
            const pairs = c.type === 'C' ? [[0,1],[2,3],[4,5]] : c.type === 'Q' ? [[0,1],[2,3]] : c.type === 'A' ? [[5,6]] : c.type === 'Z' ? [] : [[0,1]];
            for (const [xi, yi] of pairs) { const q = applyMatrix(ps.fromUser, c.args[xi], c.args[yi]); c.args[xi] = q.x; c.args[yi] = q.y; }
        });
        pathA.removeAttribute('transform');
        coordDecimalsCacheReset();                             // pathA's scale just changed
        pathA.setAttribute('d', serializePath(merged, pathA));
        pathB.remove();
        // Enclose check: do the two remaining ends coincide?
        const mFirst = anchorOf(merged[0]);
        const last = merged[merged.length - 1];
        const ls = anchorSlot(last);
        const enclosed = Math.hypot(last.args[ls[0]] - mFirst.x, last.args[ls[1]] - mFirst.y) < 0.5;
        if (enclosed) {
            last.args[ls[0]] = mFirst.x; last.args[ls[1]] = mFirst.y;
            merged.push({ type:'Z', args:[] });
            const fill = pathA.getAttribute('fill');
            if (!fill || fill === 'none') pathA.setAttribute('fill', '#10b981');
            pathA.setAttribute('d', serializePath(merged, pathA));
        }
        syncCanvasDataUI(); refreshSnapTargets();
        selectElement(pathA);
        showToast(enclosed ? 'Shape connected & closed' : 'Paths merged');
        return true;
    }

    // Dispatcher run on drag release once the dragged anchor is positioned onto `targetNode`.
    // Open-end→open-end (paths) merges/closes; anything else is left position-aligned only.
    function weldOnRelease(draggedEl, draggedCmdIdx, targetNode) {
        if (!draggedEl || draggedCmdIdx == null || !targetNode) return;
        const draggedOpenEnd = anchorOpenEnd(activeCommands, draggedCmdIdx);
        if (draggedEl.tagName === 'path' && draggedOpenEnd &&
            targetNode.el && targetNode.el.tagName === 'path' && targetNode.openEnd) {
            if (targetNode.el === draggedEl) closePathIntoShape(draggedEl);
            else mergeOpenPaths(draggedEl, draggedOpenEnd, targetNode.el, targetNode.openEnd);
        }
        // else: align only (the anchor is already positioned onto the target)
    }

    // =============================================================
    //  HISTORY  (whole-drawing snapshots that share their unchanged parts)
    // =============================================================
    // The drawing's markup as a list of pieces, in document order: one piece per element that
    // has no child elements (its whole outerHTML), an opening and a closing piece around the
    // children of one that has, and one per text/comment node. Joined, they are the markup.
    // `index` maps each single-piece element to its position, so one changed shape can be
    // re-serialized on its own.
    function markupPieces(root) {
        const c = [], index = new Map();
        let xs = null;
        const escapeText = (t) => /[&<>]/.test(t) ? t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') : t;
        const walk = (parent) => {
            for (let n = parent.firstChild; n; n = n.nextSibling) {
                if (n.nodeType === 1) {
                    if (!n.firstElementChild) { index.set(n, c.length); c.push(n.outerHTML); continue; }
                    const shell = n.cloneNode(false).outerHTML;            // "<g …></g>"
                    const cut = shell.lastIndexOf('</');
                    c.push(shell.slice(0, cut)); walk(n); c.push(shell.slice(cut));
                }
                else if (n.nodeType === 3 || n.nodeType === 4) c.push(escapeText(n.data));
                else if (n.nodeType === 8) c.push('<!--' + n.data + '-->');
                else c.push((xs || (xs = new XMLSerializer())).serializeToString(n));
            }
        };
        walk(root);
        return { c, index };
    }
    const HistoryManager = {
        undo: [], redo: [], pending: null, limit: 120,
        // A snapshot is the drawing's markup as a list of pieces (see markupPieces). A piece
        // that did not change is the SAME string object as in the snapshot before, so an undo
        // step costs only what it changed (it used to be a full copy: ~5 MB a step on a large
        // drawing), and taking it costs only the shapes that changed.
        refs: new Map(), chars: 0, maxChars: 64e6,   // pieces held by undo/redo, and their total size
        // What changed since `last` was taken? A MutationObserver answers that:
        //   nothing        → the snapshot IS `last` (free): the "after" of one edit is reused
        //                    as the "before" of the next;
        //   some shapes    → copy `last` and re-serialize just those (`dirty`);
        //   the structure  → serialize everything (`structural`), still sharing equal pieces.
        last: null, lastSvg: null, index: null, changed: true, structural: true, dirty: new Set(), watcher: null,
        noteChanges(records) {
            const plain = (cls) => (cls || '').split(/\s+/).filter(t => t && t !== 'canvas-selected').join(' ');
            for (const r of records) {
                if (this.changed && this.structural) return;      // already the worst case
                // The selection mark comes and goes on the live elements; it is not a change to the drawing.
                if (r.type === 'attributes' && r.attributeName === 'class' && plain(r.oldValue) === plain(r.target.getAttribute('class'))) continue;
                this.changed = true;
                if (r.type !== 'attributes') { this.structural = true; continue; }
                const t = r.target;
                if (t === this.lastSvg) continue;                 // the root's own attributes are read fresh each time
                if (this.index && this.index.has(t)) this.dirty.add(t);
                else this.structural = true;                      // e.g. a group's own attributes: not a single piece
            }
        },
        watch() {
            if (this.watcher) { this.noteChanges(this.watcher.takeRecords()); return; }
            this.watcher = new MutationObserver(records => this.noteChanges(records));
            this.watcher.observe(svgSandbox, { subtree: true, childList: true, characterData: true, attributes: true, attributeOldValue: true });
        },
        // The drawing is known to equal snapshot `st` from here on (it was just taken or restored).
        // `index` is null after a restore: the elements are new, so the next change re-reads everything.
        settle(st, svg, index) {
            if (this.watcher) this.watcher.takeRecords();
            this.last = st; this.lastSvg = svg; this.index = index;
            this.changed = false; this.structural = !index; this.dirty.clear();
        },
        snap() {
            const s = getSvg();
            if (!s) return null;
            this.watch();
            if (!this.changed && this.last && this.lastSvg === s) return this.last;
            let c, index = this.index;
            if (!this.structural && this.last && this.lastSvg === s && index) {
                c = this.last.c.slice();
                for (const el of this.dirty) c[index.get(el)] = cleanOuterHTML(el);   // selection is not document state
            } else {
                const fresh = withoutSelectionMarks(() => markupPieces(s));
                c = fresh.c; index = fresh.index;
                if (this.last) {             // equal pieces → the very same strings as the snapshot before
                    const pool = new Map();
                    for (const piece of this.last.c) pool.set(piece, piece);
                    for (let i = 0; i < c.length; i++) { const known = pool.get(c[i]); if (known !== undefined) c[i] = known; }
                }
            }
            const st = { c, vb: s.getAttribute('viewBox') || '', w: s.getAttribute('width') || '', h: s.getAttribute('height') || '',
                ow: s.getAttribute('data-vs-width') || '', oh: s.getAttribute('data-vs-height') || '' };
            this.settle(st, s, index);       // (lifting the selection marks above is not a change either)
            return st;
        },
        same(a, b) {
            if (a === b || !a || !b) return a === b;
            if (a.vb !== b.vb || a.w !== b.w || a.h !== b.h || a.ow !== b.ow || a.oh !== b.oh || a.c.length !== b.c.length) return false;
            for (let i = 0; i < a.c.length; i++) if (a.c[i] !== b.c[i]) return false;
            return true;
        },
        // Stack bookkeeping: count each distinct piece once, however many snapshots hold it.
        hold(stack, st) {
            if (!st) return;
            for (const piece of st.c) { const n = this.refs.get(piece) || 0; if (!n) this.chars += piece.length; this.refs.set(piece, n + 1); }
            this.chars += st.c.length * 8;
            stack.push(st);
        },
        release(st) {
            if (!st) return st;
            for (const piece of st.c) { const n = this.refs.get(piece); if (n > 1) this.refs.set(piece, n - 1); else { this.refs.delete(piece); this.chars -= piece.length; } }
            this.chars -= st.c.length * 8;
            return st;
        },
        pushUndo(st) {
            this.hold(this.undo, st);
            // Bounded by count AND by memory, oldest steps first (the latest step always stays).
            while (this.undo.length > this.limit || (this.chars > this.maxChars && this.undo.length > 1)) this.release(this.undo.shift());
        },
        clearRedo() { while (this.redo.length) this.release(this.redo.pop()); },
        record() {                                   // call BEFORE a discrete mutation
            if (this.liveOpen) this.commitLive();     // a slider/picker edit still open comes first
            this.pushUndo(this.snap());
            this.clearRedo();
            markDirty();
            this.updateButtons();
            AutoSave.scheduleSave();
        },
        // Drag start. With `lazy`, the "before" snapshot is not taken until the drag really
        // moves something (see touch): a press that turns out to be a click costs nothing.
        begin(lazy) {
            if (this.liveOpen) this.commitLive();
            this.lazy = !!lazy;
            this.pending = lazy ? null : this.snap();
        },
        touch() { if (this.lazy) { this.lazy = false; this.pending = this.snap(); } },   // call BEFORE the first change of a lazy drag
        cancel() { this.pending = null; this.lazy = false; },   // the gesture turned out to be a plain click
        commit() {                                    // drag end
            if (!this.lazy && this.pending != null && !this.same(this.pending, this.snap())) {
                this.pushUndo(this.pending);
                this.clearRedo();
                markDirty();
                this.updateButtons();
                AutoSave.scheduleSave();
            }
            this.pending = null; this.lazy = false;
        },
        undoAction() {
            if (dragMode) return;                     // never under an in-progress drag (its snapshot would go stale)
            if (this.liveOpen) this.commitLive();
            if (!this.undo.length) return;
            this.hold(this.redo, this.snap());
            this.restore(this.release(this.undo.pop()));
            markDirty();
            showToast('Action undone');
            AutoSave.scheduleSave();
        },
        redoAction() {
            if (dragMode) return;
            if (this.liveOpen) this.commitLive();
            if (!this.redo.length) return;
            this.hold(this.undo, this.snap());
            this.restore(this.release(this.redo.pop()));
            markDirty();
            showToast('Action redone');
            AutoSave.scheduleSave();
        },
        restore(data) {
            const svg = getSvg(); if (!svg || !data) return;
            const keepId = selectedPath ? selectedPath.id : null;
            const keepMany = selection.length > 1 ? selection.map(el => el.id) : null;
            const wasCanvas = canvasSelected;
            svg.innerHTML = data.c.join('');
            if (data.vb) { svg.setAttribute('viewBox', data.vb); handlesOverlay.setAttribute('viewBox', data.vb); }
            if (data.w) svg.setAttribute('width', data.w);
            if (data.h) svg.setAttribute('height', data.h);
            if (data.ow) svg.setAttribute('data-vs-width', data.ow); else svg.removeAttribute('data-vs-width');
            if (data.oh) svg.setAttribute('data-vs-height', data.oh); else svg.removeAttribute('data-vs-height');
            this.watch(); this.settle(data, svg, null);   // the drawing now matches this snapshot
            selectedPath = null; selectedHandle = null; canvasSelected = false; selection = []; clearHandlesOverlay();
            clearSegmentSelection();
            hideMultiPanel();
            syncCanvasDataUI();
            const again = keepId ? findSvgElementById(keepId) : null;
            // The shapes of a multi-selection that exist in the restored drawing stay selected.
            const many = keepMany ? keepMany.map(findSvgElementById).filter(Boolean) : [];
            if (again) { selectElement(again); if (again.style.display === 'none') clearHandlesOverlay(); }
            else if (many.length) selectMultiple(many);
            else if (wasCanvas) { selectCanvas(); }
            else { selectionPlaceholder.classList.remove('hidden'); propertiesCard.classList.add('hidden'); }
            this.updateButtons();
        },
        reset() {
            this.undo = []; this.redo = []; this.pending = null; this.lazy = false; this.liveOpen = false;
            this.refs = new Map(); this.chars = 0;
            this.last = null; this.lastSvg = null; this.index = null; this.changed = this.structural = true; this.dirty.clear();
            documentDirty = false; this.updateButtons();
        },
        // Coalesce a continuous edit (slider/picker drag) into ONE undo entry
        liveOpen: false,
        lazy: false,
        beginLive() { if (!this.liveOpen) { this.lazy = false; this.pending = this.snap(); this.liveOpen = true; } },
        commitLive() { if (this.liveOpen) { this.commit(); this.liveOpen = false; } },
        updateButtons() { btnUndo.disabled = !this.undo.length; btnRedo.disabled = !this.redo.length; }
    };

    // =============================================================
    //  AUTOSAVE  (IndexedDB persistence)
    // =============================================================
    const AutoSave = {
        db: null,
        DB_NAME: 'VectoSculptAutosave',
        STORE: 'saves',
        VERSION: 1,
        sessionId: null,
        _pending: false,
        _timer: null,

        open() {
            return new Promise((resolve, reject) => {
                const req = indexedDB.open(this.DB_NAME, this.VERSION);
                req.onupgradeneeded = (e) => {
                    const db = e.target.result;
                    if (!db.objectStoreNames.contains(this.STORE)) {
                        db.createObjectStore(this.STORE, { keyPath: 'id' });
                    }
                };
                req.onsuccess = (e) => { this.db = e.target.result; resolve(this.db); };
                req.onerror = () => reject(req.error);
            });
        },

        async ensureDb() {
            if (!this.db) await this.open();
            return this.db;
        },

        newSession() {
            this.sessionId = 'save-' + Date.now() + '-' + Math.random().toString(36).substr(2, 6);
        },

        scheduleSave() {
            if (!this.sessionId) return;
            if (this._timer) clearTimeout(this._timer);
            this._timer = setTimeout(() => { this._timer = null; this._doSave(); }, 800);
        },
        cancelPending() { if (this._timer) { clearTimeout(this._timer); this._timer = null; } },
        // Write any debounced save NOW (awaitable). Called before the session changes, so the
        // last edits of the drawing being left are never dropped or written to the wrong session.
        async flush() {
            if (!this._timer) return;
            this.cancelPending();
            await this._doSave();
        },

        // Resolves once the record is durably written (transaction complete). A failed
        // write (quota, blocked storage) is reported to the user instead of being swallowed.
        async _doSave() {
            const svg = getSvg();
            if (!svg || !this.sessionId) return false;
            // Don't persist an empty artboard (no shapes) — nothing worth restoring.
            if (!svg.querySelector('path, polygon, polyline, rect, circle, ellipse, line')) return false;
            try {
                const db = await this.ensureDb();
                const seq = dirtySeq;      // the edit this save is about to write
                const svgString = withoutSelectionMarks(() => new XMLSerializer().serializeToString(svg));
                const record = {
                    id: this.sessionId,
                    svg: svgString,
                    timestamp: Date.now()
                };
                await new Promise((resolve, reject) => {
                    const tx = db.transaction(this.STORE, 'readwrite');
                    tx.oncomplete = () => resolve();
                    tx.onerror = () => reject(tx.error);
                    tx.onabort = () => reject(tx.error || new Error('Save aborted'));
                    tx.objectStore(this.STORE).put(record);
                });
                this._failed = false;
                // Everything up to `seq` is now in Saved Images: nothing unsaved, unless the
                // drawing was edited again while the write was in flight.
                if (dirtySeq === seq) documentDirty = false;
                this._showIndicator(true);
                return true;
            } catch (err) {
                this._showIndicator(false);
                if (!this._failed) {          // tell the user once per failure streak, not on every edit
                    this._failed = true;
                    const full = err && err.name === 'QuotaExceededError';
                    triggerAlert('Could not save your drawing',
                        (full ? 'The browser\'s storage for this site is full. ' : 'The browser refused to store the drawing. ') +
                        'Your edits are NOT being kept in Saved Images. Export the drawing to keep it' +
                        (full ? ', or delete some saved images to free space.' : '.'));
                }
                return false;
            }
        },
        _failed: false,

        _indicatorTimer: null,
        _showIndicator(ok) {
            const el = document.getElementById('autosave-indicator');
            if (!el) return;
            const icon = document.getElementById('autosave-icon'), label = document.getElementById('autosave-label');
            if (icon) icon.className = ok ? 'fa-solid fa-circle-check text-emerald-500' : 'fa-solid fa-triangle-exclamation text-red-500';
            if (label) label.textContent = ok ? 'Saved' : 'Not saved';
            el.classList.toggle('text-red-400', !ok);
            el.classList.toggle('text-zinc-500', ok);
            el.classList.remove('hidden');
            el.classList.remove('opacity-0');
            el.classList.add('opacity-100');
            clearTimeout(this._indicatorTimer);
            if (!ok) return;                   // a failure stays on screen until a save succeeds
            this._indicatorTimer = setTimeout(() => {
                el.classList.remove('opacity-100');
                el.classList.add('opacity-0');
                setTimeout(() => { if (!this._failed) el.classList.add('hidden'); }, 500);
            }, 2000);
        },

        async get(id) {
            try {
                const db = await this.ensureDb();
                return await new Promise((resolve, reject) => {
                    const req = db.transaction(this.STORE, 'readonly').objectStore(this.STORE).get(id);
                    req.onsuccess = () => resolve(req.result || null);
                    req.onerror = () => reject(req.error);
                });
            } catch (_) { return null; }
        },

        async getAll() {
            try {
                const db = await this.ensureDb();
                return new Promise((resolve, reject) => {
                    const tx = db.transaction(this.STORE, 'readonly');
                    const req = tx.objectStore(this.STORE).getAll();
                    req.onsuccess = () => resolve(req.result.sort((a, b) => b.timestamp - a.timestamp));
                    req.onerror = () => reject(req.error);
                });
            } catch (_) { return []; }
        },

        async deleteEntry(id) {
            try {
                const db = await this.ensureDb();
                const tx = db.transaction(this.STORE, 'readwrite');
                tx.objectStore(this.STORE).delete(id);
            } catch (_) {}
            // The drawing on screen just lost its saved copy: it is unsaved again until its next
            // edit writes a new one (it is not re-saved here, which would undo the delete).
            if (id === this.sessionId && getSvg()) markDirty();
        },

        async deleteCurrentSession() {
            if (this.sessionId) await this.deleteEntry(this.sessionId);
        }
    };

    // =============================================================
    //  LOADING / SPAWNING
    // =============================================================
    // ---------- Theme (light / dark) ----------
    function currentTheme() {
        return document.documentElement.classList.contains('theme-dark') ? 'dark' : 'light';
    }
    function applyTheme(theme) {
        const root = document.documentElement;
        root.classList.toggle('theme-dark', theme === 'dark');
        root.classList.toggle('theme-light', theme !== 'dark');
        // Show the icon of the theme you can switch TO: a moon while light, a sun while dark.
        const icon = document.getElementById('theme-toggle-icon');
        if (icon) icon.className = 'fa-solid ' + (theme === 'dark' ? 'fa-sun' : 'fa-moon');
        const btn = document.getElementById('btn-theme-toggle');
        if (btn) btn.title = theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
        try { localStorage.setItem('vs_theme', theme); } catch (_) {}
    }
    function toggleTheme() { applyTheme(currentTheme() === 'dark' ? 'light' : 'dark'); }
    // The <head> script already set the root class from storage; just sync the button.
    function initTheme() { applyTheme(currentTheme()); }

    window.onload = function () {
        initTheme(); initVersion(); paintDrawToolIcons(); registerGlobalEvents(); setupDragAndDrop();
        // Build the lazily-created panels now so every id the editor owns exists before a
        // drawing is loaded, then record them (see uniquifyIds).
        ensureCanvasPanel(); ensureMultiPanel(); ensureSegmentPanel();
        capturePageIds();
        primeScriptClasses();
        AutoSave.open().then(() => checkSavedOnSplash()).catch(() => {});
        document.getElementById('btn-continue-saved').addEventListener('click', openSavedPanel);
        document.getElementById('btn-open-saved-top').addEventListener('click', openSavedPanel);
        document.getElementById('saved-panel-close').addEventListener('click', closeSavedPanel);
    };

    // Switch to another document (file import, drop, saved image). The drawing being left
    // is always in Saved Images, so there is nothing to ask — but its debounced autosave
    // must be written first, while the session still points at it.
    async function openDocument(rawSvgString, resumeSessionId) {
        HistoryManager.commitLive();          // an edit still open in a field (a drop does not close it) is saved too
        await AutoSave.flush();
        if (resumeSessionId) {                // read the entry fresh: the flush may have just rewritten it
            const entry = await AutoSave.get(resumeSessionId);
            if (entry) rawSvgString = entry.svg;
        }
        injectSvgData(rawSvgString, resumeSessionId);
    }

    function injectSvgData(rawSvgString, resumeSessionId) {
        // Parse + sanitise first: a file that isn't SVG must not wipe the current drawing.
        const parsed = parseSvgDocument(rawSvgString);
        if (!parsed) { triggerAlert('Parsing Error', 'The selected file does not appear to contain valid SVG code.'); return; }

        AutoSave.cancelPending();             // a save still queued belongs to the previous session
        selectedPath = null; selectedHandle = null; canvasSelected = false; selection = [];
        drawingPoints = []; penAttach = null; lineStartSnap = null;   // so does a path being drawn
        hideCanvasPanel(); hideMultiPanel();
        selectionPlaceholder.classList.remove('hidden');
        propertiesCard.classList.add('hidden');
        clearHandlesOverlay();

        coordDecimalsCacheReset();
        uniquifyIds(parsed);
        // The size the file declared (may carry units: "100mm", "50%"). The editor lays the
        // artboard out in viewBox pixels, so the declared size is parked in data-vs-* and
        // put back on export.
        const declaredW = parsed.getAttribute('width'), declaredH = parsed.getAttribute('height');
        svgSandbox.replaceChildren(document.adoptNode(parsed));
        const mainSvg = getSvg();

        let viewBox = mainSvg.getAttribute('viewBox');
        if (!viewBox) {
            const w = parseFloat(mainSvg.getAttribute('width')) || 500;
            const h = parseFloat(mainSvg.getAttribute('height')) || 500;
            viewBox = `0 0 ${w} ${h}`;
            mainSvg.setAttribute('viewBox', viewBox);
        }
        const dims = viewBox.trim().split(/[ ,]+/).map(Number);
        const park = (name, declared, px) => {
            if (mainSvg.hasAttribute('data-vs-' + name)) return;               // already parked (a resumed save)
            if (declared != null && declared.trim() !== '' && declared.trim() !== String(px)) mainSvg.setAttribute('data-vs-' + name, declared.trim());
        };
        park('width', declaredW, dims[2]); park('height', declaredH, dims[3]);
        mainSvg.setAttribute('width', dims[2]);
        mainSvg.setAttribute('height', dims[3]);
        handlesOverlay.setAttribute('viewBox', viewBox);

        layerShapes(mainSvg).forEach(t => {
            if (!t.id) t.id = generateId();
            if (t.tagName === 'polygon' || t.tagName === 'polyline') convertPolygonToPath(t);
        });
        
        landingSplash.classList.add('hidden');
        syncCanvasDataUI();
        requestAnimationFrame(zoomToFit);
        HistoryManager.reset();
        // Index the snap targets while the browser is idle, so the first press on a shape of
        // a big drawing does not have to wait for it.
        (window.requestIdleCallback || setTimeout)(() => { if (getSvg() === mainSvg && !dragMode) refreshSnapTargets(); });

        if (resumeSessionId) {
            AutoSave.sessionId = resumeSessionId;
        } else {
            AutoSave.newSession();
        }
        AutoSave.scheduleSave();
    }

    function convertPolygonToPath(polygonEl) {
        const pointsStr = polygonEl.getAttribute('points');
        if (!pointsStr) return polygonEl;
        const pts = pointsStr.trim().split(/[\s,]+/).map(Number).filter(n => !isNaN(n));
        if (pts.length < 4) return polygonEl;
        let d = `M ${pts[0]} ${pts[1]}`;
        for (let i = 2; i + 1 < pts.length; i += 2) d += ` L ${pts[i]} ${pts[i+1]}`;
        if (polygonEl.tagName === 'polygon') d += ' Z';
        const path = createNS('path');
        for (const attr of polygonEl.attributes) if (attr.name !== 'points') path.setAttribute(attr.name, attr.value);
        path.setAttribute('d', d);
        if (!path.getAttribute('fill')) path.setAttribute('fill', 'none');
        polygonEl.parentNode.replaceChild(path, polygonEl);
        return path;
    }

    // A filled rect/circle/ellipse can be converted to an equivalent <path> (context menu).
    function isConvertibleShape(el) {
        return !!el && ['rect', 'circle', 'ellipse'].includes(el.tagName) && (el.getAttribute('fill') || '') !== 'none';
    }
    // Geometry of a rect/circle/ellipse expressed as a path `d` (arcs for round parts).
    function shapeToPathD(el) {
        if (el.tagName === 'rect') {
            const x = +el.getAttribute('x')||0, y = +el.getAttribute('y')||0;
            const w = +el.getAttribute('width')||0, h = +el.getAttribute('height')||0;
            let rx = el.hasAttribute('rx') ? +el.getAttribute('rx') : (el.hasAttribute('ry') ? +el.getAttribute('ry') : 0);
            let ry = el.hasAttribute('ry') ? +el.getAttribute('ry') : (el.hasAttribute('rx') ? +el.getAttribute('rx') : 0);
            rx = Math.min(Math.max(rx, 0), w/2); ry = Math.min(Math.max(ry, 0), h/2);
            if (rx > 0 && ry > 0) {   // rounded rectangle → straight edges + corner arcs
                return `M ${x+rx} ${y} H ${x+w-rx} A ${rx} ${ry} 0 0 1 ${x+w} ${y+ry} V ${y+h-ry} A ${rx} ${ry} 0 0 1 ${x+w-rx} ${y+h} H ${x+rx} A ${rx} ${ry} 0 0 1 ${x} ${y+h-ry} V ${y+ry} A ${rx} ${ry} 0 0 1 ${x+rx} ${y} Z`;
            }
            return `M ${x} ${y} L ${x+w} ${y} L ${x+w} ${y+h} L ${x} ${y+h} Z`;
        }
        if (el.tagName === 'circle') {
            const cx = +el.getAttribute('cx')||0, cy = +el.getAttribute('cy')||0, r = +el.getAttribute('r')||0;
            return `M ${cx-r} ${cy} A ${r} ${r} 0 1 0 ${cx+r} ${cy} A ${r} ${r} 0 1 0 ${cx-r} ${cy} Z`;
        }
        if (el.tagName === 'ellipse') {
            const cx = +el.getAttribute('cx')||0, cy = +el.getAttribute('cy')||0, rx = +el.getAttribute('rx')||0, ry = +el.getAttribute('ry')||0;
            return `M ${cx-rx} ${cy} A ${rx} ${ry} 0 1 0 ${cx+rx} ${cy} A ${rx} ${ry} 0 1 0 ${cx-rx} ${cy} Z`;
        }
        return null;
    }
    // Replace the selected shape with a <path> of identical geometry, preserving every non-geometry
    // attribute (id, fill, stroke, transform, …) and its z-order.
    function convertSelectedShapeToPath() {
        const el = selectedPath;
        if (!isConvertibleShape(el)) return;
        const d = shapeToPathD(el);
        if (!d) return;
        HistoryManager.record();
        const path = createNS('path');
        const GEOM = new Set(['x', 'y', 'width', 'height', 'rx', 'ry', 'cx', 'cy', 'r']);
        for (const attr of el.attributes) if (!GEOM.has(attr.name)) path.setAttribute(attr.name, attr.value);
        path.setAttribute('d', d);
        el.parentNode.replaceChild(path, el);
        syncCanvasDataUI();
        selectElement(path);
        showToast('Converted to path');
    }

    function ensureSvg() {
        let mainSvg = getSvg();
        if (!mainSvg) {
            svgSandbox.innerHTML = `<svg version="1.1" viewBox="0 0 500 500" width="500" height="500" xmlns="${SVGNS}"></svg>`;
            mainSvg = getSvg();
            handlesOverlay.setAttribute('viewBox', '0 0 500 500');
            landingSplash.classList.add('hidden');
            // Reached without New Image (a starter shape clicked on the splash): the drawing
            // still needs a session, or nothing of it would ever be saved.
            if (!AutoSave.sessionId) AutoSave.newSession();
        }
        return mainSvg;
    }

    // Start a fresh, empty artboard (no shapes) — "New Image"
    function newBlankImage() {
        svgSandbox.innerHTML = '';
        selectedPath = null; selectedHandle = null; canvasSelected = false; selection = [];
        drawingPoints = []; penAttach = null; lineStartSnap = null;   // a path being drawn went with the old drawing
        hideCanvasPanel(); hideMultiPanel();
        selectionPlaceholder.classList.remove('hidden');
        propertiesCard.classList.add('hidden');
        clearHandlesOverlay();
        ensureSvg();               // creates a blank 500×500 canvas + hides the splash
        syncCanvasDataUI();
        zoomToFit();
        HistoryManager.reset();
        AutoSave.newSession();
        AutoSave.scheduleSave();
        showToast('New blank artboard ready');
    }

    // Ask before wiping the artboard (triggered by Delete while the Canvas is selected).
    function promptClearCanvas() {
        if (!getSvg()) return;
        showDialog({
            tone: 'danger', icon: 'fa-solid fa-trash-can',
            title: 'Do you want to clear the canvas?',
            message: 'This removes every shape from the artboard.',
            buttons: [
                { label: 'Cancel', variant: 'neutral' },
                { label: 'Clear canvas', variant: 'danger', icon: 'fa-solid fa-trash', onClick: clearCanvasContents },
            ],
        });
    }

    // Start a new image: if the canvas has content, ask whether to keep the current one in
    // IndexedDB (Save) or drop it (Don't save) before wiping. Empty canvas → straight to new.
    function promptNewImage() {
        const svg = getSvg();
        const hasContent = svg && svg.querySelector('path, rect, circle, ellipse, polygon, polyline, line');
        if (!hasContent) { newBlankImage(); return; }
        showDialog({
            tone: 'primary', icon: 'fa-solid fa-file',
            title: 'Save the current image?',
            message: 'Starting a new image clears the canvas. Keep the current one in your Saved Images, or discard it.',
            buttons: [
                { label: 'Cancel', variant: 'neutral' },
                { label: "Don't save", variant: 'danger-ghost', icon: 'fa-solid fa-trash-can', onClick: newImageDiscardCurrent },
                { label: 'Save', variant: 'primary', icon: 'fa-solid fa-floppy-disk', onClick: newImageKeepCurrent },
            ],
        });
    }
    async function newImageKeepCurrent() {
        HistoryManager.commitLive();
        AutoSave.cancelPending();
        await AutoSave._doSave();     // flush the latest of the current session so it's preserved
        newBlankImage();             // starts a fresh session, leaving the old one saved
    }
    async function newImageDiscardCurrent() {
        AutoSave.cancelPending();     // cancel any pending save
        await AutoSave.deleteCurrentSession();
        newBlankImage();
    }

    // Remove every shape from the artboard. Undoable — exactly like deleting each layer by hand.
    function clearCanvasContents() {
        const svg = getSvg(); if (!svg) return;
        HistoryManager.record();
        clearSelection(); clearCanvasSelection();
        layerShapes(svg).forEach(el => el.remove());
        selectionPlaceholder.classList.remove('hidden');
        propertiesCard.classList.add('hidden');
        clearHandlesOverlay();
        syncCanvasDataUI();
        AutoSave.scheduleSave();
        showToast('Canvas cleared');
    }

    function spawnPreset(shapeType) {
        const mainSvg = ensureSvg();
        HistoryManager.record();

        let d = '', fill = '#3b82f6', label = 'shape';
        switch (shapeType) {
            case 'star':   d='M 250 150 L 280 210 L 350 220 L 300 270 L 315 340 L 250 300 L 185 340 L 200 270 L 150 220 L 220 210 Z'; fill='#f59e0b'; label='star'; break;
            case 'heart':  d='M 250 200 C 250 130 150 130 150 200 C 150 270 250 340 250 350 C 250 340 350 270 350 200 C 350 130 250 130 250 200 Z'; fill='#ef4444'; label='heart'; break;
            case 'cloud':  d='M 200 300 A 30 30 0 0 1 200 240 A 40 40 0 0 1 270 210 A 45 45 0 0 1 350 250 A 35 35 0 0 1 350 300 Z'; fill='#38bdf8'; label='cloud'; break;
            case 'gear':   d='M 250 180 L 260 160 L 275 165 L 270 185 L 288 193 L 305 180 L 317 190 L 302 205 L 312 222 L 332 220 L 335 235 L 315 245 L 315 265 L 335 275 L 332 290 L 312 288 L 302 305 L 317 320 L 305 330 L 288 317 L 270 325 L 275 345 L 260 350 L 250 330 L 230 330 L 220 350 L 205 345 L 210 325 L 192 317 L 175 330 L 163 320 L 178 305 L 168 288 L 148 290 L 145 275 L 165 265 L 165 245 L 145 235 L 148 220 L 168 222 L 178 205 L 163 190 L 175 180 L 192 193 L 210 185 L 205 165 L 220 160 L 230 180 Z'; fill='#71717a'; label='cog'; break;
            case 'speech': d='M 170 180 L 330 180 A 30 30 0 0 1 360 210 L 360 270 A 30 30 0 0 1 330 300 L 240 300 L 180 340 L 200 300 L 170 300 A 30 30 0 0 1 140 270 L 140 210 A 30 30 0 0 1 170 180 Z'; fill='#10b981'; label='bubble'; break;
            case 'shield': d='M 250 150 L 350 180 L 330 290 C 310 330 250 370 250 370 C 250 370 190 330 170 290 L 150 180 Z'; fill='#6366f1'; label='shield'; break;
        }

        const el = createNS('path');
        el.id = label + '-' + generateId().split('-')[1];
        el.setAttribute('d', serializePath(toAbsolute(parsePath(d))));
        el.setAttribute('fill', fill);
        el.setAttribute('stroke', '#ffffff');
        el.setAttribute('stroke-width', '2');
        mainSvg.appendChild(el);

        // Presets are authored in a 500×500 space — recenter onto the actual artboard
        const vb = getCanvasVB();
        if (vb) {
            const bb = el.getBBox();
            const dx = (vb.x + vb.w / 2) - (bb.x + bb.width / 2);
            const dy = (vb.y + vb.h / 2) - (bb.y + bb.height / 2);
            if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) setTransformState(el, { tx: dx, ty: dy, deg: 0 });
        }

        syncCanvasDataUI();
        selectElement(el);
        showToast(`Spawned ${label} preset`);
    }

    // =============================================================
    //  LAYER LIST
    // =============================================================
    // The layer list is VIRTUALIZED: only the rows in (or near) the viewport are in the
    // DOM. `layerModel` is the source of truth for how many layers exist; the count badge
    // reflects layerModel.length. Rows are absolutely positioned inside a full-height
    // spacer container so scrolling only re-renders a small window.
    const LAYER_ROW_CLASS = 'layer-item select-none flex items-center justify-between p-2 rounded-lg text-xs font-medium cursor-pointer transition hover:bg-zinc-800/60';
    const LAYER_OVERSCAN = 10;

    function wireLayerList() {
        if (layerListWired) return; layerListWired = true;
        layerItemsContainer.style.position = 'relative';
        // Pinned Canvas row → select the artboard (reachable even when shapes fill the canvas)
        canvasLayerRow.addEventListener('click', () => selectCanvas());
        const layerList = document.getElementById('layer-list');
        // Row click → select; eye button → toggle visibility (event delegation, no inline handlers)
        layerItemsContainer.addEventListener('click', (e) => {
            const row = e.target.closest('.layer-item'); if (!row) return;
            // Rows carry their index into layerModel, which holds the element itself — a row
            // never has to find its shape by id.
            const el = layerModel[+row.dataset.idx]; if (!el || !el.isConnected) return;
            const toggleBtn = e.target.closest('[data-role="toggle"]');
            if (toggleBtn) { toggleElementVisibility(el, toggleBtn); return; }
            // Shift-click adds/removes the layer from a multi-selection, exactly like on the canvas.
            if (e.shiftKey && currentMode === 'select') { toggleInSelection(el); return; }
            selectElement(el);
        });
        if (layerList) layerList.addEventListener('scroll', () => {
            if (layerScrollRaf) return;
            layerScrollRaf = requestAnimationFrame(() => { layerScrollRaf = null; renderLayerWindow(); });
        }, { passive: true });
    }

    // Measure one real row's height once (content height + the list's 4px gap).
    function measureLayerRowHeight() {
        if (layerRowHeight) return layerRowHeight;
        const probe = document.createElement('div');
        probe.className = LAYER_ROW_CLASS;
        probe.style.cssText = 'position:absolute;visibility:hidden;left:0;right:0;';
        probe.innerHTML = '<div class="flex items-center gap-2.5 min-w-0"><div class="w-3.5 h-3.5 rounded border shrink-0"></div><span class="truncate font-mono text-[11px]">probe</span></div><div class="layer-actions flex items-center gap-1.5"><span class="text-[9px] uppercase font-mono mr-1">P</span></div>';
        layerItemsContainer.appendChild(probe);
        layerRowHeight = Math.max(28, Math.round(probe.getBoundingClientRect().height) + 4);
        probe.remove();
        return layerRowHeight;
    }

    function buildLayerRow(node, idx, top, activeEls) {
        const id = node.id;
        const fill = node.getAttribute('fill') || '#FFFFFF';
        const stroke = node.getAttribute('stroke') || 'none';
        const tag = node.tagName.toUpperCase();
        const active = activeEls.has(node);
        const hidden = node.style.display === 'none';
        const item = document.createElement('div');
        item.className = LAYER_ROW_CLASS + (active ? ' bg-zinc-800 text-emerald-400' : ' text-zinc-300');
        item.dataset.idx = idx;
        item.style.cssText = `position:absolute;left:0;right:0;top:${top}px;`;
        const eyeCls = hidden ? 'fa-regular fa-eye-slash text-[11px] text-zinc-600' : 'fa-regular fa-eye text-[11px]';
        // Built with DOM APIs: id / fill / stroke come from the (untrusted) file and must
        // only ever be treated as text or as a CSS colour value, never as markup.
        const mk = (tag, cls) => { const n = document.createElement(tag); n.className = cls; return n; };
        const left = mk('div', 'flex items-center gap-2.5 min-w-0'); left.dataset.role = 'select';
        const swatch = mk('div', 'w-3.5 h-3.5 rounded border border-zinc-700/60 shadow shrink-0');
        swatch.style.backgroundColor = fill === 'none' ? 'transparent' : fill;
        swatch.style.borderColor = '#3f3f46';
        if (stroke !== 'none') swatch.style.borderColor = stroke;   // an invalid colour leaves the default
        const label = mk('span', 'truncate font-mono text-[11px]'); label.textContent = id;
        left.append(swatch, label);
        const right = mk('div', 'layer-actions opacity-40 hover:opacity-100 flex items-center gap-1.5 transition');
        const tagEl = mk('span', 'text-[9px] text-zinc-600 uppercase font-mono mr-1'); tagEl.textContent = tag;
        const btn = mk('button', 'text-zinc-400 hover:text-zinc-100 p-0.5'); btn.dataset.role = 'toggle';
        btn.appendChild(mk('i', eyeCls));
        right.append(tagEl, btn);
        item.append(left, right);
        return item;
    }

    // Render only the rows visible in the scroll viewport (+ overscan).
    function renderLayerWindow() {
        if (!layerModel.length) { layerItemsContainer.replaceChildren(); layerItemsContainer.style.height = '0px'; return; }
        const rowH = measureLayerRowHeight();
        const layerList = document.getElementById('layer-list');
        const scrollTop = layerList ? layerList.scrollTop : 0;
        const viewH = layerList ? layerList.clientHeight : 800;
        layerItemsContainer.style.height = (layerModel.length * rowH) + 'px';
        const first = Math.max(0, Math.floor(scrollTop / rowH) - LAYER_OVERSCAN);
        const last = Math.min(layerModel.length - 1, Math.ceil((scrollTop + viewH) / rowH) + LAYER_OVERSCAN);
        const activeEls = new Set(selection);
        if (selectedPath) activeEls.add(selectedPath);
        const rows = [];
        for (let i = first; i <= last; i++) {
            const node = layerModel[i]; if (!node) continue;
            rows.push(buildLayerRow(node, i, i * rowH, activeEls));
        }
        layerItemsContainer.replaceChildren(...rows);
    }

    // Coalesce bursts of highlight/selection changes into a single window re-render.
    function scheduleLayerRender() {
        if (layerScrollRaf) return;
        layerScrollRaf = requestAnimationFrame(() => { layerScrollRaf = null; renderLayerWindow(); });
    }

    // Scroll the layer list so the given element's row is visible (only if out of view).
    function scrollLayerIntoView(el) {
        const layerList = document.getElementById('layer-list'); if (!layerList || !layerModel.length) return;
        const idx = layerModel.indexOf(el);
        if (idx < 0) return;
        const rowH = measureLayerRowHeight();
        // Rows are positioned inside layerItemsContainer, which sits below the pinned Canvas
        // row and the list padding — offset the target by that container's position in the
        // scroll content, or the row lands short of the viewport.
        const containerTop = layerItemsContainer.getBoundingClientRect().top - layerList.getBoundingClientRect().top + layerList.scrollTop;
        const top = containerTop + idx * rowH;
        const viewTop = layerList.scrollTop, viewBottom = viewTop + layerList.clientHeight;
        if (top < viewTop) layerList.scrollTop = top;
        else if (top + rowH > viewBottom) layerList.scrollTop = top + rowH - layerList.clientHeight;
        renderLayerWindow();
    }

    // Keep the pinned Canvas row's visibility, dimensions and active highlight in sync.
    function syncCanvasLayerRow() {
        const vb = getCanvasVB();
        if (!vb) { canvasLayerRow.classList.add('hidden'); return; }
        canvasLayerRow.classList.remove('hidden');
        canvasLayerDims.innerText = `${round2(vb.w)}×${round2(vb.h)}`;
        canvasLayerRow.classList.toggle('bg-zinc-800', canvasSelected);
        canvasLayerRow.classList.toggle('text-emerald-400', canvasSelected);
        canvasLayerRow.classList.toggle('text-zinc-300', !canvasSelected);
    }

    function syncCanvasDataUI() {
        wireLayerList();
        const mainSvg = getSvg();
        if (!mainSvg) { layerModel = []; layerItemsContainer.replaceChildren(); layerItemsContainer.style.height = '0px'; layerCountBadge.innerText = '0'; layersEmpty.classList.remove('hidden'); syncCanvasLayerRow(); return; }
        syncCanvasLayerRow();

        layerModel = layerShapes(mainSvg);
        layerCountBadge.innerText = layerModel.length;
        layersEmpty.classList.toggle('hidden', layerModel.length > 0);

        // Re-resolve live element refs for the current selection (they may have been
        // replaced by an undo/restore) and re-apply the canvas-selected class.
        const live = (el) => el.isConnected ? el : findSvgElementById(el.id);
        if (selectedPath) {
            const again = live(selectedPath);
            if (again) { selectedPath = again; markSelected(selectedPath); }
        }
        if (selection.length > 1) {
            selection = selection.map(live).filter(Boolean);
            selection.forEach(el => markSelected(el));
        }

        renderLayerWindow();
    }

    function toggleElementVisibility(el, btn) {
        if (!el) return;
        HistoryManager.record();   // visibility is part of the drawing (it is exported and saved)
        const icon = btn.querySelector('i');
        if (el.style.display === 'none') { el.style.display=''; icon.className='fa-regular fa-eye text-[11px]'; showToast('Element visible'); }
        else { el.style.display='none'; icon.className='fa-regular fa-eye-slash text-[11px] text-zinc-600'; showToast('Element hidden'); if (selectedPath===el) clearHandlesOverlay(); }
    }

    // =============================================================
    //  SELECTION + PROPERTIES
    // =============================================================
    function toHexColor(c) {
        if (!c || c === 'none') return null;
        if (/^#[0-9a-f]{6}$/i.test(c)) return c;
        if (/^#[0-9a-f]{3}$/i.test(c)) return '#' + c.slice(1).split('').map(x => x + x).join('');
        const probe = document.createElement('div');
        probe.style.color = c; document.body.appendChild(probe);
        const rgb = getComputedStyle(probe).color; probe.remove();
        const m = rgb.match(/\d+/g);
        if (!m) return null;
        return '#' + m.slice(0,3).map(n => (+n).toString(16).padStart(2,'0')).join('');
    }

    function syncLiveCode() {
        if (document.activeElement === liveCodeInspector) return;   // don't clobber an in-progress edit
        if (!selectedPath) { liveCodeInspector.value = ''; return; }
        liveCodeInspector.value = cleanOuterHTML(selectedPath);
    }

    // Apply hand-edited XML from the Raw Code tab back onto the selected element.
    function applyCodeEdit() {
        if (!selectedPath) { triggerAlert('No Element Selected', 'Select a single element first, then edit its XML here.'); return; }
        const raw = liveCodeInspector.value.trim();
        if (!raw) return;

        let parsed = null;
        try {
            const doc = new DOMParser().parseFromString(`<svg xmlns="${SVGNS}">${raw}</svg>`, 'image/svg+xml');
            if (!doc.querySelector('parsererror')) {
                sanitizeSvgTree(doc.documentElement);   // same rules as a file import (no handlers, no script URLs)
                parsed = doc.querySelector('path, polygon, polyline, rect, circle, ellipse, line');
            }
        } catch (_) { parsed = null; }
        if (!parsed) { triggerAlert('Invalid Code', 'Could not parse the edited element. It must be a single valid SVG shape (path, rect, circle, ellipse, polygon, or polyline).'); return; }

        HistoryManager.record();
        const oldId = selectedPath.id;
        const imported = document.importNode(parsed, true);
        if (!imported.id) imported.id = oldId;
        if (imported.id !== oldId) {
            const other = findSvgElementById(imported.id);
            if ((other && other !== selectedPath) || PAGE_IDS.has(imported.id)) { imported.id = oldId; showToast('ID already in use — kept original'); }
        }

        selectedPath.parentNode.replaceChild(imported, selectedPath);
        selectedPath = null; selectedHandle = null;

        let finalEl = imported;
        if (finalEl.tagName === 'polygon' || finalEl.tagName === 'polyline') finalEl = convertPolygonToPath(finalEl);
        syncCanvasDataUI();
        selectElement(finalEl);
        liveCodeInspector.value = cleanOuterHTML(finalEl);
        showToast('Applied code changes');
    }

    function highlightLayer(id, on) {
        // Row active state is derived from selectedPath/selection when the virtual list
        // renders, so a highlight change just needs a (coalesced) window re-render.
        scheduleLayerRender();
    }

    function selectElementById(id) { selectElement(findSvgElementById(id)); }
    // Select one shape. Always called with the element itself.
    function selectElement(el) {
        if (!el) return;
        const id = el.id;
        if (canvasSelected) clearCanvasSelection();
        hideMultiPanel();

        // drop any elements no longer in the single selection
        selection.forEach(s => { if (s !== el) { unmarkSelected(s); } });
        selection = [el];

        if (selectedPath && selectedPath !== el) {
            unmarkSelected(selectedPath);
        }

        selectedPath = el;
        selectedHandle = null;
        clearSegmentSelection();
        markSelected(el);
        scrollLayerIntoView(el);   // re-renders the window → reflects the new active row

        selectionPlaceholder.classList.add('hidden');
        propertiesCard.classList.remove('hidden');
        propId.innerText = id;
        propType.innerText = el.tagName;

        const fill = el.getAttribute('fill') || '#ffffff';
        const fillHex = toHexColor(fill);
        propColorInput.value = fillHex || '#ffffff';
        propColorHex.value = (fill || '').toUpperCase();

        const stroke = el.getAttribute('stroke') || '#000000';
        propStrokeColor.value = toHexColor(stroke) || '#000000';
        propStrokeWidth.value = parseFloat(el.getAttribute('stroke-width') || '1');
        propStrokeDash.value = el.getAttribute('stroke-dasharray') || '';
        propOpacity.value = parseFloat(el.getAttribute('opacity') || '1');

        const deg = shownRotation(getTransformState(el));
        propRotate.value = deg; rotateVal.innerText = `${Math.round(deg)}°`;

        syncLiveCode();
        buildHandles(el);
        drawHandles();       // anchors always visible on selection (see the shape's nodes)
    }

    function clearSelection() {
        selection.forEach(el => { unmarkSelected(el); highlightLayer(el.id, false); });
        if (selectedPath) { unmarkSelected(selectedPath); highlightLayer(selectedPath.id, false); }
        selection = []; selectedPath = null; selectedHandle = null;
        clearSegmentSelection();
        clearHandlesOverlay();
        hideMultiPanel();
        selectionPlaceholder.classList.remove('hidden');
        propertiesCard.classList.add('hidden');
    }

    // =============================================================
    //  CANVAS / ARTBOARD  (select + resize; layers unaffected)
    // =============================================================
    function getCanvasVB() {
        const svg = getSvg(); if (!svg) return null;
        const p = (svg.getAttribute('viewBox') || '0 0 500 500').split(/[ ,]+/).map(Number);
        return { x: p[0] || 0, y: p[1] || 0, w: p[2] || 500, h: p[3] || 500 };
    }
    function applyCanvasVB(vb) {
        const svg = getSvg(); if (!svg) return;
        const x = round2(vb.x), y = round2(vb.y);
        const w = Math.max(20, round2(vb.w)), h = Math.max(20, round2(vb.h));
        const box = `${x} ${y} ${w} ${h}`;
        // A declared size with units ("100mm") scales with the artboard; anything else is dropped.
        const old = getCanvasVB();
        const rescale = (name, from, to) => {
            const m = /^([\d.]+)([a-z]+)$/i.exec(svg.getAttribute('data-vs-' + name) || '');
            if (m && from > 0) svg.setAttribute('data-vs-' + name, round2(parseFloat(m[1]) * to / from) + m[2]);
            else svg.removeAttribute('data-vs-' + name);
        };
        if (old) { rescale('width', old.w, w); rescale('height', old.h, h); }
        svg.setAttribute('viewBox', box);
        svg.setAttribute('width', w);
        svg.setAttribute('height', h);
        handlesOverlay.setAttribute('viewBox', box);
        if (canvasSelected) drawCanvasHandles();
        updateCanvasReadout();
        syncCanvasLayerRow();
    }

    function selectCanvas() {
        if (!getSvg()) return;
        clearSelection();               // drop any shape selection
        canvasSelected = true;
        drawCanvasHandles();
        showCanvasPanel();
        syncCanvasLayerRow();
        const layerList = document.getElementById('layer-list');   // reveal the pinned Canvas row
        if (layerList) { layerList.scrollTop = 0; renderLayerWindow(); }
        showToast('Canvas selected — drag the squares to resize');
    }
    function clearCanvasSelection() {
        if (!canvasSelected) return;
        canvasSelected = false;
        clearHandlesOverlay();
        hideCanvasPanel();
        syncCanvasLayerRow();
    }

    const CURSORS = { nw:'nwse-resize', se:'nwse-resize', ne:'nesw-resize', sw:'nesw-resize', n:'ns-resize', s:'ns-resize', e:'ew-resize', w:'ew-resize' };
    function drawCanvasHandles() {
        clearHandlesOverlay();
        handlesOverlay.style.setProperty('--vk', 1 / zoomLevel);
        const vb = getCanvasVB(); if (!vb) return;
        const g = createNS('g'); handlesOverlay.appendChild(g);

        const frame = createNS('rect');
        frame.setAttribute('x', vb.x); frame.setAttribute('y', vb.y);
        frame.setAttribute('width', vb.w); frame.setAttribute('height', vb.h);
        frame.setAttribute('class', 'canvas-frame');
        g.appendChild(frame);

        const s = 10 / zoomLevel;   // keep squares ~constant on screen
        const pts = [
            ['nw', vb.x, vb.y], ['n', vb.x + vb.w/2, vb.y], ['ne', vb.x + vb.w, vb.y],
            ['e', vb.x + vb.w, vb.y + vb.h/2], ['se', vb.x + vb.w, vb.y + vb.h],
            ['s', vb.x + vb.w/2, vb.y + vb.h], ['sw', vb.x, vb.y + vb.h], ['w', vb.x, vb.y + vb.h/2]
        ];
        pts.forEach(([dir, px, py]) => {
            const r = createNS('rect');
            r.setAttribute('x', px - s/2); r.setAttribute('y', py - s/2);
            r.setAttribute('width', s); r.setAttribute('height', s);
            r.setAttribute('class', 'canvas-handle');
            r.style.cursor = CURSORS[dir] || 'move';
            r.addEventListener('mousedown', (e) => startCanvasResize(dir, e));
            g.appendChild(r);
        });
    }

    function startCanvasResize(dir, e) {
        e.stopPropagation();
        didShapeInteract = true;
        dragMode = 'canvas-resize';
        canvasResizeDir = dir;
        canvasResizeStart = { cx: e.clientX, cy: e.clientY, vb: getCanvasVB() };
        HistoryManager.begin();
    }
    function doCanvasResize(e) {
        const st = canvasResizeStart; if (!st) return;
        const dir = canvasResizeDir;
        const dx = (e.clientX - st.cx) / zoomLevel;
        const dy = (e.clientY - st.cy) / zoomLevel;
        const MIN = 20;
        const vb = { x: st.vb.x, y: st.vb.y, w: st.vb.w, h: st.vb.h };
        if (dir.includes('e')) vb.w = Math.max(MIN, st.vb.w + dx);
        if (dir.includes('s')) vb.h = Math.max(MIN, st.vb.h + dy);
        if (dir.includes('w')) { const right = st.vb.x + st.vb.w; let nx = st.vb.x + dx; if (right - nx < MIN) nx = right - MIN; vb.x = nx; vb.w = right - nx; }
        if (dir.includes('n')) { const bottom = st.vb.y + st.vb.h; let ny = st.vb.y + dy; if (bottom - ny < MIN) ny = bottom - MIN; vb.y = ny; vb.h = bottom - ny; }
        if (document.getElementById('snap-toggle').checked) {
            vb.x = Math.round(vb.x/10)*10; vb.y = Math.round(vb.y/10)*10;
            vb.w = Math.round(vb.w/10)*10; vb.h = Math.round(vb.h/10)*10;
        }
        applyCanvasVB(vb);
    }

    // Canvas properties panel (built once, lives at top of Properties tab)
    function ensureCanvasPanel() {
        if (document.getElementById('canvas-props')) return;
        const panel = document.getElementById('panel-properties');
        const div = document.createElement('div');
        div.id = 'canvas-props';
        div.className = 'hidden space-y-3 border border-emerald-500/30 bg-emerald-500/5 rounded-xl p-3';
        div.innerHTML = `
            <div class="flex items-center justify-between">
                <span class="text-[10px] uppercase font-bold text-emerald-400 tracking-wider">Canvas / Artboard</span>
                <i class="fa-solid fa-crop-simple text-emerald-400 text-xs"></i>
            </div>
            <div class="flex gap-2">
                <label class="flex-1 text-[11px] text-zinc-400">Width
                    <input id="canvas-w" type="number" min="20" class="mt-1 w-full bg-zinc-950/80 border border-zinc-800 rounded px-2 py-1 text-xs font-mono text-zinc-200 focus:outline-none focus:border-emerald-500">
                </label>
                <label class="flex-1 text-[11px] text-zinc-400">Height
                    <input id="canvas-h" type="number" min="20" class="mt-1 w-full bg-zinc-950/80 border border-zinc-800 rounded px-2 py-1 text-xs font-mono text-zinc-200 focus:outline-none focus:border-emerald-500">
                </label>
            </div>
            <p class="text-[10px] text-zinc-500 leading-relaxed">Resizing the artboard crops or extends the canvas. Your layers keep their exact position and size.</p>`;
        panel.insertBefore(div, panel.firstChild);
        const wI = div.querySelector('#canvas-w'), hI = div.querySelector('#canvas-h');
        const commit = () => { const vb = getCanvasVB(); if (!vb) return; HistoryManager.record(); vb.w = Math.max(20, parseFloat(wI.value) || vb.w); vb.h = Math.max(20, parseFloat(hI.value) || vb.h); applyCanvasVB(vb); };
        wI.addEventListener('change', commit);
        hI.addEventListener('change', commit);
    }
    function showCanvasPanel() {
        ensureCanvasPanel();
        selectionPlaceholder.classList.add('hidden');
        propertiesCard.classList.add('hidden');
        document.getElementById('canvas-props').classList.remove('hidden');
        updateCanvasReadout();
    }
    function hideCanvasPanel() {
        const p = document.getElementById('canvas-props');
        if (p) p.classList.add('hidden');
        if (!selectedPath) selectionPlaceholder.classList.remove('hidden');
    }
    function updateCanvasReadout() {
        const vb = getCanvasVB(); if (!vb) return;
        const wI = document.getElementById('canvas-w'), hI = document.getElementById('canvas-h');
        if (wI && document.activeElement !== wI) wI.value = Math.round(vb.w);
        if (hI && document.activeElement !== hI) hI.value = Math.round(vb.h);
    }

    // =============================================================
    //  MULTI-SELECTION  (marquee + group move)
    // =============================================================
    function selectMultiple(els) {
        if (canvasSelected) clearCanvasSelection();
        clearSelection();
        if (!els.length) return;
        if (els.length === 1) { selectElement(els[0]); return; }
        selection = els.slice();
        selection.forEach(el => { markSelected(el); highlightLayer(el.id, true); });
        selectedPath = null; selectedHandle = null;
        selectionPlaceholder.classList.add('hidden');
        propertiesCard.classList.add('hidden');
        showMultiPanel(selection.length);
        drawMultiSelection();
    }

    // Shift-click: add the shape to the selection, or remove it if already selected
    function toggleInSelection(el) {
        const current = selection.slice();
        const idx = current.indexOf(el);
        if (idx >= 0) current.splice(idx, 1); else current.push(el);
        if (current.length === 0) clearSelection();
        else if (current.length === 1) selectElement(current[0]);
        else selectMultiple(current);
    }

    function drawMultiSelection() {
        clearHandlesOverlay();
        handlesOverlay.style.setProperty('--vk', 1 / zoomLevel);
        if (selection.length < 2) return;

        // Per-element dashed outlines (so each selected shape keeps its real stroke visible)
        const frag = document.createDocumentFragment();
        const S = svgMatrices();
        const march = selection.length <= MARCH_MAX;
        selection.forEach(el => {
            const o = buildOutlineShape(el, march);
            if (!o) return;
            const g = createNS('g');
            const place = overlayPlacement(el, S);
            const tf = overlayTransform(place.parentTf, el); if (tf) g.setAttribute('transform', tf);
            if (place.vs !== 1) g.style.setProperty('--vk', place.vs / zoomLevel);
            g.appendChild(o);
            frag.appendChild(g);
            multiOutlines.push({ el, g, parentTf: place.parentTf, vs: place.vs });
        });
        handlesOverlay.appendChild(frag);

        let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity;
        selection.forEach(el => { const cr = el.getBoundingClientRect(); l = Math.min(l, cr.left); t = Math.min(t, cr.top); r = Math.max(r, cr.right); b = Math.max(b, cr.bottom); });
        if (!isFinite(l)) return;
        const p1 = clientToSvgUser(l, t), p2 = clientToSvgUser(r, b);
        const rect = createNS('rect');
        rect.setAttribute('x', Math.min(p1.x, p2.x)); rect.setAttribute('y', Math.min(p1.y, p2.y));
        rect.setAttribute('width', Math.abs(p2.x - p1.x)); rect.setAttribute('height', Math.abs(p2.y - p1.y));
        rect.setAttribute('class', 'multi-frame');
        handlesOverlay.appendChild(rect);
        multiFrame = { el: rect, x: Math.min(p1.x, p2.x), y: Math.min(p1.y, p2.y) };
    }
    // The selected shapes all moved by (dx,dy) since the overlay was drawn: carry the outlines
    // and the frame along instead of rebuilding every one of them on each mouse step.
    function shiftMultiSelection(dx, dy) {
        if (!multiFrame || !multiOutlines.length) { drawMultiSelection(); return; }
        for (const o of multiOutlines) o.g.setAttribute('transform', overlayTransform(o.parentTf, o.el));
        multiFrame.el.setAttribute('x', multiFrame.x + dx); multiFrame.el.setAttribute('y', multiFrame.y + dy);
    }

    function ensureMultiPanel() {
        if (document.getElementById('multi-props')) return;
        const panel = document.getElementById('panel-properties');
        const div = document.createElement('div');
        div.id = 'multi-props';
        div.className = 'hidden space-y-3 border border-cyan-500/30 bg-cyan-500/5 rounded-xl p-3';
        div.innerHTML = `
            <div class="flex items-center justify-between">
                <span class="text-[10px] uppercase font-bold text-cyan-400 tracking-wider">Multi-Selection</span>
                <i class="fa-solid fa-object-group text-cyan-400 text-xs"></i>
            </div>
            <p id="multi-count" class="text-xs text-zinc-300 font-medium">0 layers selected</p>
            <p class="text-[10px] text-zinc-500 leading-relaxed">Drag any selected shape to move them together. Arrow keys nudge the group; Delete removes them all.</p>
            <div class="flex gap-2 items-center">
                <label class="flex-1 text-[11px] text-zinc-400 flex items-center gap-1.5">Fill all
                    <input id="multi-fill" type="color" class="w-9 h-7 rounded border border-zinc-700 bg-transparent cursor-pointer">
                </label>
                <button id="multi-delete" class="px-2 py-1.5 bg-red-500/10 hover:bg-red-500/20 text-red-400 text-[11px] rounded-lg border border-red-500/20 flex items-center gap-1.5"><i class="fa-solid fa-trash"></i> Delete all</button>
            </div>`;
        panel.insertBefore(div, panel.firstChild);
        div.querySelector('#multi-fill').addEventListener('input', (e) => { if (!selection.length) return; HistoryManager.beginLive(); selection.forEach(el => el.setAttribute('fill', e.target.value)); syncCanvasDataUI(); drawMultiSelection(); showToast('Filled selected layers'); });
        div.querySelector('#multi-fill').addEventListener('change', () => HistoryManager.commitLive());   // one undo step per picker session
        div.querySelector('#multi-delete').addEventListener('click', () => { if (!selection.length) return; HistoryManager.record(); const n = selection.length; selection.forEach(el => el.remove()); clearSelection(); syncCanvasDataUI(); showToast(`Deleted ${n} layers`); });
    }
    function showMultiPanel(n) {
        ensureMultiPanel();
        selectionPlaceholder.classList.add('hidden');
        propertiesCard.classList.add('hidden');
        const d = document.getElementById('multi-props');
        d.classList.remove('hidden');
        document.getElementById('multi-count').innerText = `${n} layers selected`;
    }
    function hideMultiPanel() { const d = document.getElementById('multi-props'); if (d) d.classList.add('hidden'); }

    // Marquee rubber-band
    function createMarqueeBox() {
        removeMarqueeBox();
        marqueeBox = document.createElement('div');
        marqueeBox.className = 'absolute border border-cyan-400 bg-cyan-400/10 pointer-events-none z-30';
        document.getElementById('viewport-area').appendChild(marqueeBox);
    }
    function updateMarqueeBox(x1, y1, x2, y2) {
        marqueeLast = { x: x2, y: y2 };
        const vp = document.getElementById('viewport-area').getBoundingClientRect();
        if (marqueeBox) {
            marqueeBox.style.left = (Math.min(x1, x2) - vp.left) + 'px';
            marqueeBox.style.top = (Math.min(y1, y2) - vp.top) + 'px';
            marqueeBox.style.width = Math.abs(x2 - x1) + 'px';
            marqueeBox.style.height = Math.abs(y2 - y1) + 'px';
        }
    }
    function removeMarqueeBox() { if (marqueeBox) { marqueeBox.remove(); marqueeBox = null; } }
    function finalizeMarquee() {
        const x1 = marqueeOrigin.x, y1 = marqueeOrigin.y, x2 = marqueeLast.x, y2 = marqueeLast.y;
        const box = { left: Math.min(x1, x2), top: Math.min(y1, y2), right: Math.max(x1, x2), bottom: Math.max(y1, y2) };
        removeMarqueeBox();
        didMarquee = true;
        const svg = getSvg(); if (!svg) return;
        const svgRect = svg.createSVGRect();
        const pt1 = svg.createSVGPoint(); pt1.x = box.left; pt1.y = box.top;
        const pt2 = svg.createSVGPoint(); pt2.x = box.right; pt2.y = box.bottom;
        const ctm = svg.getScreenCTM().inverse();
        const sp1 = pt1.matrixTransform(ctm), sp2 = pt2.matrixTransform(ctm);
        svgRect.x = Math.min(sp1.x, sp2.x); svgRect.y = Math.min(sp1.y, sp2.y);
        svgRect.width = Math.abs(sp2.x - sp1.x); svgRect.height = Math.abs(sp2.y - sp1.y);
        // ONE query for everything the rectangle touches. (Asking per element with
        // checkIntersection re-ran the hit test once per shape and froze large drawings.)
        let hits = null;
        if (typeof svg.getIntersectionList === 'function') {
            try { hits = [...svg.getIntersectionList(svgRect, null)].filter(el => isLayerShape(el) && el.style.display !== 'none'); } catch (_) { hits = null; }
        }
        if (!hits) {   // browsers without getIntersectionList (Firefox): bounding-box overlap
            hits = layerShapes(svg).filter(el => {
                if (el.style.display === 'none') return false;
                const r = el.getBoundingClientRect();
                return !(r.right < box.left || r.left > box.right || r.bottom < box.top || r.top > box.bottom);
            });
        }
        if (!hits.length) { clearSelection(); showToast('Nothing selected'); return; }
        selectMultiple(hits);
        showToast(`${hits.length} layer${hits.length > 1 ? 's' : ''} selected`);
    }

    // Arrow keys move by `amt` units on the artboard (whatever space the shape itself lives in).
    function nudgeDelta(key, amt) {
        return { x: key === 'ArrowLeft' ? -amt : key === 'ArrowRight' ? amt : 0, y: key === 'ArrowUp' ? -amt : key === 'ArrowDown' ? amt : 0 };
    }
    function nudgeSelection(key, amt) {
        const d = nudgeDelta(key, amt);
        selection.forEach(el => moveByUser(el, d.x, d.y));
        drawMultiSelection(); syncCanvasDataUI();
    }

    // Uniformly scale the current selection by `factor` (Alt + wheel).
    // Single element scales about its own center; a group scales about the group's center.
    function scaleSelection(factor) {
        const els = selection.length ? selection.slice() : (selectedPath ? [selectedPath] : []);
        if (!els.length) return;
        const clampScale = (v) => Math.max(0.05, Math.min(50, v));

        HistoryManager.beginLive();   // coalesce a burst of wheel ticks into one undo step

        // Keep outlines a constant thickness — the stroke must not scale with the shape
        els.forEach(el => el.setAttribute('vector-effect', 'non-scaling-stroke'));

        if (els.length === 1) {
            setTransformState(els[0], { sc: clampScale(getTransformState(els[0]).sc * factor) });
        } else {
            // group center in svg-user space (union of the rendered boxes)
            let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity;
            els.forEach(el => {
                const cr = el.getBoundingClientRect();
                const p1 = clientToSvgUser(cr.left, cr.top), p2 = clientToSvgUser(cr.right, cr.bottom);
                l = Math.min(l, p1.x, p2.x); t = Math.min(t, p1.y, p2.y);
                r = Math.max(r, p1.x, p2.x); b = Math.max(b, p1.y, p2.y);
            });
            const Gx = (l + r) / 2, Gy = (t + b) / 2;
            els.forEach(el => {
                // Scale the shape about its own centre (which stays put), then carry that
                // centre away from / towards the group's centre by the same factor.
                setTransformState(el, { sc: clampScale(getTransformState(el).sc * factor) });
                let bb; try { bb = el.getBBox(); } catch (_) { return; }
                const c = localToSvgUser(el, bb.x + bb.width/2, bb.y + bb.height/2);
                moveByUser(el, (factor - 1) * (c.x - Gx), (factor - 1) * (c.y - Gy));
            });
        }

        coordDecimalsCacheReset();
        clearTimeout(scaleSelection._t);
        scaleSelection._t = setTimeout(() => HistoryManager.commitLive(), 400);

        if (selectedPath) { buildHandles(selectedPath); drawHandles(); syncLiveCode(); }
        else drawMultiSelection();
        syncCanvasDataUI();
    }

    function deleteSelectedElement() {
        if (!selectedPath) return;
        const id = selectedPath.id;
        selectedPath.remove();
        selectedPath = null; selectedHandle = null;
        clearHandlesOverlay();
        syncCanvasDataUI();
        syncLiveCode();                         // clear the Raw Code panel (nothing selected now)
        selectionPlaceholder.classList.remove('hidden');
        propertiesCard.classList.add('hidden');
        showToast('Element deleted');
    }

    // =============================================================
    //  HANDLE MODEL
    // =============================================================
    function clearHandlesOverlay() {
        handlesOverlay.replaceChildren();
        overlayGroup = null; outlineDom = null;
        anchorDoms = []; controlDoms = []; arcDoms = []; lineRecs = [];
        overlaySig = ''; selectedAnchorDom = null; handleCull = null;
        multiOutlines = []; multiFrame = null;
        snapHighlightEl = null;
    }

    function buildHandles(el) {
        activeHandles = []; activeControls = []; activeArcHandles = []; activeCommands = [];
        if (!el) return;

        if (el.tagName === 'path') {
            // Read-only: selecting a path must never rewrite it. The file's own `d` (relative
            // commands, full precision) stays untouched until a real edit serialises it.
            activeCommands = toAbsolute(parsePath(el.getAttribute('d') || ''));

            // "Lands back on the start" tolerance: half a unit on an ordinary canvas, scaled down
            // with the drawing's precision so a 1-unit-wide drawing isn't all "the same point".
            const sameNodeTol = 50 * Math.pow(10, -coordDecimals(el));
            let subStartHandle = null, subStartPt = null;   // current subpath's M node
            for (let ci = 0; ci < activeCommands.length; ci++) {
                const c = activeCommands[ci];
                if (c.type === 'Z') continue;
                const s = anchorSlot(c);
                const ax = c.args[s[0]], ay = c.args[s[1]];
                const nextIsZ = ci + 1 < activeCommands.length && activeCommands[ci + 1].type === 'Z';
                // A closing segment whose endpoint lands back on the subpath start is the
                // SAME node as the M — merge it in (shared closing node, no duplicate anchor).
                if (c.type !== 'M' && nextIsZ && subStartHandle &&
                    Math.abs(ax - subStartPt.x) < sameNodeTol && Math.abs(ay - subStartPt.y) < sameNodeTol) {
                    (subStartHandle.mirrors = subStartHandle.mirrors || []).push({ cmdIdx: ci, xi: s[0], yi: s[1] });
                    const incc = incomingControlSlot(c);
                    if (incc) subStartHandle.links.push({ cmdIdx: ci, xi: incc[0], yi: incc[1] });
                    continue;
                }
                const h = { x: ax, y: ay, cmdIdx: ci, anchorSlot: s, links: [] };
                const inc = incomingControlSlot(c);
                if (inc) h.links.push({ cmdIdx: ci, xi: inc[0], yi: inc[1] });
                activeHandles.push(h);
                if (c.type === 'M') { subStartHandle = h; subStartPt = { x: ax, y: ay }; }
            }
            // link outgoing control (cp1 of C) to the previous anchor handle
            for (let ci = 0; ci < activeCommands.length; ci++) {
                const out = outgoingControlSlot(activeCommands[ci]);
                if (!out) continue;
                let prev = null;
                for (let k = activeHandles.length - 1; k >= 0; k--) { if (activeHandles[k].cmdIdx < ci) { prev = activeHandles[k]; break; } }
                if (prev) prev.links.push({ cmdIdx: ci, xi: out[0], yi: out[1] });
            }
            // collect control-point handles for node mode display.
            // Curves (C/S/Q) expose their real control points; straight L segments get
            // two *virtual* control dots at the 1/3 and 2/3 marks — dragging one turns
            // that line into a cubic Bézier (see moveControl).
            let px = 0, py = 0, psx = 0, psy = 0;   // running pen position (segment starts here)
            for (let ci = 0; ci < activeCommands.length; ci++) {
                const c = activeCommands[ci];
                const startX = px, startY = py;
                if (c.type === 'C' || c.type === 'S' || c.type === 'Q') {
                    controlSlots(c).forEach(slot => activeControls.push({ x: c.args[slot[0]], y: c.args[slot[1]], cmdIdx: ci, xi: slot[0], yi: slot[1] }));
                } else if (c.type === 'L') {
                    const bx = c.args[0], by = c.args[1];
                    activeControls.push({ x: startX + (bx - startX)/3, y: startY + (by - startY)/3, cmdIdx: ci, virtual: true, slot: [0,1], ax: startX, ay: startY });
                    activeControls.push({ x: startX + 2*(bx - startX)/3, y: startY + 2*(by - startY)/3, cmdIdx: ci, virtual: true, slot: [2,3], ax: startX, ay: startY });
                } else if (c.type === 'A') {
                    // arcs stay arcs — a single radius handle at the arc's midpoint
                    const mid = arcMidpoint(startX, startY, c);
                    if (mid) activeArcHandles.push({ cmdIdx: ci, x: mid.x, y: mid.y, sx: startX, sy: startY });
                } else if (c.type === 'Z') {
                    // the implicit straight closing edge (last point → subpath start) gets virtual handles too
                    const ex = psx, ey = psy;
                    if (Math.hypot(ex - startX, ey - startY) > 1e-6) {
                        activeControls.push({ x: startX + (ex - startX)/3, y: startY + (ey - startY)/3, cmdIdx: ci, virtual: true, closeSeg: true, slot: [0,1], ax: startX, ay: startY, bx: ex, by: ey });
                        activeControls.push({ x: startX + 2*(ex - startX)/3, y: startY + 2*(ey - startY)/3, cmdIdx: ci, virtual: true, closeSeg: true, slot: [2,3], ax: startX, ay: startY, bx: ex, by: ey });
                    }
                }
                if (c.type === 'M') { px = c.args[0]; py = c.args[1]; psx = px; psy = py; }
                else if (c.type === 'Z') { px = psx; py = psy; }
                else { const a = anchorOf(c); px = a.x; py = a.y; }
            }
        } else if (el.tagName === 'circle') {
            const cx = +el.getAttribute('cx')||0, cy = +el.getAttribute('cy')||0, r = +el.getAttribute('r')||0;
            activeHandles.push({ x: cx, y: cy, type: 'c-center' });
            activeHandles.push({ x: cx + r, y: cy, type: 'c-r' });
        } else if (el.tagName === 'ellipse') {
            const cx = +el.getAttribute('cx')||0, cy = +el.getAttribute('cy')||0, rx = +el.getAttribute('rx')||0, ry = +el.getAttribute('ry')||0;
            activeHandles.push({ x: cx, y: cy, type: 'e-center' });
            activeHandles.push({ x: cx + rx, y: cy, type: 'e-rx' });
            activeHandles.push({ x: cx, y: cy + ry, type: 'e-ry' });
        } else if (el.tagName === 'rect') {
            const x = +el.getAttribute('x')||0, y = +el.getAttribute('y')||0, w = +el.getAttribute('width')||0, h = +el.getAttribute('height')||0;
            activeHandles.push({ x: x, y: y, type: 'r-tl' });
            activeHandles.push({ x: x + w, y: y + h, type: 'r-br' });
        } else if (el.tagName === 'line') {
            activeHandles.push({ x: +el.getAttribute('x1')||0, y: +el.getAttribute('y1')||0, type: 'l-p1' });
            activeHandles.push({ x: +el.getAttribute('x2')||0, y: +el.getAttribute('y2')||0, type: 'l-p2' });
        }
    }

    // Selections up to this size get marching-ant outlines; bigger ones stay still, because
    // every animated outline is restyled on each step (1,230 of them cost ~2.4 s per 3 s).
    const MARCH_MAX = 12;

    // A dashed copy of a shape's geometry, drawn on the overlay so the element's
    // real stroke stays fully visible while it's selected.
    function buildOutlineShape(el, march) {
        let o;
        switch (el.tagName) {
            case 'path':    o = createNS('path');    o.setAttribute('d', el.getAttribute('d') || ''); break;
            case 'rect':    o = createNS('rect');    ['x','y','width','height','rx','ry'].forEach(a => { if (el.hasAttribute(a)) o.setAttribute(a, el.getAttribute(a)); }); break;
            case 'circle':  o = createNS('circle');  ['cx','cy','r'].forEach(a => o.setAttribute(a, el.getAttribute(a) || 0)); break;
            case 'ellipse': o = createNS('ellipse'); ['cx','cy','rx','ry'].forEach(a => o.setAttribute(a, el.getAttribute(a) || 0)); break;
            case 'line':    o = createNS('line');    ['x1','y1','x2','y2'].forEach(a => o.setAttribute(a, el.getAttribute(a) || 0)); break;
            default: return null;
        }
        o.setAttribute('class', march ? 'selection-outline marching' : 'selection-outline');
        return o;
    }

    // Structural fingerprint of what drawHandles drew. If this changes between frames
    // (e.g. a virtual control promotes an L to a C, adding lines), we must do a full
    // rebuild instead of an in-place position update.
    function handleSignature() {
        let links = 0;
        for (const h of activeHandles) links += h.links ? h.links.length : 0;
        return activeHandles.length + '|' + activeControls.length + '|' + activeArcHandles.length + '|' +
               links + '|' + (currentMode === 'node' ? 'n' : 's') + '|' +
               (selectedPath ? selectedPath.tagName : '') + '|' + (selectedSegment ? 's' : '');
    }

    // A path with thousands of nodes gets handles only for the part of it that is on screen
    // (plus a screen's width around it), so editing a detail of a huge path costs what the
    // detail costs. Smaller shapes always get every handle. The area is in the shape's own
    // coordinates; updateViewportScale redraws once the view leaves it.
    const HANDLE_CULL_MIN = 600;
    let handleCull = null;                  // { x0, y0, x1, y1 } the handles were built for, or null = all of them
    function handleViewRect(pad) {
        const M = selectedPath && elMatrices(selectedPath);
        if (!M) return null;
        const vp = document.getElementById('viewport-area').getBoundingClientRect();
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const [sx, sy] of [[vp.left, vp.top], [vp.right, vp.top], [vp.left, vp.bottom], [vp.right, vp.bottom]]) {
            const p = applyMatrix(M.inv, sx, sy);
            x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y);
        }
        if (!isFinite(x0 + y0 + x1 + y1)) return null;   // degenerate transform: no culling
        const px = (x1 - x0) * pad, py = (y1 - y0) * pad;
        return { x0: x0 - px, y0: y0 - py, x1: x1 + px, y1: y1 + py };
    }

    function drawHandles() {
        wireHandleOverlay();
        handlesOverlay.style.setProperty('--vk', 1 / zoomLevel);   // 1/zoom → constant-size chrome
        // reset ref bookkeeping (clearHandlesOverlay also does, but we rebuild g fresh here)
        overlayGroup = null; outlineDom = null;
        anchorDoms = []; controlDoms = []; arcDoms = []; lineRecs = [];
        selectedAnchorDom = null; multiOutlines = []; multiFrame = null; snapHighlightEl = null;
        if (!selectedPath) { handlesOverlay.replaceChildren(); overlaySig = ''; handleCull = null; return; }

        // Build the whole overlay in a detached <g>, then attach once (single reflow).
        // Handles carry data-kind/data-idx so a single delegated listener on the overlay
        // dispatches mousedown — far cheaper than a listener per element.
        const g = createNS('g');
        const place = overlayPlacement(selectedPath);
        overlayParentTf = place.parentTf; overlayVs = place.vs;
        const tf = overlayTransform(overlayParentTf, selectedPath);
        if (tf) g.setAttribute('transform', tf);
        if (overlayVs !== 1) g.style.setProperty('--vk', overlayVs / zoomLevel);   // also undo the shape's own scale (see vs.css)
        overlayGroup = g;
        handleCull = (activeHandles.length + activeControls.length > HANDLE_CULL_MIN) ? handleViewRect(1) : null;
        const cull = handleCull;
        const shown = (x, y) => !cull || (x >= cull.x0 && x <= cull.x1 && y >= cull.y0 && y <= cull.y1);

        // Dashed selection outline first, so handles/controls render on top of it
        const outline = buildOutlineShape(selectedPath, true);
        if (outline) { g.appendChild(outline); outlineDom = outline; }

        // Handles live in the (CSS-scaled) canvas, so every size is divided by the zoom level
        // to stay a constant few pixels on screen. The stylesheet does that from --vk, so a
        // zoom step restyles the handles instead of rebuilding them; the r attribute written
        // here is only the fallback for engines without CSS geometry properties.
        const k = overlayVs / zoomLevel;

        // Node mode: control-point connector lines + control handles
        if (currentMode === 'node' && selectedPath.tagName === 'path') {
            // highlight a selected segment (double-clicked) beneath everything else
            if (selectedSegment) {
                const mini = segmentMiniPath(selectedSegment.cmdIdx);
                if (mini) { const sp = createNS('path'); sp.setAttribute('d', mini); sp.setAttribute('class', 'segment-selected'); g.appendChild(sp); }
            }
            activeHandles.forEach((a, aIdx) => a.links.forEach(link => {
                if (!shown(a.x, a.y)) return;
                const c = activeCommands[link.cmdIdx];
                const line = createNS('line');
                line.setAttribute('x1', a.x); line.setAttribute('y1', a.y);
                line.setAttribute('x2', c.args[link.xi]); line.setAttribute('y2', c.args[link.yi]);
                line.setAttribute('class', 'control-line');
                g.appendChild(line);
                lineRecs.push({ el: line, aIdx, cmdIdx: link.cmdIdx, xi: link.xi, yi: link.yi });
            }));
            activeControls.forEach((cp, idx) => {
                if (!shown(cp.x, cp.y)) return;
                const c = createNS('circle');
                c.setAttribute('cx', cp.x); c.setAttribute('cy', cp.y); c.setAttribute('r', 3.5 * k);
                c.setAttribute('class', 'control-handle');
                c.setAttribute('data-kind', 'control'); c.setAttribute('data-idx', idx);
                g.appendChild(c);
                controlDoms[idx] = c;
            });
            // Arc radius handles (amber diamonds) — drag to resize the arc, staying circular
            activeArcHandles.forEach((ah, idx) => {
                const s = 4 * k;
                const r = createNS('rect');
                r.setAttribute('x', ah.x - s); r.setAttribute('y', ah.y - s);
                r.setAttribute('width', s * 2); r.setAttribute('height', s * 2);
                r.setAttribute('transform', `rotate(45 ${ah.x} ${ah.y})`);
                r.setAttribute('class', 'arc-handle');
                r.setAttribute('data-kind', 'arc'); r.setAttribute('data-idx', idx);
                g.appendChild(r);
                arcDoms[idx] = r;
            });
        }

        // Anchor / shape handles (always shown when something is selected)
        activeHandles.forEach((h, idx) => {
            const c = createNS('circle');
            const sel = selectedHandle && selectedHandle.kind === 'anchor' && selectedHandle.index === idx;
            if (!sel && !shown(h.x, h.y)) return;
            c.setAttribute('cx', h.x); c.setAttribute('cy', h.y);
            c.setAttribute('r', (sel ? 5 : 4) * k);
            c.setAttribute('class', 'node-handle' + (sel ? ' selected-node' : ''));
            c.setAttribute('data-kind', 'anchor'); c.setAttribute('data-idx', idx);
            g.appendChild(c);
            anchorDoms[idx] = c;
            if (sel) selectedAnchorDom = c;
        });

        handlesOverlay.replaceChildren(g);
        overlaySig = handleSignature();
    }

    // Move existing handle/line/outline elements to match the current geometry model
    // WITHOUT recreating them. Only valid when the structure is unchanged (same signature).
    function updateHandlePositionsInPlace() {
        // Write only what changed: dragging one node of a long path moves a handful of
        // handles, not all of them. (The last value written is remembered on the element.)
        const put = (el, name, v) => { const seen = el._vs || (el._vs = {}); if (seen[name] !== v) { seen[name] = v; el.setAttribute(name, v); } };
        for (let i = 0; i < activeHandles.length; i++) {
            const h = activeHandles[i], el = anchorDoms[i];
            if (el) { put(el, 'cx', h.x); put(el, 'cy', h.y); }
        }
        for (let i = 0; i < activeControls.length; i++) {
            const cp = activeControls[i], el = controlDoms[i];
            if (el) { put(el, 'cx', cp.x); put(el, 'cy', cp.y); }
        }
        for (let i = 0; i < activeArcHandles.length; i++) {
            const ah = activeArcHandles[i], el = arcDoms[i];
            if (el) { const s = 4 * overlayVs / zoomLevel; put(el, 'x', ah.x - s); put(el, 'y', ah.y - s); put(el, 'transform', `rotate(45 ${ah.x} ${ah.y})`); }
        }
        for (const rec of lineRecs) {
            const a = activeHandles[rec.aIdx], c = activeCommands[rec.cmdIdx];
            if (a && c) { put(rec.el, 'x1', a.x); put(rec.el, 'y1', a.y); put(rec.el, 'x2', c.args[rec.xi]); put(rec.el, 'y2', c.args[rec.yi]); }
        }
        if (outlineDom && selectedPath && selectedPath.tagName === 'path') {
            outlineDom.setAttribute('d', selectedPath.getAttribute('d') || '');
        }
    }
    // Show which anchor is the selected node. When the overlay already shows this shape's
    // handles, only the two circles involved are restyled (no rebuild of thousands of handles).
    function showSelectedAnchor() {
        if (!overlayGroup || !selectedPath || handleSignature() !== overlaySig) { drawHandles(); return; }
        const idx = (selectedHandle && selectedHandle.kind === 'anchor') ? selectedHandle.index : -1;
        const next = idx >= 0 ? (anchorDoms[idx] || null) : null;
        if (selectedAnchorDom && selectedAnchorDom !== next) {
            selectedAnchorDom.classList.remove('selected-node'); selectedAnchorDom.setAttribute('r', 4 * overlayVs / zoomLevel);
        }
        if (next) { next.classList.add('selected-node'); next.setAttribute('r', 5 * overlayVs / zoomLevel); }
        selectedAnchorDom = next;
    }

    // One delegated mousedown listener for the whole handle overlay (handles carry
    // data-kind/data-idx). Wired once.
    let handleOverlayWired = false;
    function wireHandleOverlay() {
        if (handleOverlayWired) return; handleOverlayWired = true;
        handlesOverlay.addEventListener('mousedown', (e) => {
            const t = e.target;
            const kind = t && t.getAttribute && t.getAttribute('data-kind');
            if (!kind) return;
            const idx = +t.getAttribute('data-idx');
            if (kind === 'anchor') startAnchorDrag(idx, e);
            else if (kind === 'control') startControlDrag(idx, e);
            else if (kind === 'arc') startArcRadiusDrag(idx, e);
        });
    }

    // ---------- drag start ----------
    // A press only becomes a drag once the pointer has travelled DRAG_THRESHOLD px. Until
    // then nothing moves, and a release is a plain click: no move, no snap, no weld, no undo step.
    const DRAG_THRESHOLD = 3;
    let dragOrigin = null, dragMoved = false;
    let dragSnap = null;                    // the dragged shapes' snap nodes as the drag began (see dragSnapMembers)
    let snapRaf = 0;                        // pending frame for a throttled live snap search
    function armDrag(e) { dragOrigin = { x: e.clientX, y: e.clientY }; dragMoved = false; dragSnap = null; holdCTMs(); }
    // Snap nodes of the shapes being moved, read ONCE, before the first step of the drag
    // changes anything. A move only translates them, so each step offsets these by the drag
    // distance instead of re-parsing every dragged path.
    function dragSnapMembers(els) {
        if (!dragSnap) { dragSnap = { nodes: [], exclude: els.length === 1 ? els[0] : new Set(els) }; els.forEach(el => { for (const n of elementSnapNodes(el)) dragSnap.nodes.push(n); }); }
        return dragSnap;
    }
    // Live snap highlight for a shape/group drag. A big selection has thousands of nodes to
    // match, so its search runs at most once a frame; the release always searches exactly.
    function liveDragSnap(dx, dy) {
        if (!dragSnap) return;
        const run = () => { snapRaf = 0; if (!dragSnap) return; const pair = findDragSnapPair(dragSnap.nodes, dragSnap.dx, dragSnap.dy, dragSnap.exclude); showSnapHighlight(pair && pair.target); };
        dragSnap.dx = dx; dragSnap.dy = dy;
        if (dragSnap.nodes.length <= 2000) run();
        else if (!snapRaf) snapRaf = requestAnimationFrame(run);
    }
    function dragHasMoved(e) {
        if (dragMoved) return true;
        if (!dragOrigin || Math.hypot(e.clientX - dragOrigin.x, e.clientY - dragOrigin.y) <= DRAG_THRESHOLD) return false;
        return (dragMoved = true);
    }

    function startAnchorDrag(idx, e) {
        e.stopPropagation();
        armDrag(e);
        hideModeNotice();
        didShapeInteract = true;
        dragMode = 'anchor'; dragIndex = idx;
        selectedHandle = { kind: 'anchor', index: idx };
        clearSegmentSelection();                         // node & segment selection are mutually exclusive
        refreshSnapTargets();                            // snap/weld targets reflect current geometry
        HistoryManager.begin(true);
        showSelectedAnchor();
    }
    function startControlDrag(idx, e) {
        e.stopPropagation();
        armDrag(e);
        hideModeNotice();
        didShapeInteract = true;
        dragMode = 'control'; dragIndex = idx;
        HistoryManager.begin(true);
    }
    function startArcRadiusDrag(idx, e) {
        e.stopPropagation();
        armDrag(e);
        hideModeNotice();
        didShapeInteract = true;
        dragMode = 'arc-radius'; dragIndex = idx;
        HistoryManager.begin(true);
    }

    // ---------- drag move ----------
    function moveAnchor(idx, local) {
        const h = activeHandles[idx];
        if (selectedPath.tagName === 'path') {
            const c = activeCommands[h.cmdIdx];
            const dx = local.x - c.args[h.anchorSlot[0]];
            const dy = local.y - c.args[h.anchorSlot[1]];
            c.args[h.anchorSlot[0]] = local.x;
            c.args[h.anchorSlot[1]] = local.y;
            // shared closing node: mirrored endpoints must equal the anchor exactly
            if (h.mirrors) h.mirrors.forEach(m => { const mc = activeCommands[m.cmdIdx]; mc.args[m.xi] = local.x; mc.args[m.yi] = local.y; });
            h.links.forEach(link => {
                const lc = activeCommands[link.cmdIdx];
                lc.args[link.xi] += dx; lc.args[link.yi] += dy;
            });
            selectedPath.setAttribute('d', serializePath(activeCommands, selectedPath));
        } else {
            applyShapeHandle(h.type, local);
        }
    }
    function moveControl(idx, local) {
        const cp = activeControls[idx];
        const c = activeCommands[cp.cmdIdx];
        if (cp.virtual && cp.closeSeg && c.type === 'Z') {
            // first drag of the closing edge's virtual handle → insert a cubic Bézier before the Z
            const ax = cp.ax, ay = cp.ay, bx = cp.bx, by = cp.by;
            const cc = { type: 'C', args: [ax + (bx - ax)/3, ay + (by - ay)/3, ax + 2*(bx - ax)/3, ay + 2*(by - ay)/3, bx, by] };
            cc.args[cp.slot[0]] = local.x; cc.args[cp.slot[1]] = local.y;
            activeCommands.splice(cp.cmdIdx, 0, cc);   // before the Z
        } else if (cp.virtual && c.type === 'L') {
            // first drag of a straight segment's virtual handle → promote it to a cubic Bézier
            const ax = cp.ax, ay = cp.ay, bx = c.args[0], by = c.args[1];
            c.type = 'C';
            c.args = [ax + (bx - ax)/3, ay + (by - ay)/3, ax + 2*(bx - ax)/3, ay + 2*(by - ay)/3, bx, by];
            c.args[cp.slot[0]] = local.x; c.args[cp.slot[1]] = local.y;
        } else {
            c.args[cp.xi] = local.x; c.args[cp.yi] = local.y;
        }
        selectedPath.setAttribute('d', serializePath(activeCommands, selectedPath));
    }
    // Resize an arc by dragging its midpoint handle — keeps it a circular arc through its endpoints
    function moveArcRadius(idx, local) {
        const h = activeArcHandles[idx];
        const c = activeCommands[h.cmdIdx];
        const sx = h.sx, sy = h.sy, ex = c.args[5], ey = c.args[6];
        const mx = (sx + ex) / 2, my = (sy + ey) / 2;
        const cvx = ex - sx, cvy = ey - sy;
        const clen = Math.hypot(cvx, cvy);
        if (clen < 1e-6) return;
        const a = clen / 2;
        const nx = -cvy / clen, ny = cvx / clen;                 // unit chord normal
        const hSigned = (local.x - mx) * nx + (local.y - my) * ny;
        const side = hSigned >= 0 ? 1 : -1;
        const hh = Math.max(1, Math.abs(hSigned));               // sagitta (avoid 0 → infinite radius)
        const rNew = (a * a + hh * hh) / (2 * hh);               // radius of a circular arc through S,E with this bulge
        c.args[0] = rNew; c.args[1] = rNew;                      // stay circular
        c.args[2] = 0;                                           // rotation irrelevant for a circle
        c.args[3] = hh > a ? 1 : 0;                              // large-arc flag (major arc past the semicircle)
        const bulgeSide = (sw) => {                              // which side of the chord does this flag combo bulge?
            const info = arcCenterParams(sx, sy, rNew, rNew, 0, c.args[3], sw, ex, ey);
            if (!info) return 0;
            const th = info.theta1 + info.dTheta / 2;
            const px = info.cx + Math.cos(th) * info.rx, py = info.cy + Math.sin(th) * info.ry;
            return Math.sign((px - mx) * nx + (py - my) * ny);
        };
        c.args[4] = bulgeSide(1) === side ? 1 : 0;               // pick sweep so the bulge follows the cursor
        selectedPath.setAttribute('d', serializePath(activeCommands, selectedPath));
    }
    function applyShapeHandle(type, local) {
        const el = selectedPath;
        const cx = +el.getAttribute('cx')||0, cy = +el.getAttribute('cy')||0;
        switch (type) {
            case 'c-center': el.setAttribute('cx', local.x); el.setAttribute('cy', local.y); break;
            case 'c-r': el.setAttribute('r', Math.max(1, Math.round(Math.hypot(local.x - cx, local.y - cy)))); break;
            case 'e-center': el.setAttribute('cx', local.x); el.setAttribute('cy', local.y); break;
            case 'e-rx': el.setAttribute('rx', Math.max(1, Math.abs(local.x - cx))); break;
            case 'e-ry': el.setAttribute('ry', Math.max(1, Math.abs(local.y - cy))); break;
            case 'r-tl': {
                const bx = (+el.getAttribute('x')||0) + (+el.getAttribute('width')||0);
                const by = (+el.getAttribute('y')||0) + (+el.getAttribute('height')||0);
                const nx = Math.min(local.x, bx - 1), ny = Math.min(local.y, by - 1);
                el.setAttribute('x', nx); el.setAttribute('y', ny);
                el.setAttribute('width', bx - nx); el.setAttribute('height', by - ny); break;
            }
            case 'r-br': {
                const ax = +el.getAttribute('x')||0, ay = +el.getAttribute('y')||0;
                el.setAttribute('width', Math.max(1, local.x - ax));
                el.setAttribute('height', Math.max(1, local.y - ay)); break;
            }
            case 'l-p1': el.setAttribute('x1', roundCoord(local.x)); el.setAttribute('y1', roundCoord(local.y)); break;
            case 'l-p2': el.setAttribute('x2', roundCoord(local.x)); el.setAttribute('y2', roundCoord(local.y)); break;
        }
    }

    // ---------- node deletion (keeps the layer, stitches neighbours) ----------
    // Drop subpaths that have no drawable segment (a lone `M`, i.e. an orphan point) — these
    // are invisible degenerate leftovers after deleting the last segment/node of a subpath.
    function pruneLoneSubpaths(cmds) {
        const out = [];
        for (let i = 0; i < cmds.length; i++) {
            if (cmds[i].type !== 'M') { out.push(cmds[i]); continue; }
            let j = i + 1, hasDrawable = false;
            while (j < cmds.length && cmds[j].type !== 'M') { if (cmds[j].type !== 'Z') hasDrawable = true; j++; }
            if (hasDrawable) for (let k = i; k < j; k++) out.push(cmds[k]);
            i = j - 1;
        }
        return out;
    }

    function deleteSelectedAnchor() {
        if (!selectedPath || selectedPath.tagName !== 'path' || !selectedHandle) return;
        const h = activeHandles[selectedHandle.index];
        if (!h) return;
        const anchorCount = activeCommands.filter(c => c.type !== 'Z').length;
        if (anchorCount <= 2) {   // a path needs 2+ points → deleting one leaves nothing meaningful
            HistoryManager.record();
            selectedHandle = null; clearSegmentSelection();
            deleteSelectedElement();
            return;
        }
        HistoryManager.record();
        const ci = h.cmdIdx;
        const mirror = (activeCommands[ci].type === 'M' && h.mirrors && h.mirrors.length) ? h.mirrors[0].cmdIdx : -1;
        if (mirror > ci) {
            // The start node of a closed subpath whose last segment returns to it: the node is
            // BOTH the M and that closing segment's endpoint. Removing it follows the same rule
            // as any other node — its incoming segment goes, its outgoing one now leaves from the
            // previous node. Here the incoming segment is the closing one, and the previous node
            // (the anchor before it) becomes the new start; Z still closes the loop.
            const prevIdx = mirror - 1;
            if (prevIdx <= ci + 1) {
                // Only one other node besides the start → nothing but a degenerate sliver remains.
                let end = mirror + 1;
                while (end < activeCommands.length && activeCommands[end].type === 'Z') end++;
                activeCommands.splice(ci, end - ci);
            } else {
                const prev = anchorOf(activeCommands[prevIdx]);
                activeCommands[ci] = { type: 'M', args: [prev.x, prev.y] };
                activeCommands.splice(mirror, 1);
            }
            finishAnchorDelete();
            return;
        }
        if (activeCommands[ci].type === 'M') {
            let ni = ci + 1;
            while (ni < activeCommands.length && activeCommands[ni].type === 'Z') ni++;
            if (ni < activeCommands.length) {
                const a = anchorOf(activeCommands[ni]);
                activeCommands[ni] = { type: 'M', args: [a.x, a.y] };
            }
        }
        activeCommands.splice(ci, 1);
        finishAnchorDelete();
    }
    // Shared tail of deleteSelectedAnchor: tidy, write back, refresh.
    function finishAnchorDelete() {
        // drop a dangling leading Z if any
        while (activeCommands.length && activeCommands[0].type === 'Z') activeCommands.shift();
        const cleaned = pruneLoneSubpaths(activeCommands);
        if (!cleaned.some(c => c.type !== 'M' && c.type !== 'Z')) {   // nothing drawable left
            selectedHandle = null; clearSegmentSelection(); deleteSelectedElement(); return;
        }
        selectedPath.setAttribute('d', serializePath(cleaned, selectedPath));
        selectedHandle = null;
        clearSegmentSelection();
        buildHandles(selectedPath);
        drawHandles();
        syncLiveCode();
        showToast('Node removed — neighbours reconnected');
    }

    // Delete the double-clicked segment. Opening a closed (filled) subpath drops its fill since it
    // no longer encloses an area; deleting an interior segment of an open path splits it in two.
    function deleteSelectedSegment() {
        if (!selectedPath || selectedPath.tagName !== 'path' || !selectedSegment) return;
        const cmds = activeCommands;
        const ci = selectedSegment.cmdIdx;
        if (ci < 0 || ci >= cmds.length || cmds[ci].type === 'M') { clearSegmentSelection(); return; }

        // Locate the subpath containing ci.
        let subStart = 0;
        for (let i = ci; i >= 0; i--) { if (cmds[i].type === 'M') { subStart = i; break; } }
        let subEnd = cmds.length;                          // exclusive
        for (let i = subStart + 1; i < cmds.length; i++) { if (cmds[i].type === 'M') { subEnd = i; break; } }
        const sub = cmds.slice(subStart, subEnd);
        const closed = sub.some(c => c.type === 'Z');
        const mPoint = anchorOf(sub[0]);                   // subpath start (M anchor)

        // Drawable commands of the subpath (exclude M and Z), tagged with their absolute index.
        const drawables = [];
        for (let i = 0; i < sub.length; i++) { if (sub[i].type !== 'M' && sub[i].type !== 'Z') drawables.push({ cmd: sub[i], abs: subStart + i }); }
        if (!drawables.length) { clearSegmentSelection(); return; }

        // Edge cycle: drawables, plus the implicit Z-edge (straight line back to M) when closed.
        const E = drawables.map(d => d.cmd);
        if (closed) E.push({ type: 'L', args: [mPoint.x, mPoint.y] });
        let removedIdx = cmds[ci].type === 'Z' ? E.length - 1 : drawables.findIndex(d => d.abs === ci);
        if (removedIdx < 0) { clearSegmentSelection(); return; }

        HistoryManager.record();
        let newSub;
        if (closed) {
            // Open the loop: start at the removed edge's END vertex, walk the rest cyclically.
            const startV = anchorOf(E[removedIdx]);
            const ordered = [];
            for (let j = 1; j < E.length; j++) ordered.push(E[(removedIdx + j) % E.length]);
            newSub = [{ type: 'M', args: [startV.x, startV.y] }, ...ordered];
        } else {
            // Open path: split around the removed drawable (degenerate M-only halves are dropped).
            const before = drawables.slice(0, removedIdx).map(d => d.cmd);
            const after  = drawables.slice(removedIdx + 1).map(d => d.cmd);
            const pkEnd = anchorOf(drawables[removedIdx].cmd);
            newSub = [];
            if (before.length) newSub.push({ type: 'M', args: [mPoint.x, mPoint.y] }, ...before);
            if (after.length)  newSub.push({ type: 'M', args: [pkEnd.x, pkEnd.y] }, ...after);
        }

        const next = pruneLoneSubpaths(cmds.slice(0, subStart).concat(newSub, cmds.slice(subEnd)));
        if (!next.some(c => c.type !== 'M' && c.type !== 'Z')) {   // nothing left to draw → drop the element
            selectedSegment = null;
            deleteSelectedElement();
            return;
        }
        selectedPath.setAttribute('d', serializePath(next, selectedPath));
        if (!next.some(c => c.type === 'Z')) {             // no longer enclosed → drop fill; recolor stroke
            const prevFill = selectedPath.getAttribute('fill');
            selectedPath.setAttribute('fill', 'none');
            // Take the former fill colour as the stroke so the opened line stays visible
            // (a filled shape's stroke is usually white and would vanish on the canvas).
            if (prevFill && prevFill !== 'none') {
                selectedPath.setAttribute('stroke', prevFill);
                if (!selectedPath.getAttribute('stroke-width')) selectedPath.setAttribute('stroke-width', '2');
            } else {
                const stroke = selectedPath.getAttribute('stroke');
                if (!stroke || stroke === 'none') { selectedPath.setAttribute('stroke', '#10b981'); selectedPath.setAttribute('stroke-width', selectedPath.getAttribute('stroke-width') || '2'); }
            }
            selectedPath.setAttribute('stroke-linecap', 'round');
            selectedPath.setAttribute('stroke-linejoin', 'round');
        }
        selectedHandle = null;
        clearSegmentSelection();
        buildHandles(selectedPath);
        drawHandles();
        syncLiveCode();
        syncCanvasDataUI();
        refreshSnapTargets();
        showToast('Segment deleted');
    }

    // ---------- node insertion (double-click a straight segment) ----------
    const INSERT_TOLERANCE = 6;    // screen px: how close the click must be to a line
    const INSERT_AMBIGUITY = 2.5;  // screen px: if 2 lines are this close together, refuse (ambiguous)

    // Closest point on segment A→B to P, plus the parametric position t and distance
    function projectOnSegment(px, py, ax, ay, bx, by) {
        const dx = bx - ax, dy = by - ay;
        const len2 = dx * dx + dy * dy;
        let t = len2 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
        t = Math.max(0, Math.min(1, t));
        const x = ax + t * dx, y = ay + t * dy;
        return { x, y, t, dist: Math.hypot(px - x, py - y) };
    }

    // Double-click near a straight (L / closing-Z) segment → split it with a new node.
    // Hit-testing is done in SCREEN space so tolerance is real pixels at any zoom.
    function tryInsertNodeAt(clientX, clientY) {
        const svg = getSvg(); if (!svg) return false;
        const paths = [...svg.querySelectorAll('path')].filter(p => p.style.display !== 'none' && isLayerShape(p));
        const candidates = [];

        for (const path of paths) {
            const m = path.getScreenCTM(); if (!m) continue;
            const toScreen = (lx, ly) => { const pt = svg.createSVGPoint(); pt.x = lx; pt.y = ly; return pt.matrixTransform(m); };
            const cmds = toAbsolute(parsePath(path.getAttribute('d') || ''));
            let x = 0, y = 0, sx = 0, sy = 0;
            for (let i = 0; i < cmds.length; i++) {
                const c = cmds[i];
                if (c.type === 'M') { x = c.args[0]; y = c.args[1]; sx = x; sy = y; continue; }
                let bx, by;
                if (c.type === 'L') { bx = c.args[0]; by = c.args[1]; }
                else if (c.type === 'Z') { bx = sx; by = sy; }
                else { const a = anchorOf(c); x = a.x; y = a.y; continue; }   // curve: skip, just advance
                const A = toScreen(x, y), B = toScreen(bx, by);
                const pr = projectOnSegment(clientX, clientY, A.x, A.y, B.x, B.y);
                if (pr.t > 0.02 && pr.t < 0.98 && pr.dist <= INSERT_TOLERANCE) {
                    candidates.push({ path, idx: i, t: pr.t, dist: pr.dist, ax: x, ay: y, bx, by });
                }
                x = bx; y = by;
            }
        }

        if (!candidates.length) return false;
        candidates.sort((a, b) => a.dist - b.dist);
        // Ambiguous: two different segments both nearly under the cursor → don't guess
        if (candidates.length > 1 && (candidates[1].dist - candidates[0].dist) < INSERT_AMBIGUITY) {
            showToast('Too close to two lines — zoom in to add a node');
            return false;
        }

        const best = candidates[0];
        HistoryManager.record();
        const cmds = toAbsolute(parsePath(best.path.getAttribute('d') || ''));
        const ix = best.ax + best.t * (best.bx - best.ax);
        const iy = best.ay + best.t * (best.by - best.ay);
        const snapped = snapMaybe(ix, iy);
        cmds.splice(best.idx, 0, { type: 'L', args: [snapped.x, snapped.y] });
        best.path.setAttribute('d', serializePath(cmds, best.path));

        selectElement(best.path);
        const newIdx = activeHandles.findIndex(h => h.cmdIdx === best.idx);
        if (newIdx >= 0) selectedHandle = { kind: 'anchor', index: newIdx };
        drawHandles();
        syncLiveCode();
        syncCanvasDataUI();
        showToast('Node added to line');
        return true;
    }

    // ---------- segment selection + type conversion (node mode) ----------
    // The start/end anchor points of the segment command at index ci.
    function segmentEndpoints(ci) {
        let px = 0, py = 0, psx = 0, psy = 0;
        for (let i = 0; i < activeCommands.length; i++) {
            const c = activeCommands[i];
            if (i === ci) {
                const S = { x: px, y: py };
                if (c.type === 'Z') return { S, E: { x: psx, y: psy }, isClose: true, cmd: c };
                const a = anchorOf(c);
                return { S, E: { x: a.x, y: a.y }, isClose: false, cmd: c };
            }
            if (c.type === 'M') { px = c.args[0]; py = c.args[1]; psx = px; psy = py; }
            else if (c.type === 'Z') { px = psx; py = psy; }
            else { const a = anchorOf(c); px = a.x; py = a.y; }
        }
        return null;
    }
    // A mini path-string tracing just this one segment (in the element's local coords).
    function segmentMiniPath(ci) {
        const seg = segmentEndpoints(ci); if (!seg) return null;
        if (seg.isClose) return `M ${seg.S.x} ${seg.S.y} L ${seg.E.x} ${seg.E.y}`;
        return `M ${seg.S.x} ${seg.S.y} ${serializePath([seg.cmd])}`;
    }
    // The geometric midpoint of a segment (used to preserve shape on conversion).
    function sampleSegmentMid(ci) {
        const d = segmentMiniPath(ci); if (!d) return null;
        const tmp = createNS('path'); tmp.setAttribute('d', d);
        handlesOverlay.appendChild(tmp);
        let mid = null;
        try { const len = tmp.getTotalLength(); if (len > 0) { const p = tmp.getPointAtLength(len / 2); mid = { x: p.x, y: p.y }; } } catch (_) {}
        tmp.remove();
        return mid;
    }

    // Double-click in node mode → pick the nearest segment (any type) within tolerance.
    function selectSegmentAt(clientX, clientY) {
        if (!selectedPath || selectedPath.tagName !== 'path') return false;
        const m = selectedPath.getScreenCTM(); if (!m) return false;
        const svg = getSvg();
        const toScreen = (lx, ly) => { const pt = svg.createSVGPoint(); pt.x = lx; pt.y = ly; return pt.matrixTransform(m); };
        const tmp = createNS('path'); handlesOverlay.appendChild(tmp);
        let best = null;
        for (let i = 0; i < activeCommands.length; i++) {
            const c = activeCommands[i];
            if (c.type === 'M') continue;
            const seg = segmentEndpoints(i); if (!seg) continue;
            if (Math.hypot(seg.E.x - seg.S.x, seg.E.y - seg.S.y) < 1e-6 && seg.isClose) continue; // zero-length close
            const d = segmentMiniPath(i); if (!d) continue;
            tmp.setAttribute('d', d);
            let len = 0; try { len = tmp.getTotalLength(); } catch (_) {}
            if (len <= 0) continue;
            const N = Math.max(8, Math.ceil(len / 4));
            let segMin = Infinity;
            for (let k = 0; k <= N; k++) { const p = tmp.getPointAtLength(len * k / N); const sp = toScreen(p.x, p.y); const dd = Math.hypot(sp.x - clientX, sp.y - clientY); if (dd < segMin) segMin = dd; }
            if (!best || segMin < best.dist) best = { cmdIdx: i, dist: segMin };
        }
        tmp.remove();
        if (!best || best.dist > 8) return false;
        hideModeNotice();
        selectedSegment = { cmdIdx: best.cmdIdx };
        selectedHandle = null;
        showSegmentPanel();
        drawHandles();
        return true;
    }

    // Build a circular-arc command from S→E bulging toward `mid` (or a default bulge if straight).
    function arcCommandThrough(S, E, mid) {
        const mx = (S.x + E.x) / 2, my = (S.y + E.y) / 2, cvx = E.x - S.x, cvy = E.y - S.y, clen = Math.hypot(cvx, cvy);
        if (clen < 1e-6) return { type: 'L', args: [E.x, E.y] };
        const a = clen / 2, nx = -cvy / clen, ny = cvx / clen;
        let hSigned = mid ? (mid.x - mx) * nx + (mid.y - my) * ny : 0;
        if (Math.abs(hSigned) < 1) hSigned = a / 2;   // default gentle bulge for a straight segment
        const side = hSigned >= 0 ? 1 : -1, hh = Math.abs(hSigned);
        const rNew = (a * a + hh * hh) / (2 * hh);
        const largeArc = hh > a ? 1 : 0;
        const bulgeSide = (sw) => {
            const info = arcCenterParams(S.x, S.y, rNew, rNew, 0, largeArc, sw, E.x, E.y);
            if (!info) return 0;
            const th = info.theta1 + info.dTheta / 2;
            const px = info.cx + Math.cos(th) * info.rx, py = info.cy + Math.sin(th) * info.ry;
            return Math.sign((px - mx) * nx + (py - my) * ny);
        };
        const sweep = bulgeSide(1) === side ? 1 : 0;
        return { type: 'A', args: [rNew, rNew, 0, largeArc, sweep, E.x, E.y] };
    }

    // Convert the selected segment to 'L' (line), 'C' (curve) or 'A' (arc).
    function convertSegmentTo(type) {
        if (!selectedSegment || !selectedPath) return;
        const ci = selectedSegment.cmdIdx;
        const seg = segmentEndpoints(ci); if (!seg) return;
        const S = seg.S, E = seg.E, mid = sampleSegmentMid(ci);
        HistoryManager.record();
        let newCmd;
        if (type === 'L') {
            newCmd = { type: 'L', args: [E.x, E.y] };
        } else if (type === 'C') {
            const M = mid || { x: (S.x + E.x) / 2, y: (S.y + E.y) / 2 };
            const cx = (8 * M.x - S.x - E.x) / 6, cy = (8 * M.y - S.y - E.y) / 6;   // symmetric cubic through M
            newCmd = { type: 'C', args: [cx, cy, cx, cy, E.x, E.y] };
        } else {
            newCmd = arcCommandThrough(S, E, mid);
        }
        if (seg.isClose) { activeCommands.splice(ci, 0, newCmd); selectedSegment = { cmdIdx: ci }; }
        else { activeCommands[ci] = newCmd; }
        selectedPath.setAttribute('d', serializePath(activeCommands, selectedPath));
        buildHandles(selectedPath);
        drawHandles(); syncLiveCode(); syncCanvasDataUI();
        updateSegmentPanel();
        showToast('Segment → ' + (type === 'L' ? 'straight line' : type === 'C' ? 'curve' : 'arc'));
    }

    function segmentTypeLabel(cmd) {
        if (!cmd || cmd.type === 'Z') return 'L';
        if (cmd.type === 'A') return 'A';
        if ('CSQT'.includes(cmd.type)) return 'C';
        return 'L';
    }
    function ensureSegmentPanel() {
        if (document.getElementById('segment-props')) return;
        const panel = document.getElementById('panel-properties');
        const div = document.createElement('div');
        div.id = 'segment-props';
        div.className = 'hidden space-y-3 border border-violet-500/30 bg-violet-500/5 rounded-xl p-3';
        div.innerHTML = `
            <div class="flex items-center justify-between">
                <span class="text-[10px] uppercase font-bold text-violet-400 tracking-wider">Selected Segment</span>
                <i class="fa-solid fa-bezier-curve text-violet-400 text-xs"></i>
            </div>
            <label class="text-[11px] text-zinc-400 block">Segment type
                <select id="segment-type" class="mt-1 w-full bg-zinc-950/80 border border-zinc-800 rounded px-2 py-1.5 text-xs text-zinc-200 focus:outline-none focus:border-violet-500">
                    <option value="L">Straight line</option>
                    <option value="C">Curve (freeform)</option>
                    <option value="A">Arc</option>
                </select>
            </label>
            <p class="text-[10px] text-zinc-500 leading-relaxed">Convert this segment between a straight line, a freeform Bézier curve, and a circular arc.</p>`;
        panel.insertBefore(div, panel.firstChild);
        div.querySelector('#segment-type').addEventListener('change', (e) => convertSegmentTo(e.target.value));
    }
    function showSegmentPanel() {
        ensureSegmentPanel();
        document.getElementById('segment-props').classList.remove('hidden');
        updateSegmentPanel();
    }
    function updateSegmentPanel() {
        const sel = document.getElementById('segment-type');
        if (!sel || !selectedSegment) return;
        sel.value = segmentTypeLabel(activeCommands[selectedSegment.cmdIdx]);
    }
    function hideSegmentPanel() { const d = document.getElementById('segment-props'); if (d) d.classList.add('hidden'); }
    function clearSegmentSelection() { selectedSegment = null; hideSegmentPanel(); }

    // =============================================================
    //  CHEAT SHEET MODAL
    // =============================================================
    function openCheatSheet()  { document.getElementById('cheatsheet-modal').classList.remove('hidden'); }
    function closeCheatSheet() { document.getElementById('cheatsheet-modal').classList.add('hidden'); }

    let helpRendered = false;
    function openHelp() {
        const box = document.getElementById('help-content');
        if (!helpRendered) {
            const md = (typeof window !== 'undefined' && window.HELP_MARKDOWN) || '';
            box.innerHTML = (typeof marked !== 'undefined' && marked.parse)
                ? marked.parse(md)
                : '<p>Help content could not be loaded.</p>';
            helpRendered = true;
        }
        document.getElementById('help-modal').classList.remove('hidden');
    }
    function closeHelp() { document.getElementById('help-modal').classList.add('hidden'); }

    // =============================================================
    //  Version display + Changelog
    // =============================================================
    let changelogRendered = false;

    function initVersion() {
        const ver = (typeof window !== 'undefined' && window.VS_VERSION) || '';
        const headerEl = document.getElementById('app-version');
        const footerEl = document.getElementById('footer-version');
        if (headerEl) headerEl.textContent = ver;
        if (footerEl) footerEl.textContent = ver;
    }

    // The changelog ships as changelog.js (window.CHANGELOG_MARKDOWN), generated from
    // CHANGELIST.md by `make sync`. A script tag works from file:// too, where fetch() does not.
    function openChangelog() {
        const box = document.getElementById('changelog-content');
        if (!changelogRendered) {
            const md = (typeof window !== 'undefined' && window.CHANGELOG_MARKDOWN) || '';
            if (!md) box.innerHTML = '<p class="text-zinc-500">Changelog could not be loaded.</p>';
            else {
                box.innerHTML = (typeof marked !== 'undefined' && marked.parse)
                    ? marked.parse(md)
                    : '<pre class="whitespace-pre-wrap text-xs">' + md.replace(/&/g, '&amp;').replace(/</g, '&lt;') + '</pre>';
                changelogRendered = true;
            }
        }
        document.getElementById('changelog-modal').classList.remove('hidden');
    }
    function closeChangelog() { document.getElementById('changelog-modal').classList.add('hidden'); }

    // =============================================================
    //  DRAWING TOOLS (pen / rect / circle)
    // =============================================================
    function handleCanvasClick(e) {
        const local = clientToSvgUser(e.clientX, e.clientY);
        const snapped = snapMaybe(local.x, local.y);
        const mainSvg = ensureSvg();

        if (currentMode === 'draw-path') {
            const snap = findSnapNode(e.clientX, e.clientY);
            const pt = snap ? { x: snap.ux, y: snap.uy } : snapped;   // snap to an existing node if near
            // First point: if it lands on an open path end, remember it so we can extend & close that path
            if (drawingPoints.length === 0) {
                penAttach = (snap && snap.openEnd) ? { el: snap.el, end: snap.openEnd } : null;
                drawingPoints.push(pt);
                renderDrawingPreview();
                return;
            }
            // Landed on the OTHER open end of the attached path → merge the drawn segments in and close
            if (penAttach && snap && snap.el === penAttach.el && snap.openEnd && snap.openEnd !== penAttach.end) {
                drawingPoints.push(pt);
                finishPenMerge();
                return;
            }
            // Clicking back on our own first point closes this (new) path into a filled shape
            const first = drawingPoints[0];
            if (first && drawingPoints.length >= 3 && Math.hypot(pt.x - first.x, pt.y - first.y) <= 10 / zoomLevel) {
                finishDrawingPath(true);
                return;
            }
            drawingPoints.push(pt);
            renderDrawingPreview();
        } else if (currentMode === 'draw-arc') {
            const snap = findSnapNode(e.clientX, e.clientY);
            const pt = snap ? { x: snap.ux, y: snap.uy } : snapped;
            // First point: if it lands on an open path's end, remember it so we can weld & close that path
            if (drawingPoints.length === 0) {
                penAttach = (snap && snap.openEnd) ? { el: snap.el, end: snap.openEnd } : null;
                drawingPoints.push(pt); renderDrawingPreview(); return;
            }
            const last = drawingPoints[drawingPoints.length - 1];
            if (Math.hypot(pt.x - last.x, pt.y - last.y) < 2) { showToast('Arc too small — click farther'); return; }
            // Landing on the OTHER open end of the attached path → weld the whole arc chain in and close it
            if (penAttach && snap && snap.el === penAttach.el && snap.openEnd && snap.openEnd !== penAttach.end) {
                finishArcMerge([...drawingPoints, pt]);
                return;
            }
            // Clicking back on the first point closes the chain of arcs into a filled shape
            const first = drawingPoints[0];
            if (drawingPoints.length >= 2 && Math.hypot(pt.x - first.x, pt.y - first.y) <= 10 / zoomLevel) {
                finishDrawingArc(true);
                return;
            }
            drawingPoints.push(pt);   // keep the tool active and chain the next arc from here
            renderDrawingPreview();
        } else if (currentMode === 'draw-rect') {
            // First click drops the starting corner; second click (opposite corner) finishes.
            if (drawingPoints.length === 0) { drawingPoints.push(snapped); renderDrawingPreview(); return; }
            const p0 = drawingPoints[0];
            const x = Math.min(p0.x, snapped.x), y = Math.min(p0.y, snapped.y);
            const w = Math.abs(snapped.x - p0.x), h = Math.abs(snapped.y - p0.y);
            if (w < 2 || h < 2) { showToast('Rectangle too small — move farther, then click'); return; }
            HistoryManager.record();
            const r = createNS('rect');
            r.id = 'rect-' + generateId().split('-')[1];
            r.setAttribute('x', roundCoord(x)); r.setAttribute('y', roundCoord(y));
            r.setAttribute('width', roundCoord(w)); r.setAttribute('height', roundCoord(h));
            r.setAttribute('fill', '#3b82f6'); r.setAttribute('stroke', '#ffffff'); r.setAttribute('stroke-width', '2');
            mainSvg.appendChild(r); drawingPoints = []; clearHandlesOverlay();
            syncCanvasDataUI(); switchCurrentEditorMode('select'); selectElement(r);
            showToast('Rectangle created');
        } else if (currentMode === 'draw-circle') {
            // First click sets the center; second click sets the radius (cursor distance).
            if (drawingPoints.length === 0) { drawingPoints.push(snapped); renderDrawingPreview(); return; }
            const c0 = drawingPoints[0];
            const rad = Math.hypot(snapped.x - c0.x, snapped.y - c0.y);
            if (rad < 2) { showToast('Circle too small — move farther, then click'); return; }
            HistoryManager.record();
            const c = createNS('circle');
            c.id = 'circle-' + generateId().split('-')[1];
            c.setAttribute('cx', roundCoord(c0.x)); c.setAttribute('cy', roundCoord(c0.y)); c.setAttribute('r', roundCoord(rad));
            c.setAttribute('fill', '#ec4899'); c.setAttribute('stroke', '#ffffff'); c.setAttribute('stroke-width', '2');
            mainSvg.appendChild(c); drawingPoints = []; clearHandlesOverlay();
            syncCanvasDataUI(); switchCurrentEditorMode('select'); selectElement(c);
            showToast('Circle created');
        } else if (currentMode === 'draw-ellipse') {
            // First click sets the center; second click sets the radii (|dx|, |dy| to cursor).
            if (drawingPoints.length === 0) { drawingPoints.push(snapped); renderDrawingPreview(); return; }
            const c0 = drawingPoints[0];
            const rx = Math.abs(snapped.x - c0.x), ry = Math.abs(snapped.y - c0.y);
            if (rx < 2 || ry < 2) { showToast('Ellipse too small — move farther, then click'); return; }
            HistoryManager.record();
            const el = createNS('ellipse');
            el.id = 'ellipse-' + generateId().split('-')[1];
            el.setAttribute('cx', roundCoord(c0.x)); el.setAttribute('cy', roundCoord(c0.y));
            el.setAttribute('rx', roundCoord(rx)); el.setAttribute('ry', roundCoord(ry));
            el.setAttribute('fill', '#8b5cf6'); el.setAttribute('stroke', '#ffffff'); el.setAttribute('stroke-width', '2');
            mainSvg.appendChild(el); drawingPoints = []; clearHandlesOverlay();
            syncCanvasDataUI(); switchCurrentEditorMode('select'); selectElement(el);
            showToast('Ellipse created');
        } else if (currentMode === 'draw-line') {
            // First click sets the start; second sets the end. Snapping either endpoint onto an
            // existing line joins them into a path; snapping onto an open path end extends it.
            const snap = findSnapNode(e.clientX, e.clientY);
            const pt = snap ? { x: snap.ux, y: snap.uy } : snapped;
            if (drawingPoints.length === 0) { drawingPoints.push(pt); lineStartSnap = snap || null; renderDrawingPreview(); return; }
            const a = drawingPoints[0];
            if (Math.hypot(pt.x - a.x, pt.y - a.y) < 2) { showToast('Line too short — move farther, then click'); return; }
            finishDrawingLine(a, pt, lineStartSnap, snap || null);
        }
    }

    // Commit a Line-tool segment. If an endpoint snapped onto an existing <line>, both become
    // one <path>; if it snapped onto an open <path> end, that path is extended; otherwise a
    // standalone <line> element is created.
    function finishDrawingLine(a, b, snapA, snapB) {
        const mainSvg = ensureSvg();
        const ends = [{ pt: a, snap: snapA, free: b }, { pt: b, snap: snapB, free: a }];
        let lineMerge = null, pathMerge = null;
        for (const en of ends) {
            const el = en.snap && en.snap.el;
            if (!el) continue;
            if (el.tagName === 'line') { lineMerge = en; break; }
            if (el.tagName === 'path' && en.snap.openEnd && !pathMerge) pathMerge = en;
        }
        HistoryManager.record();
        if (lineMerge) {
            const L = lineMerge.snap.el;
            const P = lineMerge.pt, Q = lineMerge.free;               // shared point, free new endpoint
            const ns = elementSnapNodes(L);                           // L's two endpoints (user space)
            const other = (Math.hypot(ns[0].ux - P.x, ns[0].uy - P.y) >= Math.hypot(ns[1].ux - P.x, ns[1].uy - P.y)) ? ns[0] : ns[1];
            const p = createNS('path');
            p.id = 'path-' + generateId().split('-')[1];
            p.setAttribute('d', `M ${roundCoord(other.ux)} ${roundCoord(other.uy)} L ${roundCoord(P.x)} ${roundCoord(P.y)} L ${roundCoord(Q.x)} ${roundCoord(Q.y)}`);
            ['stroke','stroke-width','stroke-dasharray','stroke-linecap','stroke-linejoin','opacity'].forEach(k => { if (L.hasAttribute(k)) p.setAttribute(k, L.getAttribute(k)); });
            if (!p.getAttribute('stroke') || p.getAttribute('stroke') === 'none') p.setAttribute('stroke', '#10b981');
            if (!p.getAttribute('stroke-width')) p.setAttribute('stroke-width', '2');
            p.setAttribute('fill', 'none');
            L.remove(); mainSvg.appendChild(p);
            drawingPoints = []; lineStartSnap = null; clearHandlesOverlay();
            syncCanvasDataUI(); switchCurrentEditorMode('select'); selectElement(p);
            showToast('Lines joined into a path');
            return;
        }
        if (pathMerge) {
            const P = pathMerge.snap.el, Q = pathMerge.free;
            const cmds = toAbsolute(parsePath(P.getAttribute('d') || ''));
            const ql = svgUserToLocal(P, Q.x, Q.y);
            if (pathMerge.snap.openEnd === 'end') cmds.push({ type: 'L', args: [roundCoord(ql.x), roundCoord(ql.y)] });
            else { const p0 = anchorOf(cmds[0]); cmds.splice(0, 1, { type: 'M', args: [roundCoord(ql.x), roundCoord(ql.y)] }, { type: 'L', args: [roundCoord(p0.x), roundCoord(p0.y)] }); }
            P.setAttribute('d', serializePath(cmds, P));
            drawingPoints = []; lineStartSnap = null; clearHandlesOverlay();
            syncCanvasDataUI(); switchCurrentEditorMode('select'); selectElement(P);
            showToast('Line added to path');
            return;
        }
        const ln = createNS('line');
        ln.id = 'line-' + generateId().split('-')[1];
        ln.setAttribute('x1', roundCoord(a.x)); ln.setAttribute('y1', roundCoord(a.y));
        ln.setAttribute('x2', roundCoord(b.x)); ln.setAttribute('y2', roundCoord(b.y));
        ln.setAttribute('fill', 'none'); ln.setAttribute('stroke', '#10b981');
        ln.setAttribute('stroke-width', '2'); ln.setAttribute('stroke-linecap', 'round');
        mainSvg.appendChild(ln); drawingPoints = []; lineStartSnap = null; clearHandlesOverlay();
        syncCanvasDataUI(); switchCurrentEditorMode('select'); selectElement(ln);
        showToast('Line created');
    }

    // Green preview stroke for the drawing overlay, kept a constant width on screen at any zoom
    // via --vk (= 1/zoom) so it matches the node dots rather than ballooning when zoomed in.
    function previewStroke(el, dashed) {
        el.setAttribute('fill', 'none');
        el.setAttribute('stroke', '#10b981');
        el.style.strokeWidth = 'calc(var(--vk, 1) * 2px)';
        if (dashed) el.style.strokeDasharray = 'calc(var(--vk, 1) * 4px) calc(var(--vk, 1) * 4px)';
    }

    function renderDrawingPreview(cursor, snapNode) {
        clearHandlesOverlay();
        handlesOverlay.style.setProperty('--vk', 1 / zoomLevel);
        if (currentMode === 'draw-line') {
            if (drawingPoints.length) {
                const p0 = drawingPoints[0];
                if (cursor) {
                    const ln = createNS('line');
                    ln.setAttribute('x1', p0.x); ln.setAttribute('y1', p0.y);
                    ln.setAttribute('x2', cursor.x); ln.setAttribute('y2', cursor.y);
                    previewStroke(ln, true);
                    handlesOverlay.appendChild(ln);
                }
                const dot = createNS('circle');
                dot.setAttribute('cx', p0.x); dot.setAttribute('cy', p0.y); dot.setAttribute('r', 5);
                dot.setAttribute('class', 'drawing-indicator');
                handlesOverlay.appendChild(dot);
            }
            if (snapNode) {
                const sz = 12 / zoomLevel;
                const sq = createNS('rect');
                sq.setAttribute('x', snapNode.ux - sz/2); sq.setAttribute('y', snapNode.uy - sz/2);
                sq.setAttribute('width', sz); sq.setAttribute('height', sz);
                sq.setAttribute('class', 'snap-indicator');
                handlesOverlay.appendChild(sq);
            }
            return;
        }
        if (currentMode === 'draw-rect' || currentMode === 'draw-circle' || currentMode === 'draw-ellipse') {
            if (drawingPoints.length) {
                const p0 = drawingPoints[0];
                if (cursor) {
                    let shape;
                    if (currentMode === 'draw-rect') {
                        shape = createNS('rect');
                        shape.setAttribute('x', Math.min(p0.x, cursor.x)); shape.setAttribute('y', Math.min(p0.y, cursor.y));
                        shape.setAttribute('width', Math.abs(cursor.x - p0.x)); shape.setAttribute('height', Math.abs(cursor.y - p0.y));
                    } else if (currentMode === 'draw-circle') {
                        shape = createNS('circle');
                        shape.setAttribute('cx', p0.x); shape.setAttribute('cy', p0.y);
                        shape.setAttribute('r', Math.hypot(cursor.x - p0.x, cursor.y - p0.y));
                    } else {
                        shape = createNS('ellipse');
                        shape.setAttribute('cx', p0.x); shape.setAttribute('cy', p0.y);
                        shape.setAttribute('rx', Math.abs(cursor.x - p0.x)); shape.setAttribute('ry', Math.abs(cursor.y - p0.y));
                    }
                    previewStroke(shape, true);
                    handlesOverlay.appendChild(shape);
                }
                const dot = createNS('circle');   // anchor (corner / center) indicator
                dot.setAttribute('cx', p0.x); dot.setAttribute('cy', p0.y); dot.setAttribute('r', 5);
                dot.setAttribute('class', 'drawing-indicator');
                handlesOverlay.appendChild(dot);
            }
            return;
        }
        if (currentMode === 'draw-arc') {
            if (drawingPoints.length) {
                // arcs already placed in this chain (solid)
                if (drawingPoints.length >= 2) {
                    let d = `M ${drawingPoints[0].x} ${drawingPoints[0].y}`;
                    for (let i = 1; i < drawingPoints.length; i++) d += ' ' + serializePath([arcCommandThrough(drawingPoints[i - 1], drawingPoints[i], null)]);
                    const committed = createNS('path');
                    committed.setAttribute('d', d);
                    previewStroke(committed, false);
                    handlesOverlay.appendChild(committed);
                }
                // rubber-band arc from the last anchor to the cursor (dashed)
                const last = drawingPoints[drawingPoints.length - 1];
                if (cursor && Math.hypot(cursor.x - last.x, cursor.y - last.y) >= 2) {
                    const rb = createNS('path');
                    rb.setAttribute('d', `M ${last.x} ${last.y} ${serializePath([arcCommandThrough(last, cursor, null)])}`);
                    previewStroke(rb, true);
                    handlesOverlay.appendChild(rb);
                }
                drawingPoints.forEach(pt => {
                    const c = createNS('circle');
                    c.setAttribute('cx', pt.x); c.setAttribute('cy', pt.y); c.setAttribute('r', 5);
                    c.setAttribute('class', 'drawing-indicator');
                    handlesOverlay.appendChild(c);
                });
            }
            if (snapNode) {
                const sz = 12 / zoomLevel;
                const sq = createNS('rect');
                sq.setAttribute('x', snapNode.ux - sz/2); sq.setAttribute('y', snapNode.uy - sz/2);
                sq.setAttribute('width', sz); sq.setAttribute('height', sz);
                sq.setAttribute('class', 'snap-indicator');
                handlesOverlay.appendChild(sq);
            }
            return;
        }
        if (drawingPoints.length) {
            let d = `M ${drawingPoints[0].x} ${drawingPoints[0].y}`;
            for (let i = 1; i < drawingPoints.length; i++) d += ` L ${drawingPoints[i].x} ${drawingPoints[i].y}`;
            const preview = createNS('path');
            preview.setAttribute('d', d);
            previewStroke(preview, false);
            handlesOverlay.appendChild(preview);
            if (cursor) {
                const last = drawingPoints[drawingPoints.length - 1];
                const line = createNS('line');
                line.setAttribute('x1', last.x); line.setAttribute('y1', last.y);
                line.setAttribute('x2', cursor.x); line.setAttribute('y2', cursor.y);
                line.setAttribute('class', 'drawing-preview-line');
                handlesOverlay.appendChild(line);
            }
            drawingPoints.forEach(pt => {
                const c = createNS('circle');
                c.setAttribute('cx', pt.x); c.setAttribute('cy', pt.y); c.setAttribute('r', 5);
                c.setAttribute('class', 'drawing-indicator');
                handlesOverlay.appendChild(c);
            });
        }
        // square over the node the pen would snap/connect to
        if (snapNode) {
            const sz = 12 / zoomLevel;
            const sq = createNS('rect');
            sq.setAttribute('x', snapNode.ux - sz/2); sq.setAttribute('y', snapNode.uy - sz/2);
            sq.setAttribute('width', sz); sq.setAttribute('height', sz);
            sq.setAttribute('class', 'snap-indicator');
            handlesOverlay.appendChild(sq);
        }
    }

    // Merge the drawn pen segments into the attached open path and close it into one shape.
    function finishPenMerge() {
        const P = penAttach.el;
        HistoryManager.record();
        const inters = drawingPoints.slice(1, -1);                       // free points between the two ends
        const ordered = penAttach.end === 'start' ? inters.slice().reverse() : inters;
        let d = P.getAttribute('d') || '';
        ordered.forEach(pt => { const lp = svgUserToLocal(P, pt.x, pt.y); d += ` L ${roundCoord(lp.x)} ${roundCoord(lp.y)}`; });
        d += ' Z';
        P.setAttribute('d', serializePath(toAbsolute(parsePath(d)), P));
        if (!P.getAttribute('fill') || P.getAttribute('fill') === 'none') P.setAttribute('fill', '#10b981');
        drawingPoints = []; penAttach = null; clearHandlesOverlay();
        syncCanvasDataUI(); switchCurrentEditorMode('select'); selectElement(P);
        showToast('Shape connected & closed');
    }

    // Weld a freshly-drawn chain of arcs into path P and close it into one filled shape.
    // `anchors` (user space, ≥2 points) runs from the end snapped onto P's `penAttach.end`
    // through every intermediate anchor to the end snapped onto P's OTHER open end.
    function finishArcMerge(anchors) {
        const P = penAttach.el;
        HistoryManager.record();
        // Append one arc command per anchor pair. P's `d` always ends at its 'end' node:
        //  · attached on P's 'end'  → anchors[0] is that node; append arcs forward (a→b).
        //  · attached on P's 'start'→ P actually ends at anchors[last]; append the arcs in
        //    reverse (b→a, same curve with the sweep flag flipped) to walk back to the start.
        let d = P.getAttribute('d') || '';
        const appendArc = (from, to, reverse) => {
            const arc = arcCommandThrough(from, to, null);   // {type:'A', args:[rx,ry,rot,large,sweep,x,y]}
            const sweep = reverse ? (arc.args[4] ? 0 : 1) : arc.args[4];
            const endUser = reverse ? from : to;             // reversed arc ends where the forward one started
            const lp = svgUserToLocal(P, endUser.x, endUser.y);
            d += ` A ${roundCoord(arc.args[0])} ${roundCoord(arc.args[1])} ${arc.args[2]} ${arc.args[3]} ${sweep} ${roundCoord(lp.x)} ${roundCoord(lp.y)}`;
        };
        if (penAttach.end === 'end') {
            for (let i = 1; i < anchors.length; i++) appendArc(anchors[i - 1], anchors[i], false);
        } else {
            for (let i = anchors.length - 1; i >= 1; i--) appendArc(anchors[i - 1], anchors[i], true);
        }
        d += ' Z';
        P.setAttribute('d', serializePath(toAbsolute(parsePath(d)), P));
        if (!P.getAttribute('fill') || P.getAttribute('fill') === 'none') P.setAttribute('fill', '#10b981');
        drawingPoints = []; penAttach = null; clearHandlesOverlay();
        syncCanvasDataUI(); switchCurrentEditorMode('select'); selectElement(P);
        showToast('Shape connected & closed');
    }

    // closed=true → filled shape ending in Z; closed=false → open stroked path (a line/curve)
    function finishDrawingPath(closed) {
        if (drawingPoints.length < 2) { drawingPoints = []; clearHandlesOverlay(); showToast('Drawing cancelled (need 2+ points)'); return; }
        HistoryManager.record();
        let d = `M ${drawingPoints[0].x} ${drawingPoints[0].y}`;
        for (let i = 1; i < drawingPoints.length; i++) d += ` L ${drawingPoints[i].x} ${drawingPoints[i].y}`;
        if (closed) d += ' Z';
        const p = createNS('path');
        p.id = 'path-' + generateId().split('-')[1];
        p.setAttribute('d', d);
        p.setAttribute('fill', closed ? '#10b981' : 'none');
        p.setAttribute('stroke', closed ? '#ffffff' : '#10b981');
        p.setAttribute('stroke-width', '2');
        if (!closed) { p.setAttribute('stroke-linecap', 'round'); p.setAttribute('stroke-linejoin', 'round'); }
        getSvg().appendChild(p);
        drawingPoints = []; penAttach = null; clearHandlesOverlay();
        syncCanvasDataUI(); switchCurrentEditorMode('select'); selectElement(p);
        showToast(closed ? 'Closed shape saved' : 'Open path saved');
    }

    // Commit the chained arc anchors as one path. closed=true adds a final arc back
    // to the first point and fills it; closed=false leaves an open stroked arc path.
    function finishDrawingArc(closed) {
        if (drawingPoints.length < 2) { drawingPoints = []; penAttach = null; clearHandlesOverlay(); showToast('Drawing cancelled (need 2+ points)'); return; }
        HistoryManager.record();
        let d = `M ${drawingPoints[0].x} ${drawingPoints[0].y}`;
        for (let i = 1; i < drawingPoints.length; i++) d += ' ' + serializePath([arcCommandThrough(drawingPoints[i - 1], drawingPoints[i], null)]);
        if (closed) {
            d += ' ' + serializePath([arcCommandThrough(drawingPoints[drawingPoints.length - 1], drawingPoints[0], null)]) + ' Z';
        }
        const p = createNS('path');
        p.id = 'arc-' + generateId().split('-')[1];
        p.setAttribute('d', serializePath(toAbsolute(parsePath(d))));
        p.setAttribute('fill', closed ? '#10b981' : 'none');
        p.setAttribute('stroke', closed ? '#ffffff' : '#10b981');
        p.setAttribute('stroke-width', '2');
        if (!closed) { p.setAttribute('stroke-linecap', 'round'); p.setAttribute('stroke-linejoin', 'round'); }
        getSvg().appendChild(p);
        drawingPoints = []; penAttach = null; clearHandlesOverlay();
        syncCanvasDataUI(); switchCurrentEditorMode('select'); selectElement(p);
        showToast(closed ? 'Closed shape saved' : 'Arc path saved');
    }

    // =============================================================
    //  GLOBAL MOUSE MOVEMENT
    // =============================================================
    function handleGlobalMove(e) {
        if (dragMode === 'pan') {
            panX = (e.clientX - dragStartX) / zoomLevel; panY = (e.clientY - dragStartY) / zoomLevel; updateViewportScale(); return;
        }
        // Promote a pending marquee once the mouse actually moves
        if (marquePending && !dragMode) {
            if (Math.hypot(e.clientX - marquePending.x, e.clientY - marquePending.y) > 4) {
                clearSelection(); clearCanvasSelection();
                dragMode = 'marquee'; marqueeOrigin = { x: marquePending.x, y: marquePending.y };
                createMarqueeBox();
            }
        }
        if (dragMode === 'marquee') { updateMarqueeBox(marqueeOrigin.x, marqueeOrigin.y, e.clientX, e.clientY); return; }

        if (currentMode === 'draw-path' || currentMode === 'draw-arc') {
            let snap = findSnapNode(e.clientX, e.clientY);
            const u = clientToSvgUser(e.clientX, e.clientY);
            let cursor = snap ? { x: snap.ux, y: snap.uy } : snapMaybe(u.x, u.y);
            // Line/Arc tools: also flag our OWN first point once we're close enough to close the shape,
            // so the receiving node enlarges to show it's ready to accept (e.g. closing a triangle).
            const minToClose = currentMode === 'draw-path' ? 3 : 2;
            if (!snap && drawingPoints.length >= minToClose) {
                const first = drawingPoints[0];
                if (Math.hypot(cursor.x - first.x, cursor.y - first.y) <= 10 / zoomLevel) {
                    snap = { ux: first.x, uy: first.y };
                    cursor = { x: first.x, y: first.y };
                }
            }
            renderDrawingPreview(cursor, snap);
            return;
        }
        if (currentMode === 'draw-line') {
            const snap = findSnapNode(e.clientX, e.clientY);
            const u = clientToSvgUser(e.clientX, e.clientY);
            const cursor = snap ? { x: snap.ux, y: snap.uy } : snapMaybe(u.x, u.y);
            renderDrawingPreview(cursor, snap);
            return;
        }
        if (currentMode === 'draw-rect' || currentMode === 'draw-circle' || currentMode === 'draw-ellipse') {
            if (drawingPoints.length) {
                const u = clientToSvgUser(e.clientX, e.clientY);
                renderDrawingPreview(snapMaybe(u.x, u.y));
            }
            return;
        }
        if (dragMode === 'canvas-resize') { doCanvasResize(e); return; }

        // Shape / group / node drags wait for real movement (see DRAG_THRESHOLD).
        if (dragMode && !dragHasMoved(e)) return;
        if (dragMode) HistoryManager.touch();   // the drag is real: take its "before" snapshot now

        if (dragMode === 'group') {
            dragSnapMembers(selection);         // before anything moves
            const u = clientToSvgUser(e.clientX, e.clientY);
            let dx = u.x - groupDragStart.ux, dy = u.y - groupDragStart.uy;
            if (document.getElementById('snap-toggle').checked) { dx = Math.round(dx/10)*10; dy = Math.round(dy/10)*10; }
            groupDragStart.items.forEach(it => {
                const d = applyDelta(it.fromUser, dx, dy);       // the same distance, in each shape's own parent space
                writeTransformState(it.el, Object.assign({}, it.st, { tx: it.st.tx + d.x, ty: it.st.ty + d.y }));
            });
            shiftMultiSelection(dx, dy);
            liveDragSnap(dx, dy);
            return;
        }

        if (!selectedPath) return;

        if (dragMode === 'shape') {
            dragSnapMembers([selectedPath]);    // before anything moves
            const u = clientToSvgUser(e.clientX, e.clientY);
            const start = shapeDragStart.st;
            // The pointer's travel on the artboard, in the space the shape's translate is written in.
            const d = applyDelta(shapeDragStart.fromUser, u.x - shapeDragStart.ux, u.y - shapeDragStart.uy);
            let tx = start.tx + d.x, ty = start.ty + d.y;
            if (document.getElementById('snap-toggle').checked) { tx = Math.round(tx/10)*10; ty = Math.round(ty/10)*10; }
            writeTransformState(selectedPath, Object.assign({}, start, { tx, ty }));
            // Handles' local coords don't change during a translate — only the group transform.
            if (overlayGroup) overlayGroup.setAttribute('transform', overlayTransform(overlayParentTf, selectedPath));
            else drawHandles();
            const moved = applyDelta(shapeDragStart.toUser, tx - start.tx, ty - start.ty);   // what was applied, back on the artboard
            liveDragSnap(moved.x, moved.y);   // after the handle refresh so it survives
            // syncLiveCode() is deferred to drag end (see handleDragEnd)
        } else if (dragMode === 'anchor') {
            moveAnchor(dragIndex, clientToLocal(selectedPath, e.clientX, e.clientY));
            buildHandles(selectedPath);   // refresh cached handle positions so the dot tracks the corner
            refreshHandlesAfterMove();
            const dh = activeHandles[dragIndex];
            const cand = dh ? anchorSnapCandidate(e.clientX, e.clientY, selectedPath, dh.cmdIdx) : null;
            if (cand) {                    // live-snap the dragged anchor exactly onto the target
                moveAnchor(dragIndex, svgUserToLocal(selectedPath, cand.ux, cand.uy));
                buildHandles(selectedPath);
                refreshHandlesAfterMove();
            }
            showSnapHighlight(cand);       // after the handle refresh (drawHandles wipes the overlay)
        } else if (dragMode === 'control') {
            moveControl(dragIndex, clientToLocal(selectedPath, e.clientX, e.clientY));
            buildHandles(selectedPath);   // refresh cached handle positions so the dot tracks the mouse
            refreshHandlesAfterMove();
        } else if (dragMode === 'arc-radius') {
            moveArcRadius(dragIndex, clientToLocal(selectedPath, e.clientX, e.clientY));
            buildHandles(selectedPath);
            refreshHandlesAfterMove();
        }
    }

    // After a node/control/arc move + buildHandles: update the overlay in place when the
    // structure is unchanged; otherwise (e.g. a virtual handle promoted an L to a curve,
    // or spliced a new command) fall back to a full rebuild for this frame.
    function refreshHandlesAfterMove() {
        if (selectedPath && selectedPath.tagName === 'path' && overlayGroup && handleSignature() === overlaySig) {
            updateHandlePositionsInPlace();
        } else {
            drawHandles();
        }
    }

    function handleDragEnd(e) {
        if (snapRaf) { cancelAnimationFrame(snapRaf); snapRaf = 0; }
        clearSnapHighlight();
        const hasPt = e && typeof e.clientX === 'number';
        // Released without really moving → it was a click. Selection already happened on
        // mousedown; nothing was changed, so there is nothing to snap, weld or record.
        const wasClick = !dragMoved && (dragMode === 'group' || dragMode === 'shape' || dragMode === 'anchor' || dragMode === 'control' || dragMode === 'arc-radius');
        if (wasClick) { HistoryManager.cancel(); }
        else if (dragMode === 'marquee') { finalizeMarquee(); }
        else if (dragMode === 'group') {
            // Align-only: snap the whole group so the nearest member/target pair coincides (no merge).
            if (hasPt) {
                const pair = dragSnap && findDragSnapPair(dragSnap.nodes, dragSnap.dx, dragSnap.dy, dragSnap.exclude);
                if (pair) {
                    const dx = pair.target.ux - pair.el.ux, dy = pair.target.uy - pair.el.uy;
                    selection.forEach(el => moveByUser(el, dx, dy));
                    drawMultiSelection();
                }
            }
            HistoryManager.commit(); showToast(`Moved ${selection.length} layers`); syncCanvasDataUI();
        }
        else if (dragMode === 'anchor' || dragMode === 'control') {
            if (dragMode === 'anchor' && selectedPath && hasPt) {
                const dh = activeHandles[dragIndex];
                if (dh) {
                    const cmdIdx = dh.cmdIdx;
                    const cand = anchorSnapCandidate(e.clientX, e.clientY, selectedPath, cmdIdx);
                    if (cand) {                       // position exactly, then weld/merge if applicable
                        moveAnchor(dragIndex, svgUserToLocal(selectedPath, cand.ux, cand.uy));
                        buildHandles(selectedPath);
                        weldOnRelease(selectedPath, cmdIdx, cand);
                    }
                }
            }
            HistoryManager.commit(); showToast('Node adjusted'); drawHandles(); syncLiveCode(); syncCanvasDataUI();
        }
        else if (dragMode === 'arc-radius') { HistoryManager.commit(); showToast('Arc radius changed'); drawHandles(); syncLiveCode(); syncCanvasDataUI(); }
        else if (dragMode === 'shape') {
            if (selectedPath && hasPt) {
                const pair = dragSnap && findDragSnapPair(dragSnap.nodes, dragSnap.dx, dragSnap.dy, dragSnap.exclude);
                if (pair) {
                    // Translate so the paired nodes coincide.
                    moveByUser(selectedPath, pair.target.ux - pair.el.ux, pair.target.uy - pair.el.uy);
                    // Open-end→open-end (paths) → merge (bakes the transform); else align only.
                    if (selectedPath.tagName === 'path' && pair.el.openEnd &&
                        pair.target.el && pair.target.el.tagName === 'path' && pair.target.openEnd) {
                        mergeOpenPaths(selectedPath, pair.el.openEnd, pair.target.el, pair.target.openEnd);
                    }
                }
            }
            HistoryManager.commit(); showToast('Element moved'); drawHandles(); syncLiveCode(); syncCanvasDataUI();
        }
        else if (dragMode === 'canvas-resize') { HistoryManager.commit(); showToast('Canvas resized'); }
        if (dragMode === 'pan') document.getElementById('viewport-area').style.cursor = 'default';
        marquePending = null;
        dragMode = null; dragIndex = null; shapeDragStart = null; canvasResizeStart = null; canvasResizeDir = null; groupDragStart = null;
        dragOrigin = null; dragMoved = false; dragSnap = null;
        releaseCTMs();
    }

    // =============================================================
    //  ZOOM / PAN
    // =============================================================
    // Upper zoom bound chosen so you can always magnify a small detail — and its nodes —
    // until it's comfortably grabbable, regardless of the drawing's overall size. What matters
    // is screen-pixels-per-user-unit (= zoom × the artboard's base px-per-unit), so the cap is
    // set to reach ~250 px per user unit. Recomputed when a drawing loads.
    const TARGET_PX_PER_UNIT = 250;
    let maxZoom = 256;
    function recomputeMaxZoom() {
        const s = getSvg();
        if (!s) { maxZoom = 256; return; }
        const vb = (s.getAttribute('viewBox') || '').split(/[ ,]+/).map(Number);
        const wPx = parseFloat(s.getAttribute('width')) || (vb.length === 4 ? vb[2] : 0);
        const vbW = (vb.length === 4 && vb[2] > 0) ? vb[2] : wPx;
        const basePPU = (vbW > 0 && wPx > 0) ? (wPx / vbW) : 1;   // screen px per user unit at zoom 1
        maxZoom = Math.max(16, Math.min(500, TARGET_PX_PER_UNIT / basePPU));
        if (zoomLevel > maxZoom) { zoomLevel = maxZoom; updateViewportScale(); }
    }

    // Multiplicative zoom: `factor` scales the current level, so a wheel notch or button
    // click feels the same at 50% or 5000%. The ceiling adapts to the drawing size (see maxZoom).
    function adjustZoom(factor) { zoomLevel = Math.max(0.05, Math.min(maxZoom, zoomLevel * factor)); updateViewportScale(); }

    // Per-notch zoom sensitivity for a wheel/pinch gesture. Normal pinch keeps the fine, constant
    // rate. Holding Shift engages "turbo" zoom: the rate is boosted AND grows with the current
    // zoom, so crossing 100%→10,000% takes a handful of flicks instead of dozens. Growth is
    // logarithmic (not exponential) so a gentle gesture still nudges a little even in turbo.
    const ZOOM_RATE = 0.0015;
    function zoomRate(turbo) {
        if (!turbo) return ZOOM_RATE;
        return ZOOM_RATE * (3 + 3 * Math.log10(Math.max(1, zoomLevel)));
    }
    function resetZoom() { zoomLevel = 1.0; panX = 0; panY = 0; updateViewportScale(); }
    function zoomToFit() {
        const s = getSvg(); if (!s) return;
        // Make sure the toolbar is shown/positioned first — otherwise on the very first fit it's
        // still display:none (offsetWidth 0) and we'd centre in the full viewport, then shift on
        // the next fit once it's visible. Doing this now keeps every fit consistent.
        positionDrawToolbar();
        const rect = s.getBoundingClientRect();
        const vp = document.getElementById('viewport-area').getBoundingClientRect();
        const margin = 30;
        // Reserve the floating toolbar's strip on the left so the canvas doesn't slide under it.
        const bar = document.getElementById('draw-toolbar');
        const gap = 12;
        const leftInset = (bar && !bar.classList.contains('hidden')) ? (gap + bar.offsetWidth + gap) : 0;
        const leftBound = Math.max(leftInset, margin);   // keep a normal margin when no toolbar
        const zw = (vp.width - leftBound - margin) / rect.width * zoomLevel;
        const zh = (vp.height - margin * 2) / rect.height * zoomLevel;
        zoomLevel = Math.max(0.2, Math.min(3, Math.min(zw, zh)));
        // Centre the canvas in the region right of the toolbar rather than the whole viewport.
        // Screen shift = (leftBound - margin)/2; panX is that shift in unscaled units (screen = zoom·panX).
        panX = ((leftBound - margin) / 2) / zoomLevel;
        panY = 0; updateViewportScale();
    }
    let overlayZoom = 0;                    // zoom level the overlay's --vk was last set for
    let viewportRaf = 0;                    // pending once-per-frame follow-up to a pan/zoom step
    function updateViewportScale() {
        document.getElementById('zoom-text').innerText = `${Math.round(zoomLevel * 100)}%`;
        canvasWrapper.style.transform = `scale(${zoomLevel}) translate(${panX}px, ${panY}px)`;
        if (ctmHold) holdCTMs();                // the view moved under a drag: re-read its matrices
        if (canvasSelected && dragMode !== 'canvas-resize') drawCanvasHandles();
        // Handles keep a constant size on screen through --vk (see vs.css), so a zoom step is a
        // restyle and a pan is nothing at all. Rebuilding the overlay here made every wheel
        // step of a pan re-create thousands of handles. Only arc handles carry their size in
        // geometry and are redrawn when the zoom changes.
        if (zoomLevel !== overlayZoom) {
            overlayZoom = zoomLevel;
            handlesOverlay.style.setProperty('--vk', 1 / zoomLevel);
            if (overlayGroup && overlayVs !== 1) overlayGroup.style.setProperty('--vk', overlayVs / zoomLevel);
            for (const o of multiOutlines) if (o.vs !== 1) o.g.style.setProperty('--vk', o.vs / zoomLevel);
            if (selectedPath && !dragMode && arcDoms.length) drawHandles();
        }
        // Layout is read once per frame, not once per wheel event (several can arrive in a frame,
        // and each read right after the transform/--vk write above forced a full layout).
        if (!viewportRaf) viewportRaf = requestAnimationFrame(() => {
            viewportRaf = 0;
            positionDrawToolbar();
            if (handleCull && selectedPath && !dragMode) {
                // Scrolled past the handles that were built, or zoomed in so far that most of
                // them are now off screen: build the set for this view.
                const v = handleViewRect(0), c = handleCull;
                if (v && (v.x0 < c.x0 || v.y0 < c.y0 || v.x1 > c.x1 || v.y1 > c.y1 || (c.x1 - c.x0) > 6 * (v.x1 - v.x0))) drawHandles();
            }
        });
    }

    // Pin the floating Draw Tools toolbar just outside the artboard's left edge, so it
    // tracks the canvas as it zooms/pans rather than hugging the layers panel. Clamped
    // to the viewport's left edge so it stays visible when the canvas overflows.
    function positionDrawToolbar() {
        const bar = document.getElementById('draw-toolbar');
        if (!bar) return;
        const s = getSvg();
        // No artboard yet → keep the toolbar hidden (nothing to draw on).
        if (!s) { bar.classList.add('hidden'); bar.classList.remove('flex'); return; }
        bar.classList.remove('hidden'); bar.classList.add('flex');
        const gap = 12;
        const vp = document.getElementById('viewport-area').getBoundingClientRect();
        const cr = s.getBoundingClientRect();

        // Horizontal: pin just outside the artboard's left edge, clamped on-screen.
        const left = Math.max(gap, cr.left - vp.left - bar.offsetWidth - gap);
        bar.style.left = `${left}px`;

        // Vertical: bind to the artboard's top edge, but keep it inside the
        // canvas span (never above its top, never below its bottom) and clamp to
        // the viewport so it stays visible when the top scrolls out of view.
        const barH = bar.offsetHeight;
        const topRel = cr.top - vp.top;
        const bottomRel = cr.bottom - vp.top;
        const maxTop = Math.min(bottomRel - barH - gap, vp.height - barH - gap);
        const top = Math.max(gap, Math.min(topRel, maxTop));
        bar.style.top = `${top}px`;
    }

    // =============================================================
    //  EVENT WIRING
    // =============================================================
    // Is the user typing text here? (Sliders, checkboxes and colour wells are not text entry.)
    function isTextEntry(el) {
        if (!el) return false;
        if (el.tagName === 'TEXTAREA' || el.isContentEditable) return true;
        if (el.tagName !== 'INPUT') return false;
        return !['checkbox', 'radio', 'range', 'color', 'button', 'submit', 'reset', 'file', 'image'].includes((el.type || '').toLowerCase());
    }
    // The close function of the top-most open dialog/overlay, or null when none is open.
    function topModalCloser() {
        const open = (id) => { const m = document.getElementById(id); return m && !m.classList.contains('hidden'); };
        if (dialogIsOpen()) return () => closeAppDialog(true);
        if (open('help-modal')) return closeHelp;
        if (open('changelog-modal')) return closeChangelog;
        if (open('cheatsheet-modal')) return closeCheatSheet;
        if (open('export-modal')) return closeExportModal;
        if (open('saved-panel')) return closeSavedPanel;
        return null;
    }

    function registerGlobalEvents() {
        // Selection + shape-drag start (Pointer / Node modes)
        svgSandbox.addEventListener('mousedown', (e) => {
            if (isPanTrigger(e)) return;                    // let the viewport pan instead
            if (currentMode !== 'select' && currentMode !== 'node') return;
            const el = shapeFromTarget(e.target);
            if (!el) return;
            e.stopPropagation();
            didShapeInteract = true;
            if (currentMode === 'node') hideModeNotice();

            // Shift-click toggles this shape in/out of the selection (no drag)
            if (e.shiftKey && currentMode === 'select') { toggleInSelection(el); return; }

            // If this shape is part of a multi-selection, drag the WHOLE group together
            if (selection.length > 1 && selection.includes(el)) {
                const u = clientToSvgUser(e.clientX, e.clientY);
                groupDragStart = { ux: u.x, uy: u.y, items: selection.map(s => { const ps = parentSpace(s); return { el: s, st: getTransformState(s), fromUser: ps && ps.fromUser }; }) };
                dragMode = 'group';
                armDrag(e);
                refreshSnapTargets();          // targets reflect geometry before the group moves
                HistoryManager.begin(true);
                return;
            }

            // Otherwise select just this one and start a single-shape move
            if (selectedPath !== el || selection.length > 1) {
                selectElement(el);          // clears any node sub-selection internally
            } else if (selectedHandle || selectedSegment) {
                // Same element already selected, but a node/segment was sub-selected → clicking the
                // body clears it so the next Delete removes the whole element, not just the node.
                selectedHandle = null;
                clearSegmentSelection();
                drawHandles();
            }
            const u = clientToSvgUser(e.clientX, e.clientY);
            const ps = parentSpace(selectedPath);
            shapeDragStart = { ux: u.x, uy: u.y, st: getTransformState(selectedPath), fromUser: ps && ps.fromUser, toUser: ps && ps.toUser };
            dragMode = 'shape';
            armDrag(e);
            refreshSnapTargets();              // targets reflect geometry before the element moves
            HistoryManager.begin(true);
        });

        // Clicks: draw-tool creation + empty artboard selects the CANVAS
        svgSandbox.addEventListener('click', (e) => {
            if (currentMode.startsWith('draw-')) { handleCanvasClick(e); return; }
            if (didMarquee) { didMarquee = false; return; }
            didShapeInteract = false;
            const el = shapeFromTarget(e.target);
            if (el) return;                 // shape selection handled on mousedown
            e.stopPropagation();
            selectCanvas();                 // clicked empty artboard → select the canvas
        });

        // Double-click: Pointer mode adds a node on a straight line; Node mode selects the segment
        svgSandbox.addEventListener('dblclick', (e) => {
            if (currentMode === 'node') {
                if (selectSegmentAt(e.clientX, e.clientY)) { e.preventDefault(); e.stopPropagation(); }
            } else if (currentMode === 'select') {
                if (tryInsertNodeAt(e.clientX, e.clientY)) { e.preventDefault(); e.stopPropagation(); }
            }
        });

        // Click on the grey area outside the artboard → deselect everything
        document.getElementById('viewport-area').addEventListener('click', (e) => {
            if (didMarquee) { didMarquee = false; return; }
            if (didShapeInteract) { didShapeInteract = false; return; }
            if (svgSandbox.contains(e.target)) return;      // handled above
            if (e.target.closest('#handles-overlay')) return; // clicked a handle
            clearSelection();
            clearCanvasSelection();
        });

        // Right-click context menu
        const viewportArea = document.getElementById('viewport-area');
        viewportArea.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            if (e.ctrlKey || e.metaKey) return;            // Ctrl/Cmd is the pan modifier, not a menu trigger
            const el = shapeFromTarget(e.target);
            if (el) selectElement(el);
            if (selectedPath) {
                contextMenu.style.left = `${e.clientX}px`;
                contextMenu.style.top = `${e.clientY}px`;
                contextMenu.classList.remove('hidden');
                ctxDeleteNode.classList.toggle('hidden', !(selectedHandle && selectedHandle.kind === 'anchor' && selectedPath.tagName === 'path'));
                ctxConvertPath.classList.toggle('hidden', !isConvertibleShape(selectedPath));
            }
        });
        // Capture phase so a bubble-phase stopPropagation (e.g. empty-artboard click) can't keep the
        // menu open. Right-click emits `contextmenu`, not `click`, so this never closes it on open.
        document.addEventListener('click', () => contextMenu.classList.add('hidden'), true);

        ctxDeleteNode.addEventListener('click', () => deleteSelectedAnchor());
        ctxDeleteElement.addEventListener('click', () => { HistoryManager.record(); deleteSelectedElement(); });
        ctxDuplicateElement.addEventListener('click', duplicateSelected);
        ctxConvertPath.addEventListener('click', convertSelectedShapeToPath);
        ctxBringFront.addEventListener('click', () => { if (!selectedPath) return; HistoryManager.record(); selectedPath.parentNode.appendChild(selectedPath); drawHandles(); syncCanvasDataUI(); showToast('Moved to front'); });
        ctxSendBack.addEventListener('click', () => { if (!selectedPath) return; HistoryManager.record(); const p = selectedPath.parentNode; p.insertBefore(selectedPath, p.firstChild); drawHandles(); syncCanvasDataUI(); showToast('Moved to back'); });

        // Wheel zoom / pan
        viewportArea.addEventListener('wheel', (e) => {
            // The Saved Images panel is an overlay inside the viewport — let it scroll natively
            // instead of hijacking the wheel to pan/zoom the canvas.
            if (e.target.closest('#saved-panel')) return;
            e.preventDefault();
            if (e.altKey && (selectedPath || selection.length)) { scaleSelection(Math.exp(-e.deltaY * 0.0015)); return; }
            if (e.ctrlKey) adjustZoom(Math.exp(-e.deltaY * zoomRate(e.shiftKey)));
            else { panX -= e.deltaX / zoomLevel; panY -= e.deltaY / zoomLevel; updateViewportScale(); }
        }, { passive: false });

        // Keyboard
        window.addEventListener('keydown', (e) => {
            const focused = document.activeElement;
            const typing = isTextEntry(focused);

            // Escape always works: it closes the top dialog first, wherever the focus is.
            if (e.key === 'Escape') {
                const closeTop = topModalCloser();
                if (closeTop) { closeTop(); return; }
                if (typing) { focused.blur(); return; }        // leave the field; keep the selection
                if (currentMode === 'draw-path') finishDrawingPath();
                else if (currentMode === 'draw-arc') finishDrawingArc(false);
                else if ((currentMode === 'draw-rect' || currentMode === 'draw-circle' || currentMode === 'draw-ellipse' || currentMode === 'draw-line') && drawingPoints.length) { drawingPoints = []; lineStartSnap = null; clearHandlesOverlay(); showToast('Drawing cancelled'); }
                else { clearSelection(); clearCanvasSelection(); switchCurrentEditorMode('select'); }
                return;
            }

            // Enter in a one-line field commits it and hands the keyboard back to the canvas,
            // so the next Ctrl/Cmd+Z undoes that edit rather than the text typed to make it.
            if (e.key === 'Enter' && typing && focused.tagName === 'INPUT') { focused.blur(); return; }

            // Undo/redo (Ctrl/Cmd+Z, Ctrl/Cmd+Y, Cmd+Shift+Z). In a text field the browser's own
            // text undo applies instead; under a dialog or mid-drag the canvas is not touched.
            const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
            if (mod && (k === 'z' || k === 'y')) {
                if (typing) return;
                e.preventDefault();
                if (topModalCloser() || dragMode) return;
                if (k === 'y' || e.shiftKey) HistoryManager.redoAction(); else HistoryManager.undoAction();
                return;
            }

            // Every other shortcut acts on the canvas: not while a dialog is open or a control has focus.
            if (topModalCloser()) return;
            if (focused && (focused.tagName === 'INPUT' || focused.tagName === 'TEXTAREA' || focused.tagName === 'SELECT')) return;

            if (e.key === 'Delete' || e.key === 'Backspace') {
                e.preventDefault();
                if (selection.length > 1) {
                    HistoryManager.record(); const n = selection.length; selection.forEach(el => el.remove()); clearSelection(); syncCanvasDataUI(); showToast(`Deleted ${n} layers`);
                } else if (selectedSegment && selectedPath && selectedPath.tagName === 'path') {
                    deleteSelectedSegment();                    // delete the double-clicked segment
                } else if (selectedHandle && selectedHandle.kind === 'anchor' && selectedPath && selectedPath.tagName === 'path') {
                    deleteSelectedAnchor();                     // delete just the node
                } else if (selectedPath) {
                    HistoryManager.record(); deleteSelectedElement();
                } else if (canvasSelected) {
                    promptClearCanvas();                        // Canvas selected → confirm before clearing
                }
                return;
            }
            if (e.key === 'Enter' && currentMode === 'draw-path') { e.preventDefault(); finishDrawingPath(); return; }
            if (e.key === 'Enter' && currentMode === 'draw-arc') { e.preventDefault(); finishDrawingArc(false); return; }
            if (['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.key) && (selectedPath || selection.length > 1)) {
                e.preventDefault();
                // One undo step per press, however long the key is held: the step opens here
                // and closes on keyup (auto-repeat used to record a full snapshot per repeat).
                if (!e.repeat) HistoryManager.commitLive();   // never folded into an edit that is still open
                HistoryManager.beginLive();
                if (selection.length > 1) nudgeSelection(e.key, e.shiftKey ? 10 : 1);
                else nudgeSelectedElement(e.key, e.shiftKey ? 10 : 1);
                nudgeOpen = true;
                return;
            }
        });
        let nudgeOpen = false;
        window.addEventListener('keyup', (e) => {
            if (nudgeOpen && e.key.startsWith('Arrow')) { nudgeOpen = false; HistoryManager.commitLive(); }
        });

        // Sidebar collapse / restore
        const rightSidebar = document.getElementById('right-sidebar');
        const btnRestoreSidebar = document.getElementById('btn-restore-sidebar');
        document.getElementById('btn-collapse-sidebar').addEventListener('click', () => {
            rightSidebar.style.width='0px'; rightSidebar.style.minWidth='0px'; rightSidebar.style.borderLeftWidth='0px';
            btnRestoreSidebar.classList.remove('hidden'); showToast('Panel hidden');
        });
        btnRestoreSidebar.addEventListener('click', () => {
            rightSidebar.style.width='360px'; rightSidebar.style.minWidth='360px'; rightSidebar.style.borderLeftWidth='1px';
            btnRestoreSidebar.classList.add('hidden'); showToast('Panel shown');
        });

        // Left sidebar collapse / restore
        const leftSidebar = document.getElementById('left-sidebar');
        const btnRestoreLeft = document.getElementById('btn-restore-left');
        document.getElementById('btn-collapse-left').addEventListener('click', () => {
            leftSidebar.style.width='0px'; leftSidebar.style.minWidth='0px'; leftSidebar.style.borderRightWidth='0px';
            btnRestoreLeft.classList.remove('hidden'); showToast('Panel hidden');
        });
        btnRestoreLeft.addEventListener('click', () => {
            leftSidebar.style.width='288px'; leftSidebar.style.minWidth='288px'; leftSidebar.style.borderRightWidth='1px';
            btnRestoreLeft.classList.add('hidden'); showToast('Panel shown');
        });

        // Keep the floating Draw Tools toolbar pinned to the canvas edge as the
        // viewport resizes (window resize, sidebar collapse animation) or the
        // artboard size changes (new/loaded image).
        const ro = new ResizeObserver(() => { positionDrawToolbar(); recomputeMaxZoom(); });
        ro.observe(document.getElementById('viewport-area'));
        ro.observe(svgSandbox);
        window.addEventListener('resize', () => { positionDrawToolbar(); recomputeMaxZoom(); });

        // Ctrl/Cmd + drag (or middle-mouse drag) to pan the viewport — mirrors Ctrl + wheel for zoom
        viewportArea.addEventListener('mousedown', (e) => {
            if (isPanTrigger(e)) { e.preventDefault(); dragMode = 'pan'; dragStartX = e.clientX - panX * zoomLevel; dragStartY = e.clientY - panY * zoomLevel; viewportArea.style.cursor = 'grabbing'; return; }
            if (currentMode !== 'select') return;
            if (dragMode) return;                              // a shape/handle already grabbed
            if (e.target.closest('#handles-overlay')) return;  // clicked a resize/node handle
            marquePending = { x: e.clientX, y: e.clientY };     // may become a marquee on move
        });

        window.addEventListener('mousemove', handleGlobalMove);
        window.addEventListener('mouseup', handleDragEnd);

        // Warn before leaving while edits are not in Saved Images yet (a save is still queued or
        // in flight, or it failed). Once the autosave has written them there is nothing to lose.
        window.addEventListener('beforeunload', (e) => {
            // An edit still open in a properties field (typed, not yet confirmed) counts: closing
            // it marks the drawing edited and queues its save. So does a path being drawn.
            HistoryManager.commitLive();
            if (documentDirty || drawingPoints.length) { e.preventDefault(); e.returnValue = ''; }
        });

        // Zoom controls
        document.getElementById('btn-zoom-in').addEventListener('click', () => adjustZoom(1.2));
        document.getElementById('btn-zoom-out').addEventListener('click', () => adjustZoom(1 / 1.2));
        document.getElementById('btn-zoom-fit').addEventListener('click', zoomToFit);

        // Tabs
        document.getElementById('tab-btn-properties').addEventListener('click', () => toggleEditorTab('properties'));
        document.getElementById('tab-btn-code').addEventListener('click', () => toggleEditorTab('code'));

        // Theme toggle (sun / moon, top-right)
        document.getElementById('btn-theme-toggle').addEventListener('click', toggleTheme);

        // Utility toggles
        document.getElementById('grid-toggle').addEventListener('change', (e) => {
            const v = document.getElementById('viewport-area');
            e.target.checked ? v.classList.add('grid-bg') : v.classList.remove('grid-bg');
        });
        // Outline view is purely a display mode: a class on the sandbox restyles the shapes
        // through CSS (see vs.css), so the drawing's own attributes and styles are never touched.
        document.getElementById('outline-toggle').addEventListener('change', (e) => {
            svgSandbox.classList.toggle('outline-mode', e.target.checked);
        });

        // Tools
        toolSelect.addEventListener('click', () => switchCurrentEditorMode('select'));
        toolNodes.addEventListener('click', () => switchCurrentEditorMode('node'));

        // Floating draw toolbar (Path / Line / Arc / Rectangle / Circle / Ellipse).
        // The tooltip is a single fixed element on <body> so it's never clipped by the canvas
        // viewport's overflow and always sits above the left sidebar, even when the toolbar
        // hugs the left edge.
        const drawTip = document.createElement('div');
        drawTip.id = 'draw-tooltip';
        document.body.appendChild(drawTip);
        const hideDrawTip = () => { drawTip.style.display = 'none'; };
        document.querySelectorAll('.draw-tool-btn').forEach(btn => {
            btn.addEventListener('click', () => { hideDrawTip(); switchCurrentEditorMode(btn.dataset.draw); });
            btn.addEventListener('mouseenter', () => {
                drawTip.textContent = btn.dataset.tip || '';
                const r = btn.getBoundingClientRect();
                drawTip.style.display = 'block';
                drawTip.style.left = (r.left - 8) + 'px';          // 8px gap to the left of the icon
                drawTip.style.top = (r.top + r.height / 2) + 'px';
                drawTip.style.transform = 'translate(-100%, -50%)'; // fully left of the icon, vertically centred
            });
            btn.addEventListener('mouseleave', hideDrawTip);
        });

        // "Dismiss" on the tool-hint ribbon → hide now and never show again (persisted)
        document.getElementById('mode-notice-dismiss').addEventListener('click', (e) => {
            e.stopPropagation();
            try { localStorage.setItem('vs_hideModeHints', '1'); } catch (_) {}
            hideModeNotice();
            showToast('Tool hints hidden');
        });
        btnUndo.addEventListener('click', () => HistoryManager.undoAction());
        btnRedo.addEventListener('click', () => HistoryManager.redoAction());

        // Property inputs
        propColorInput.addEventListener('input', (e) => { if (!selectedPath) return; HistoryManager.beginLive(); selectedPath.setAttribute('fill', e.target.value); propColorHex.value = e.target.value.toUpperCase(); syncLiveCode(); syncCanvasDataUI(); });
        propColorInput.addEventListener('change', () => HistoryManager.commitLive());
        propColorHex.addEventListener('change', (e) => {
            if (!selectedPath) return;
            let v = e.target.value.trim();
            if (v.toLowerCase() === 'none') { HistoryManager.record(); selectedPath.setAttribute('fill','none'); syncLiveCode(); syncCanvasDataUI(); return; }
            if (!v.startsWith('#')) v = '#' + v;
            if (/^#[0-9A-F]{6}$/i.test(v) || /^#[0-9A-F]{3}$/i.test(v)) { HistoryManager.record(); selectedPath.setAttribute('fill', v); propColorInput.value = toHexColor(v) || '#ffffff'; syncLiveCode(); syncCanvasDataUI(); }
            else e.target.value = (selectedPath.getAttribute('fill') || '#ffffff').toUpperCase();
        });
        propStrokeColor.addEventListener('input', (e) => { if (!selectedPath) return; HistoryManager.beginLive(); selectedPath.setAttribute('stroke', e.target.value); syncLiveCode(); syncCanvasDataUI(); });
        propStrokeColor.addEventListener('change', () => HistoryManager.commitLive());
        propStrokeWidth.addEventListener('input', (e) => { if (!selectedPath) return; HistoryManager.beginLive(); selectedPath.setAttribute('stroke-width', e.target.value); syncLiveCode(); });
        propStrokeWidth.addEventListener('change', () => HistoryManager.commitLive());
        propStrokeDash.addEventListener('input', (e) => { if (!selectedPath) return; HistoryManager.beginLive(); if (e.target.value.trim()) selectedPath.setAttribute('stroke-dasharray', e.target.value); else selectedPath.removeAttribute('stroke-dasharray'); syncLiveCode(); });
        propStrokeDash.addEventListener('change', () => HistoryManager.commitLive());
        propStrokeDash.addEventListener('blur', () => HistoryManager.commitLive());
        propOpacity.addEventListener('input', (e) => { if (!selectedPath) return; HistoryManager.beginLive(); selectedPath.setAttribute('opacity', e.target.value); syncLiveCode(); });
        propOpacity.addEventListener('change', () => HistoryManager.commitLive());
        propRotate.addEventListener('change', () => HistoryManager.commitLive());
        propRotate.addEventListener('input', (e) => {
            if (!selectedPath) return; HistoryManager.beginLive();
            const shown = parseFloat(e.target.value); rotateVal.innerText = `${Math.round(shown)}°`;
            setTransformState(selectedPath, { deg: rotationFromShown(shown, getTransformState(selectedPath).base) });
            drawHandles(); syncLiveCode();
        });

        document.getElementById('btn-export').addEventListener('click', openExportModal);
        setupExportModal();

        // Raw Code tab: Ctrl/Cmd + S applies the edited XML
        liveCodeInspector.addEventListener('keydown', (e) => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); applyCodeEdit(); }
        });
    }

    function duplicateSelected() {
        if (!selectedPath) return;
        HistoryManager.record();
        const clone = selectedPath.cloneNode(true);
        unmarkSelected(clone);
        clone.id = (selectedPath.id.split('-')[0] || 'layer') + '-' + generateId().split('-')[1];
        // The copy goes next to the original (same group, so the same surrounding transforms)
        // and keeps its rotation, scale, pivot and base transform; it is only moved, by 15
        // units on the artboard, so the geometry stays intact.
        (selectedPath.parentNode || getSvg()).appendChild(clone);
        moveByUser(clone, 15, 15);
        syncCanvasDataUI();
        selectElement(clone);
        showToast('Element duplicated');
    }

    function nudgeSelectedElement(key, amt) {
        if (!selectedPath) return;
        const d = nudgeDelta(key, amt);
        moveByUser(selectedPath, d.x, d.y);
        drawHandles(); syncLiveCode(); syncCanvasDataUI();
    }

    function applyFillNone()   { if (!selectedPath) return; HistoryManager.record(); selectedPath.setAttribute('fill','none'); propColorHex.value='NONE'; syncLiveCode(); syncCanvasDataUI(); }
    function applyStrokeNone() { if (!selectedPath) return; HistoryManager.record(); selectedPath.setAttribute('stroke','none'); syncLiveCode(); syncCanvasDataUI(); }

    function toggleEditorTab(tab) {
        const bp = document.getElementById('tab-btn-properties'), bc = document.getElementById('tab-btn-code');
        const pp = document.getElementById('panel-properties'), pc = document.getElementById('panel-code');
        const on = 'flex-1 py-3 text-xs font-semibold text-center text-emerald-400 border-b-2 border-emerald-500 bg-zinc-950/20';
        const off = 'flex-1 py-3 text-xs font-semibold text-center text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800/30 transition';
        if (tab === 'properties') { bp.className = on; bc.className = off; pp.classList.remove('hidden'); pc.classList.add('hidden'); }
        else { bc.className = on; bp.className = off; pc.classList.remove('hidden'); pp.classList.add('hidden'); }
    }

    function switchCurrentEditorMode(mode) {
        currentMode = mode;
        const noticeBar = document.getElementById('mode-notice-bar');
        const noticeText = document.getElementById('mode-notice-text');
        const base = 'px-3 h-8 rounded-lg text-xs font-medium flex items-center gap-1.5 transition shrink-0 text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/50';
        const active = 'px-3 h-8 rounded-lg text-xs font-medium flex items-center gap-1.5 transition shrink-0 bg-emerald-500 text-zinc-950';
        [toolSelect, toolNodes].forEach(b => b.className = base);
        // Floating draw toolbar: highlight the button matching the active mode.
        const drawBtnBase = 'draw-tool-btn w-9 h-9 rounded-lg flex items-center justify-center transition text-sm text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800/70';
        const drawBtnActive = 'draw-tool-btn w-9 h-9 rounded-lg flex items-center justify-center transition text-sm bg-emerald-500 text-zinc-950 shadow-sm shadow-emerald-500/20';
        document.querySelectorAll('.draw-tool-btn').forEach(b => b.className = (b.dataset.draw === mode) ? drawBtnActive : drawBtnBase);
        noticeBar.classList.add('hidden');
        drawingPoints = []; penAttach = null;
        clearSegmentSelection();

        if (mode === 'select') {
            toolSelect.className = active;
            refreshSnapTargets();          // weld targets available for whole-element drags
            if (selectedPath) { buildHandles(selectedPath); drawHandles(); }
            else if (canvasSelected) drawCanvasHandles();
            else clearHandlesOverlay();
        } else if (mode === 'node') {
            clearCanvasSelection();
            if (!selectedPath) { triggerAlert('No Selection', 'Select an element first, then switch to Node Sculptor to edit its points.'); switchCurrentEditorMode('select'); return; }
            toolNodes.className = active;
            refreshSnapTargets();          // weld targets available for node drags
            noticeText.innerText = 'Node Sculptor: drag red dots to reshape · blue dots bend curves · amber diamonds resize arcs · double-click a segment to change its type';
            showModeNotice();
            buildHandles(selectedPath); drawHandles();
        } else {
            clearCanvasSelection();
            clearHandlesOverlay();
            if (mode === 'draw-path')    { refreshSnapTargets(); noticeText.innerText = 'Path Tool: click to place points · click an existing node (square) to connect · click the first point or another end to close · Esc/Enter to finish'; }
            if (mode === 'draw-line')    { refreshSnapTargets(); noticeText.innerText = 'Line: click the start, move, then click the end · snap onto another line to join them into a path · Esc to cancel'; }
            if (mode === 'draw-arc')     { refreshSnapTargets(); noticeText.innerText = 'Arc Tool: click points to chain arcs · snap to existing nodes to connect · click the first point or another end to close · Esc/Enter to finish'; }
            if (mode === 'draw-rect')    { noticeText.innerText = 'Rectangle: click to set a corner, move the mouse, then click again to finish · Esc to cancel'; }
            if (mode === 'draw-circle')  { noticeText.innerText = 'Circle: click to set the center, move the mouse, then click again to set the radius · Esc to cancel'; }
            if (mode === 'draw-ellipse') { noticeText.innerText = 'Ellipse: click to set the center, move the mouse, then click again to set the size · Esc to cancel'; }
            showModeNotice();
        }
        showToast(`Tool: ${mode.replace('-', ' ').toUpperCase()}`);
    }

    async function copyCurrentCode() {
        const text = liveCodeInspector.value;
        try { await navigator.clipboard.writeText(text); showToast('Raw XML copied'); }
        catch { liveCodeInspector.select(); try { document.execCommand('copy'); } catch (_) {} showToast('Copied'); }
    }

    // Build a clean, self-contained SVG string (editor chrome stripped) plus its
    // natural pixel dimensions — shared by both the SVG and PNG export paths.
    // raster=true (PNG): the root gets plain pixel dimensions so every browser can rasterise it.
    function buildExportSvg(raster) {
        const mainSvg = getSvg();
        if (!mainSvg) return null;
        // Work on a copy; the live drawing (and its selection) is left alone. The copy keeps
        // every class and style attribute — files from Illustrator/Inkscape carry their colours
        // there, and a layer hidden with the eye icon (display:none) stays hidden in the export.
        // Only the editor's own selection mark is removed.
        const clone = mainSvg.cloneNode(true);
        [clone, ...clone.getElementsByClassName('canvas-selected')].forEach(unmarkSelected);

        // Resolve natural dimensions: explicit width/height, else viewBox extent, else 500.
        const vb = (mainSvg.getAttribute('viewBox') || '').split(/[ ,]+/).map(Number);
        const width  = parseFloat(mainSvg.getAttribute('width'))  || (vb.length === 4 ? vb[2] : 0) || 500;
        const height = parseFloat(mainSvg.getAttribute('height')) || (vb.length === 4 ? vb[3] : 0) || 500;
        // Guarantee an intrinsic size so <img> rasterizes the SVG correctly for PNG — using the
        // size the file originally declared (units and all) when there is one.
        clone.setAttribute('width', (!raster && clone.getAttribute('data-vs-width')) || width);
        clone.setAttribute('height', (!raster && clone.getAttribute('data-vs-height')) || height);
        clone.removeAttribute('data-vs-width'); clone.removeAttribute('data-vs-height');

        const svgString = new XMLSerializer().serializeToString(clone);

        return { svgString, width, height };
    }

    function downloadBlob(blob, filename) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = filename;
        document.body.appendChild(a); a.click(); document.body.removeChild(a);
        URL.revokeObjectURL(url);
    }

    function triggerSVGDownload() {
        const built = buildExportSvg();
        if (!built) { triggerAlert('Empty Workspace', 'Nothing loaded to export yet.'); return; }
        const blob = new Blob([built.svgString], { type: 'image/svg+xml;charset=utf-8' });
        downloadBlob(blob, 'sculpted_vector_drawing.svg');
        showToast('Clean SVG downloaded');
    }

    // Rasterize the clean SVG onto a canvas and download as PNG.
    function triggerPNGDownload(scale, bgColor, explicitSize = null) {
        const built = buildExportSvg(true);
        if (!built) { triggerAlert('Empty Workspace', 'Nothing loaded to export yet.'); return; }
        const outW = explicitSize ? Math.max(1, Math.round(explicitSize.w)) : Math.max(1, Math.round(built.width  * scale));
        const outH = explicitSize ? Math.max(1, Math.round(explicitSize.h)) : Math.max(1, Math.round(built.height * scale));

        // base64 data URL avoids canvas tainting from blob-URL edge cases across browsers.
        const dataUrl = 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(built.svgString)));
        const img = new Image();
        img.onload = () => {
            const canvas = document.createElement('canvas');
            canvas.width = outW; canvas.height = outH;
            const ctx = canvas.getContext('2d');
            if (bgColor) { ctx.fillStyle = bgColor; ctx.fillRect(0, 0, outW, outH); }
            ctx.drawImage(img, 0, 0, outW, outH);
            canvas.toBlob((blob) => {
                if (!blob) { triggerAlert('Export Failed', 'Could not rasterize the drawing to PNG.'); return; }
                downloadBlob(blob, 'sculpted_vector_drawing.png');
                showToast(`PNG downloaded (${outW}×${outH})`);
            }, 'image/png');
        };
        img.onerror = () => triggerAlert('Export Failed', 'Could not load the drawing for PNG conversion.');
        img.src = dataUrl;
    }

    // ---- Export modal (format picker + PNG options) ----
    const ExportUI = {
        format: 'svg',
        scale: 2,
        scaleMode: 'preset',
        customMode: 'percent',
        customPercent: 100,
        customWidth: '',
        customHeight: '',
        bg: 'transparent',
        color: '#ffffff'
    };

    function getExportBaseDims() {
        if (!getSvg()) return { w: 0, h: 0 };
        const s = getSvg();
        const vb = (s.getAttribute('viewBox') || '').split(/[ ,]+/).map(Number);
        const w = parseFloat(s.getAttribute('width')) || (vb.length === 4 ? vb[2] : 0) || 500;
        const h = parseFloat(s.getAttribute('height')) || (vb.length === 4 ? vb[3] : 0) || 500;
        return { w, h };
    }

    function resolveExportPngSize(base) {
        if (ExportUI.scaleMode !== 'custom') {
            return {
                w: Math.max(1, Math.round(base.w * ExportUI.scale)),
                h: Math.max(1, Math.round(base.h * ExportUI.scale))
            };
        }

        if (ExportUI.customMode === 'percent') {
            const pctRaw = Number(ExportUI.customPercent);
            const pct = Number.isFinite(pctRaw) && pctRaw > 0 ? pctRaw : 100;
            const k = pct / 100;
            return {
                w: Math.max(1, Math.round(base.w * k)),
                h: Math.max(1, Math.round(base.h * k))
            };
        }

        const aspect = base.w > 0 ? (base.h / base.w) : 1;
        const wRaw = Number(ExportUI.customWidth);
        const hRaw = Number(ExportUI.customHeight);
        const hasW = Number.isFinite(wRaw) && wRaw > 0;
        const hasH = Number.isFinite(hRaw) && hRaw > 0;

        let w = hasW ? wRaw : null;
        let h = hasH ? hRaw : null;

        if (!hasW && !hasH) {
            return {
                w: Math.max(1, Math.round(base.w)),
                h: Math.max(1, Math.round(base.h))
            };
        }
        if (!hasW) w = h / aspect;
        if (!hasH) h = w * aspect;

        return {
            w: Math.max(1, Math.round(w)),
            h: Math.max(1, Math.round(h))
        };
    }

    function openExportModal() {
        if (!getSvg()) { triggerAlert('Empty Workspace', 'Nothing loaded to export yet.'); return; }
        refreshExportUI();
        document.getElementById('export-modal').classList.remove('hidden');
    }
    function closeExportModal() { document.getElementById('export-modal').classList.add('hidden'); }

    function refreshExportUI() {
        const activeCls = ['bg-emerald-500', 'text-zinc-950', 'border-emerald-500'];
        const idleCls   = ['bg-zinc-800', 'text-zinc-300', 'border-zinc-700', 'hover:bg-zinc-700'];
        const setSeg = (btn, on) => {
            btn.classList.remove(...activeCls, ...idleCls);
            btn.classList.add(...(on ? activeCls : idleCls));
        };
        document.querySelectorAll('.export-fmt-btn').forEach(b => setSeg(b, b.dataset.fmt === ExportUI.format));
        document.querySelectorAll('.export-scale-btn').forEach((b) => {
            const isCustomBtn = b.dataset.scale === 'custom';
            const isOn = isCustomBtn ? ExportUI.scaleMode === 'custom' : (ExportUI.scaleMode === 'preset' && +b.dataset.scale === ExportUI.scale);
            setSeg(b, isOn);
        });
        document.querySelectorAll('.export-custom-mode-btn').forEach(b => setSeg(b, b.dataset.customMode === ExportUI.customMode));
        document.querySelectorAll('.export-bg-btn').forEach(b => setSeg(b, b.dataset.bg === ExportUI.bg));

        const isPng = ExportUI.format === 'png';
        document.getElementById('export-png-options').classList.toggle('hidden', !isPng);
        document.getElementById('export-svg-note').classList.toggle('hidden', isPng);
        document.getElementById('export-bg-color-row').classList.toggle('hidden', ExportUI.bg !== 'color');
        document.getElementById('export-custom-size').classList.toggle('hidden', ExportUI.scaleMode !== 'custom');
        document.getElementById('export-custom-percent-row').classList.toggle('hidden', ExportUI.customMode !== 'percent');
        document.getElementById('export-custom-dims-row').classList.toggle('hidden', ExportUI.customMode !== 'size');

        // Live output-size readout.
        const dims = getExportBaseDims();
        const out = resolveExportPngSize(dims);
        document.getElementById('export-size-label').textContent = `${out.w} × ${out.h}`;

        const pctInput = document.getElementById('export-custom-percent');
        const widthInput = document.getElementById('export-custom-width');
        const heightInput = document.getElementById('export-custom-height');
        pctInput.value = String(ExportUI.customPercent);
        widthInput.value = ExportUI.customWidth;
        heightInput.value = ExportUI.customHeight;
    }

    function setupExportModal() {
        document.querySelectorAll('.export-fmt-btn').forEach(b =>
            b.addEventListener('click', () => { ExportUI.format = b.dataset.fmt; refreshExportUI(); }));
        document.querySelectorAll('.export-scale-btn').forEach(b =>
            b.addEventListener('click', () => {
                if (b.dataset.scale === 'custom') {
                    ExportUI.scaleMode = 'custom';
                } else {
                    ExportUI.scaleMode = 'preset';
                    ExportUI.scale = +b.dataset.scale;
                }
                refreshExportUI();
            }));
        document.querySelectorAll('.export-custom-mode-btn').forEach(b =>
            b.addEventListener('click', () => { ExportUI.customMode = b.dataset.customMode; refreshExportUI(); }));
        document.querySelectorAll('.export-bg-btn').forEach(b =>
            b.addEventListener('click', () => { ExportUI.bg = b.dataset.bg; refreshExportUI(); }));

        const percentInput = document.getElementById('export-custom-percent');
        const widthInput = document.getElementById('export-custom-width');
        const heightInput = document.getElementById('export-custom-height');
        percentInput.addEventListener('input', (e) => {
            const v = Number(e.target.value);
            if (Number.isFinite(v) && v > 0) ExportUI.customPercent = Math.round(v);
            refreshExportUI();
        });
        widthInput.addEventListener('input', (e) => {
            const raw = e.target.value.trim();
            ExportUI.customWidth = raw === '' ? '' : String(Math.max(1, Math.round(Number(raw) || 0)));
            refreshExportUI();
        });
        heightInput.addEventListener('input', (e) => {
            const raw = e.target.value.trim();
            ExportUI.customHeight = raw === '' ? '' : String(Math.max(1, Math.round(Number(raw) || 0)));
            refreshExportUI();
        });

        const colorInput = document.getElementById('export-bg-color');
        const colorText  = document.getElementById('export-bg-color-text');
        colorInput.addEventListener('input', (e) => { ExportUI.color = e.target.value; colorText.value = e.target.value.toUpperCase(); });
        colorText.addEventListener('input', (e) => {
            let v = e.target.value.trim(); if (v && !v.startsWith('#')) v = '#' + v;
            if (/^#[0-9A-F]{6}$/i.test(v) || /^#[0-9A-F]{3}$/i.test(v)) { ExportUI.color = v; colorInput.value = v; }
        });

        document.getElementById('export-confirm').addEventListener('click', () => {
            closeExportModal();
            if (ExportUI.format === 'png') {
                const out = resolveExportPngSize(getExportBaseDims());
                triggerPNGDownload(ExportUI.scale, ExportUI.bg === 'color' ? ExportUI.color : null, out);
            } else {
                triggerSVGDownload();
            }
        });
    }

    // =============================================================
    //  IMPORT WIRING
    // =============================================================
    function setupDragAndDrop() {
        const dropOverlay = document.getElementById('drag-drop-zone');
        const showOverlay = () => { dropOverlay.classList.remove('opacity-0'); dropOverlay.classList.add('opacity-100'); };
        const hideOverlay = () => { dropOverlay.classList.remove('opacity-100'); dropOverlay.classList.add('opacity-0'); };
        // Listeners must live on window, not the overlay: the overlay is pointer-events:none,
        // so drag events never reach it. dragover MUST preventDefault or the browser navigates
        // to the dropped file (opening it in a new tab) instead of letting us import it.
        window.addEventListener('dragenter', (e) => { e.preventDefault(); showOverlay(); });
        window.addEventListener('dragover', (e) => { e.preventDefault(); });
        window.addEventListener('dragleave', (e) => { e.preventDefault(); if (e.relatedTarget === null) hideOverlay(); });
        window.addEventListener('drop', (e) => {
            e.preventDefault(); hideOverlay();
            const file = e.dataTransfer.files[0];
            if (!file) return; // internal / non-file drag — just dismiss the overlay
            if (file.type === 'image/svg+xml' || file.name.endsWith('.svg')) loadSvgFile(file);
            else triggerAlert('Unsupported Format', 'Only valid SVG vector files are supported.');
        });
        document.getElementById('svg-import').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) loadSvgFile(f); e.target.value = ''; });
        document.getElementById('btn-new-image').addEventListener('click', newBlankImage);
        document.getElementById('btn-new-image-top').addEventListener('click', promptNewImage);
        // Generic dialog: clicking the backdrop cancels (closes + runs onCancel).
        const appDialog = document.getElementById('app-dialog');
        appDialog.addEventListener('click', (e) => { if (e.target === appDialog) closeAppDialog(true); });
        document.getElementById('btn-starter-shape').addEventListener('click', () => {
            injectSvgData(`
                <svg version="1.1" viewBox="0 0 500 500" width="500" height="500" xmlns="${SVGNS}">
                    <path id="polygon-layer" d="M 250 50 L 400 180 L 350 380 L 150 380 L 100 180 Z" fill="#10b981" stroke="#34d399" stroke-width="4" />
                    <path id="inner-triangle" d="M 250 120 L 350 320 L 150 320 Z" fill="#3b82f6" stroke="none" />
                    <path id="curve-demo" d="M 250 200 C 250 130 150 130 150 200 C 150 270 250 340 250 350 C 250 340 350 270 350 200 C 350 130 250 130 250 200 Z" fill="#f43f5e" stroke="#ffffff" stroke-width="2" opacity="0.9"/>
                    <circle id="center-circle" cx="250" cy="250" r="30" fill="#f59e0b" stroke="#ffffff" stroke-width="2" />
                </svg>`);
            showToast('Demo shapes loaded');
        });
    }
    // =============================================================
    //  SAVED IMAGES PANEL
    // =============================================================
    // Thumbnails are <img src="blob:…"> — the saved markup is rendered as an image and never
    // parsed into the page, so it cannot run script, collide with the canvas's element ids,
    // or bloat the DOM. The object URLs are released when the panel closes.
    let savedThumbUrls = [];
    function releaseSavedThumbs() {
        savedThumbUrls.forEach(u => URL.revokeObjectURL(u));
        savedThumbUrls = [];
        document.getElementById('saved-grid').replaceChildren();
    }

    async function openSavedPanel() {
        const panel = document.getElementById('saved-panel');
        const grid = document.getElementById('saved-grid');
        const empty = document.getElementById('saved-empty');
        releaseSavedThumbs();
        panel.classList.remove('hidden');

        await AutoSave.flush();               // the current drawing's card shows its latest state
        const saves = await AutoSave.getAll();
        if (panel.classList.contains('hidden')) return;   // closed while loading
        releaseSavedThumbs();                 // a second open may have raced this one
        if (!saves.length) {
            empty.classList.remove('hidden');
            grid.classList.add('hidden');
            return;
        }
        empty.classList.add('hidden');
        grid.classList.remove('hidden');

        saves.forEach(entry => {
            const card = document.createElement('div');
            card.className = 'saved-card group relative bg-zinc-800/60 border border-zinc-700/50 rounded-xl overflow-hidden cursor-pointer hover:border-emerald-500/60 transition-all';
            const preview = document.createElement('div');
            preview.className = 'w-full h-32 flex items-center justify-center p-2 bg-zinc-900/40';
            const img = document.createElement('img');
            img.className = 'max-w-full max-h-full object-contain';
            img.alt = 'Saved image preview';
            img.draggable = false;
            const url = URL.createObjectURL(new Blob([entry.svg], { type: 'image/svg+xml' }));
            savedThumbUrls.push(url);
            img.src = url;
            preview.appendChild(img);

            const info = document.createElement('div');
            info.className = 'px-2.5 py-2 border-t border-zinc-700/40';
            const d = new Date(entry.timestamp);
            info.innerHTML = `<p class="text-[10px] text-zinc-400 truncate">${d.toLocaleDateString()} ${d.toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'})}</p>`;

            const deleteBtn = document.createElement('button');
            deleteBtn.className = 'absolute top-1.5 right-1.5 w-6 h-6 bg-red-600/90 hover:bg-red-500 text-white rounded-full flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity text-xs';
            deleteBtn.innerHTML = '<i class="fa-solid fa-trash-can text-[10px]"></i>';
            deleteBtn.title = 'Delete this save';
            deleteBtn.addEventListener('click', async (e) => {
                e.stopPropagation();
                await AutoSave.deleteEntry(entry.id);
                card.remove();
                const remaining = grid.querySelectorAll('.saved-card');
                if (!remaining.length) { empty.classList.remove('hidden'); grid.classList.add('hidden'); }
                showToast('Saved image deleted');
            });

            card.appendChild(preview);
            card.appendChild(info);
            card.appendChild(deleteBtn);
            card.addEventListener('click', async () => {
                closeSavedPanel();
                await openDocument(entry.svg, entry.id);
                showToast('Resumed saved image');
            });
            grid.appendChild(card);
        });
    }

    function closeSavedPanel() {
        document.getElementById('saved-panel').classList.add('hidden');
        releaseSavedThumbs();
    }

    async function checkSavedOnSplash() {
        try {
            const saves = await AutoSave.getAll();
            const btn = document.getElementById('btn-continue-saved');
            if (saves.length > 0) btn.classList.remove('hidden');
            else btn.classList.add('hidden');
        } catch (_) {}
    }

    function loadSvgFile(file) { const r = new FileReader(); r.onload = (e) => openDocument(e.target.result); r.readAsText(file); }
