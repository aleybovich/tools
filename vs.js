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
    let currentMode = 'select';           // select | node | draw-path | draw-rect | draw-circle
    let panX = 0, panY = 0, dragStartX = 0, dragStartY = 0;
    let isAltPressed = false;

    // Unified interaction state
    let dragMode = null;                   // 'pan' | 'shape' | 'anchor' | 'control'
    let dragIndex = null;
    let shapeDragStart = null;
    let selectedHandle = null;             // { kind:'anchor', index } or null

    // Active geometry model for the selected element
    let activeCommands = [];               // absolute path command objects (paths only)
    let activeHandles = [];                // anchor handles (paths) OR shape handles
    let activeControls = [];               // bezier control-point handles (paths, node mode)

    // Pen drawing
    let drawingPoints = [];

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

    // ---------- DOM ----------
    const svgSandbox = document.getElementById('svg-sandbox');
    const handlesOverlay = document.getElementById('handles-overlay');
    const canvasWrapper = document.getElementById('canvas-wrapper');
    const layerItemsContainer = document.getElementById('layer-items-container');
    const layersEmpty = document.getElementById('layers-empty');
    const layerCountBadge = document.getElementById('layer-count');
    const landingSplash = document.getElementById('landing-splash');
    const liveCodeInspector = document.getElementById('live-code-inspector');

    const contextMenu = document.getElementById('context-menu');
    const ctxDeleteNode = document.getElementById('ctx-delete-node');
    const ctxDeleteElement = document.getElementById('ctx-delete-element');
    const ctxDuplicateElement = document.getElementById('ctx-duplicate-element');
    const ctxBringFront = document.getElementById('ctx-bring-front');
    const ctxSendBack = document.getElementById('ctx-send-back');

    const toolSelect = document.getElementById('tool-select');
    const toolNodes = document.getElementById('tool-nodes');
    const btnDrawPath = document.getElementById('tool-draw-path');
    const btnDrawRect = document.getElementById('tool-draw-rect');
    const btnDrawCircle = document.getElementById('tool-draw-circle');
    const btnUndo = document.getElementById('action-undo');
    const btnRedo = document.getElementById('action-redo');
    const toastEl = document.getElementById('toast');
    const toastMsg = document.getElementById('toast-message');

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

    const customAlertModal = document.getElementById('custom-alert-modal');
    const alertTitle = document.getElementById('alert-title');
    const alertMessage = document.getElementById('alert-message');

    function triggerAlert(title, message) {
        alertTitle.innerText = title;
        alertMessage.innerText = message;
        customAlertModal.classList.remove('hidden');
    }
    function closeAlert() { customAlertModal.classList.add('hidden'); }

    function getSvg() { return svgSandbox.querySelector('svg'); }
    function showToast(msg) {
        toastMsg.innerText = msg;
        toastEl.classList.remove('hidden');
        clearTimeout(showToast._t);
        showToast._t = setTimeout(() => toastEl.classList.add('hidden'), 2600);
    }
    function generateId() { return 'layer-' + Math.random().toString(36).substr(2, 9); }

    // =============================================================
    //  PATH PARSING / SERIALIZATION  (everything kept ABSOLUTE)
    // =============================================================
    const PARAM_COUNTS = { M:2, L:2, H:1, V:1, C:6, S:4, Q:4, T:2, A:7, Z:0 };

    function parsePath(d) {
        const tokens = (d || '').match(/([MmLlHhVvCcSsQqTtAaZz])|(-?\d*\.?\d+(?:[eE][-+]?\d+)?)/g) || [];
        const cmds = [];
        let i = 0, cur = null;
        while (i < tokens.length) {
            if (/[A-Za-z]/.test(tokens[i])) { cur = tokens[i]; i++; }
            if (cur == null) { i++; continue; }
            const up = cur.toUpperCase();
            const count = PARAM_COUNTS[up];
            if (count === 0) { cmds.push({ type: cur, args: [] }); cur = null; continue; }
            const args = [];
            for (let k = 0; k < count && i < tokens.length; k++) { args.push(parseFloat(tokens[i])); i++; }
            if (args.length < count) break;
            cmds.push({ type: cur, args });
            if (up === 'M') cur = (cur === 'M') ? 'L' : 'l'; // implicit lineto after moveto
        }
        return cmds;
    }

    // Convert a mixed/relative command list to a clean absolute list.
    // H/V become L so every drawn node is a real (x,y) anchor.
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

    function serializePath(cmds) {
        return cmds.map(c => c.type === 'Z' ? 'Z'
            : c.type + ' ' + c.args.map(round2).join(' ')).join(' ');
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
    //  TRANSFORM STATE  (translate + rotate around stable center)
    // =============================================================
    function getTransformState(el) {
        const t = el.getAttribute('transform') || '';
        let tx=0, ty=0, deg=0;
        const tr = t.match(/translate\(([^)]+)\)/);
        const ro = t.match(/rotate\(([^)]+)\)/);
        if (tr) { const p = tr[1].split(/[ ,]+/).map(Number); tx=p[0]||0; ty=p[1]||0; }
        if (ro) { const p = ro[1].split(/[ ,]+/).map(Number); deg=p[0]||0; }
        return { tx, ty, deg };
    }
    function setTransformState(el, { tx, ty, deg }) {
        const bb = el.getBBox();            // local, pre-transform → stable center
        const cx = bb.x + bb.width/2, cy = bb.y + bb.height/2;
        let parts = [];
        if (tx || ty) parts.push(`translate(${round2(tx)} ${round2(ty)})`);
        if (deg)      parts.push(`rotate(${round2(deg)} ${round2(cx)} ${round2(cy)})`);
        if (parts.length) el.setAttribute('transform', parts.join(' '));
        else el.removeAttribute('transform');
    }

    // =============================================================
    //  COORDINATE CONVERSION
    // =============================================================
    function snapMaybe(x, y) {
        if (document.getElementById('snap-toggle').checked) {
            return { x: Math.round(x/10)*10, y: Math.round(y/10)*10 };
        }
        return { x: Math.round(x), y: Math.round(y) };
    }
    // Screen → the element's own local space (accounts for its transform)
    function clientToLocal(el, clientX, clientY) {
        const svg = el.ownerSVGElement || getSvg();
        if (!svg) return { x:0, y:0 };
        const pt = svg.createSVGPoint(); pt.x = clientX; pt.y = clientY;
        const m = el.getScreenCTM();
        if (!m) return { x:0, y:0 };
        const p = pt.matrixTransform(m.inverse());
        return snapMaybe(p.x, p.y);
    }
    // Screen → svg user space (viewBox space, no snapping)
    function clientToSvgUser(clientX, clientY) {
        const svg = getSvg();
        if (!svg) return { x:0, y:0 };
        const pt = svg.createSVGPoint(); pt.x = clientX; pt.y = clientY;
        const p = pt.matrixTransform(svg.getScreenCTM().inverse());
        return { x: p.x, y: p.y };
    }

    // =============================================================
    //  HISTORY  (whole-SVG innerHTML snapshots)
    // =============================================================
    const HistoryManager = {
        undo: [], redo: [], pending: null, limit: 120,
        snap() {
            const s = getSvg();
            if (!s) return '';
            return JSON.stringify({ i: s.innerHTML, vb: s.getAttribute('viewBox') || '', w: s.getAttribute('width') || '', h: s.getAttribute('height') || '' });
        },
        record() {                                   // call BEFORE a discrete mutation
            const s = this.snap();
            this.undo.push(s);
            if (this.undo.length > this.limit) this.undo.shift();
            this.redo = [];
            this.updateButtons();
        },
        begin() { this.pending = this.snap(); },      // drag start
        commit() {                                    // drag end
            if (this.pending != null && this.pending !== this.snap()) {
                this.undo.push(this.pending);
                if (this.undo.length > this.limit) this.undo.shift();
                this.redo = [];
                this.updateButtons();
            }
            this.pending = null;
        },
        undoAction() {
            if (!this.undo.length) return;
            this.redo.push(this.snap());
            this.restore(this.undo.pop());
            showToast('Action undone');
        },
        redoAction() {
            if (!this.redo.length) return;
            this.undo.push(this.snap());
            this.restore(this.redo.pop());
            showToast('Action redone');
        },
        restore(state) {
            const svg = getSvg(); if (!svg) return;
            let data; try { data = JSON.parse(state); } catch { data = { i: state }; }
            const keepId = selectedPath ? selectedPath.id : null;
            const wasCanvas = canvasSelected;
            svg.innerHTML = data.i || '';
            if (data.vb) { svg.setAttribute('viewBox', data.vb); handlesOverlay.setAttribute('viewBox', data.vb); }
            if (data.w) svg.setAttribute('width', data.w);
            if (data.h) svg.setAttribute('height', data.h);
            selectedPath = null; selectedHandle = null; canvasSelected = false; selection = []; clearHandlesOverlay();
            hideMultiPanel();
            syncCanvasDataUI();
            if (keepId) { const again = document.getElementById(keepId); if (again) selectElementById(keepId); }
            else if (wasCanvas) { selectCanvas(); }
            else { selectionPlaceholder.classList.remove('hidden'); propertiesCard.classList.add('hidden'); }
            this.updateButtons();
        },
        reset() { this.undo = []; this.redo = []; this.pending = null; this.liveOpen = false; this.updateButtons(); },
        // Coalesce a continuous edit (slider/picker drag) into ONE undo entry
        liveOpen: false,
        beginLive() { if (!this.liveOpen) { this.pending = this.snap(); this.liveOpen = true; } },
        commitLive() { if (this.liveOpen) { this.commit(); this.liveOpen = false; } },
        updateButtons() { btnUndo.disabled = !this.undo.length; btnRedo.disabled = !this.redo.length; }
    };

    // =============================================================
    //  LOADING / SPAWNING
    // =============================================================
    window.onload = function () { registerGlobalEvents(); setupDragAndDrop(); };

    function normalizeAllPaths() {
        const svg = getSvg(); if (!svg) return;
        svg.querySelectorAll('path').forEach(p => {
            const abs = toAbsolute(parsePath(p.getAttribute('d') || ''));
            if (abs.length) p.setAttribute('d', serializePath(abs));
        });
    }

    function injectSvgData(rawSvgString) {
        svgSandbox.innerHTML = '';
        selectedPath = null; selectedHandle = null; canvasSelected = false; selection = [];
        hideCanvasPanel(); hideMultiPanel();
        selectionPlaceholder.classList.remove('hidden');
        propertiesCard.classList.add('hidden');
        clearHandlesOverlay();

        const cleanStr = rawSvgString.replace(/<\?xml.*?\?>/i, '').trim();
        svgSandbox.innerHTML = cleanStr;

        const mainSvg = getSvg();
        if (!mainSvg) { triggerAlert('Parsing Error', 'The selected file does not appear to contain valid SVG code.'); return; }

        let viewBox = mainSvg.getAttribute('viewBox');
        if (!viewBox) {
            const w = parseFloat(mainSvg.getAttribute('width')) || 500;
            const h = parseFloat(mainSvg.getAttribute('height')) || 500;
            viewBox = `0 0 ${w} ${h}`;
            mainSvg.setAttribute('viewBox', viewBox);
        }
        const dims = viewBox.split(/[ ,]+/).map(Number);
        mainSvg.setAttribute('width', dims[2]);
        mainSvg.setAttribute('height', dims[3]);
        handlesOverlay.setAttribute('viewBox', viewBox);

        mainSvg.querySelectorAll('path, polygon, polyline, rect, circle, ellipse').forEach(t => {
            if (!t.id) t.id = generateId();
            if (t.tagName === 'polygon' || t.tagName === 'polyline') convertPolygonToPath(t);
        });
        normalizeAllPaths();

        landingSplash.classList.add('hidden');
        syncCanvasDataUI();
        resetZoom();
        HistoryManager.reset();
    }

    function convertPolygonToPath(polygonEl) {
        const pointsStr = polygonEl.getAttribute('points');
        if (!pointsStr) return;
        const pts = pointsStr.trim().split(/[\s,]+/).map(Number).filter(n => !isNaN(n));
        if (pts.length < 4) return;
        let d = `M ${pts[0]} ${pts[1]}`;
        for (let i = 2; i + 1 < pts.length; i += 2) d += ` L ${pts[i]} ${pts[i+1]}`;
        if (polygonEl.tagName === 'polygon') d += ' Z';
        const path = createNS('path');
        for (const attr of polygonEl.attributes) if (attr.name !== 'points') path.setAttribute(attr.name, attr.value);
        path.setAttribute('d', d);
        if (!path.getAttribute('fill')) path.setAttribute('fill', 'none');
        polygonEl.parentNode.replaceChild(path, polygonEl);
    }

    function ensureSvg() {
        let mainSvg = getSvg();
        if (!mainSvg) {
            svgSandbox.innerHTML = `<svg version="1.1" viewBox="0 0 500 500" width="500" height="500" xmlns="${SVGNS}"></svg>`;
            mainSvg = getSvg();
            handlesOverlay.setAttribute('viewBox', '0 0 500 500');
            landingSplash.classList.add('hidden');
        }
        return mainSvg;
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

        syncCanvasDataUI();
        selectElementById(el.id);
        showToast(`Spawned ${label} preset`);
    }

    // =============================================================
    //  LAYER LIST
    // =============================================================
    function syncCanvasDataUI() {
        const mainSvg = getSvg();
        layerItemsContainer.innerHTML = '';
        if (!mainSvg) { layerCountBadge.innerText = '0'; layersEmpty.classList.remove('hidden'); return; }

        const nodes = mainSvg.querySelectorAll('path, polygon, polyline, rect, circle, ellipse');
        layerCountBadge.innerText = nodes.length;
        layersEmpty.classList.toggle('hidden', nodes.length > 0);

        nodes.forEach(node => {
            const id = node.id;
            const fill = node.getAttribute('fill') || '#FFFFFF';
            const stroke = node.getAttribute('stroke') || 'none';
            const tag = node.tagName.toUpperCase();
            const item = document.createElement('div');
            const active = (selectedPath && selectedPath.id === id) || selection.some(s => s.id === id);
            item.className = `layer-item flex items-center justify-between p-2 rounded-lg text-xs font-medium cursor-pointer transition hover:bg-zinc-800/60 ${active ? 'bg-zinc-800 text-emerald-400' : 'text-zinc-300'}`;
            item.id = `layer-item-${id}`;
            item.innerHTML = `
                <div class="flex items-center gap-2.5 min-w-0" onclick="selectElementById('${id}')">
                    <div class="w-3.5 h-3.5 rounded border border-zinc-700/60 shadow shrink-0" style="background-color:${fill==='none'?'transparent':fill};border-color:${stroke==='none'?'#3f3f46':stroke}"></div>
                    <span class="truncate font-mono text-[11px]">${id}</span>
                </div>
                <div class="layer-actions opacity-40 hover:opacity-100 flex items-center gap-1.5 transition">
                    <span class="text-[9px] text-zinc-600 uppercase font-mono mr-1">${tag}</span>
                    <button onclick="toggleElementVisibility('${id}', this)" class="text-zinc-400 hover:text-zinc-100 p-0.5">
                        <i class="fa-regular fa-eye text-[11px]"></i>
                    </button>
                </div>`;
            layerItemsContainer.appendChild(item);
        });

        if (selectedPath) {
            const again = document.getElementById(selectedPath.id);
            if (again) { selectedPath = again; selectedPath.classList.add('canvas-selected'); }
        }
        if (selection.length > 1) {
            selection = selection.map(s => document.getElementById(s.id)).filter(Boolean);
            selection.forEach(el => el.classList.add('canvas-selected'));
        }
    }

    function toggleElementVisibility(id, btn) {
        const el = document.getElementById(id); if (!el) return;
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
        if (!selectedPath) { liveCodeInspector.value = ''; return; }
        liveCodeInspector.value = selectedPath.outerHTML.replace(/\sclass="[^"]*"/g, '');
    }

    function highlightLayer(id, on) {
        const li = document.getElementById(`layer-item-${id}`);
        if (li) { li.classList.toggle('bg-zinc-800', on); li.classList.toggle('text-emerald-400', on); }
    }

    function selectElementById(id) {
        const el = document.getElementById(id);
        if (!el) return;
        if (canvasSelected) clearCanvasSelection();
        hideMultiPanel();

        // drop any elements no longer in the single selection
        selection.forEach(s => { if (s !== el) { s.classList.remove('canvas-selected'); highlightLayer(s.id, false); } });
        selection = [el];

        if (selectedPath && selectedPath !== el) {
            selectedPath.classList.remove('canvas-selected');
            const old = document.getElementById(`layer-item-${selectedPath.id}`);
            if (old) old.classList.remove('bg-zinc-800', 'text-emerald-400');
        }

        selectedPath = el;
        selectedHandle = null;
        el.classList.add('canvas-selected');
        const layer = document.getElementById(`layer-item-${id}`);
        if (layer) layer.classList.add('bg-zinc-800', 'text-emerald-400');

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

        const { deg } = getTransformState(el);
        propRotate.value = deg; rotateVal.innerText = `${Math.round(deg)}°`;

        syncLiveCode();
        buildHandles(el);
        drawHandles();       // anchors always visible on selection (see the shape's nodes)
    }

    function clearSelection() {
        selection.forEach(el => { el.classList.remove('canvas-selected'); highlightLayer(el.id, false); });
        if (selectedPath) { selectedPath.classList.remove('canvas-selected'); highlightLayer(selectedPath.id, false); }
        selection = []; selectedPath = null; selectedHandle = null;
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
        svg.setAttribute('viewBox', box);
        svg.setAttribute('width', w);
        svg.setAttribute('height', h);
        handlesOverlay.setAttribute('viewBox', box);
        if (canvasSelected) drawCanvasHandles();
        updateCanvasReadout();
    }

    function selectCanvas() {
        if (!getSvg()) return;
        clearSelection();               // drop any shape selection
        canvasSelected = true;
        drawCanvasHandles();
        showCanvasPanel();
        showToast('Canvas selected — drag the squares to resize');
    }
    function clearCanvasSelection() {
        if (!canvasSelected) return;
        canvasSelected = false;
        clearHandlesOverlay();
        hideCanvasPanel();
    }

    const CURSORS = { nw:'nwse-resize', se:'nwse-resize', ne:'nesw-resize', sw:'nesw-resize', n:'ns-resize', s:'ns-resize', e:'ew-resize', w:'ew-resize' };
    function drawCanvasHandles() {
        clearHandlesOverlay();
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
        if (els.length === 1) { selectElementById(els[0].id); return; }
        selection = els.slice();
        selection.forEach(el => { el.classList.add('canvas-selected'); highlightLayer(el.id, true); });
        selectedPath = null; selectedHandle = null;
        selectionPlaceholder.classList.add('hidden');
        propertiesCard.classList.add('hidden');
        showMultiPanel(selection.length);
        drawMultiSelection();
    }

    function drawMultiSelection() {
        clearHandlesOverlay();
        if (selection.length < 2) return;
        let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity;
        selection.forEach(el => { const cr = el.getBoundingClientRect(); l = Math.min(l, cr.left); t = Math.min(t, cr.top); r = Math.max(r, cr.right); b = Math.max(b, cr.bottom); });
        if (!isFinite(l)) return;
        const p1 = clientToSvgUser(l, t), p2 = clientToSvgUser(r, b);
        const rect = createNS('rect');
        rect.setAttribute('x', Math.min(p1.x, p2.x)); rect.setAttribute('y', Math.min(p1.y, p2.y));
        rect.setAttribute('width', Math.abs(p2.x - p1.x)); rect.setAttribute('height', Math.abs(p2.y - p1.y));
        rect.setAttribute('class', 'multi-frame');
        handlesOverlay.appendChild(rect);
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
        div.querySelector('#multi-fill').addEventListener('input', (e) => { if (!selection.length) return; HistoryManager.record(); selection.forEach(el => el.setAttribute('fill', e.target.value)); syncCanvasDataUI(); drawMultiSelection(); showToast('Filled selected layers'); });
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
        const hits = [...svg.querySelectorAll('path, rect, circle, ellipse, polygon, polyline')].filter(el => {
            if (el.style.display === 'none') return false;
            const r = el.getBoundingClientRect();
            return !(r.right < box.left || r.left > box.right || r.bottom < box.top || r.top > box.bottom);
        });
        if (!hits.length) { clearSelection(); showToast('Nothing selected'); return; }
        selectMultiple(hits);
        showToast(`${hits.length} layer${hits.length > 1 ? 's' : ''} selected`);
    }

    function nudgeSelection(key, amt) {
        selection.forEach(el => {
            const s = getTransformState(el);
            if (key === 'ArrowLeft')  s.tx -= amt;
            if (key === 'ArrowRight') s.tx += amt;
            if (key === 'ArrowUp')    s.ty -= amt;
            if (key === 'ArrowDown')  s.ty += amt;
            setTransformState(el, s);
        });
        drawMultiSelection(); syncCanvasDataUI();
    }

    function deleteSelectedElement() {
        if (!selectedPath) return;
        const id = selectedPath.id;
        selectedPath.remove();
        selectedPath = null; selectedHandle = null;
        clearHandlesOverlay();
        syncCanvasDataUI();
        selectionPlaceholder.classList.remove('hidden');
        propertiesCard.classList.add('hidden');
        showToast('Element deleted');
    }

    // =============================================================
    //  HANDLE MODEL
    // =============================================================
    function clearHandlesOverlay() { handlesOverlay.innerHTML = ''; }

    function buildHandles(el) {
        activeHandles = []; activeControls = []; activeCommands = [];
        if (!el) return;

        if (el.tagName === 'path') {
            activeCommands = toAbsolute(parsePath(el.getAttribute('d') || ''));
            el.setAttribute('d', serializePath(activeCommands)); // keep DOM canonical

            for (let ci = 0; ci < activeCommands.length; ci++) {
                const c = activeCommands[ci];
                if (c.type === 'Z') continue;
                const s = anchorSlot(c);
                const h = { x: c.args[s[0]], y: c.args[s[1]], cmdIdx: ci, anchorSlot: s, links: [] };
                const inc = incomingControlSlot(c);
                if (inc) h.links.push({ cmdIdx: ci, xi: inc[0], yi: inc[1] });
                activeHandles.push(h);
            }
            // link outgoing control (cp1 of C) to the previous anchor handle
            for (let ci = 0; ci < activeCommands.length; ci++) {
                const out = outgoingControlSlot(activeCommands[ci]);
                if (!out) continue;
                let prev = null;
                for (let k = activeHandles.length - 1; k >= 0; k--) { if (activeHandles[k].cmdIdx < ci) { prev = activeHandles[k]; break; } }
                if (prev) prev.links.push({ cmdIdx: ci, xi: out[0], yi: out[1] });
            }
            // collect control-point handles for node mode display
            for (let ci = 0; ci < activeCommands.length; ci++) {
                const c = activeCommands[ci];
                controlSlots(c).forEach(slot => activeControls.push({ x: c.args[slot[0]], y: c.args[slot[1]], cmdIdx: ci, xi: slot[0], yi: slot[1] }));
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
        }
    }

    function drawHandles() {
        clearHandlesOverlay();
        if (!selectedPath) return;

        const g = createNS('g');
        const tf = selectedPath.getAttribute('transform');
        if (tf) g.setAttribute('transform', tf);
        handlesOverlay.appendChild(g);

        // Node mode: control-point connector lines + control handles
        if (currentMode === 'node' && selectedPath.tagName === 'path') {
            activeHandles.forEach(a => a.links.forEach(link => {
                const c = activeCommands[link.cmdIdx];
                const line = createNS('line');
                line.setAttribute('x1', a.x); line.setAttribute('y1', a.y);
                line.setAttribute('x2', c.args[link.xi]); line.setAttribute('y2', c.args[link.yi]);
                line.setAttribute('class', 'control-line');
                g.appendChild(line);
            }));
            activeControls.forEach((cp, idx) => {
                const c = createNS('circle');
                c.setAttribute('cx', cp.x); c.setAttribute('cy', cp.y); c.setAttribute('r', 4.5);
                c.setAttribute('class', 'control-handle');
                c.addEventListener('mousedown', e => startControlDrag(idx, e));
                g.appendChild(c);
            });
        }

        // Anchor / shape handles (always shown when something is selected)
        activeHandles.forEach((h, idx) => {
            const c = createNS('circle');
            c.setAttribute('cx', h.x); c.setAttribute('cy', h.y); c.setAttribute('r', 6);
            const sel = selectedHandle && selectedHandle.kind === 'anchor' && selectedHandle.index === idx;
            c.setAttribute('class', 'node-handle' + (sel ? ' selected-node' : ''));
            c.addEventListener('mousedown', e => startAnchorDrag(idx, e));
            g.appendChild(c);
        });
    }

    // ---------- drag start ----------
    function startAnchorDrag(idx, e) {
        e.stopPropagation();
        dragMode = 'anchor'; dragIndex = idx;
        selectedHandle = { kind: 'anchor', index: idx };
        HistoryManager.begin();
        drawHandles();
    }
    function startControlDrag(idx, e) {
        e.stopPropagation();
        dragMode = 'control'; dragIndex = idx;
        HistoryManager.begin();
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
            h.links.forEach(link => {
                const lc = activeCommands[link.cmdIdx];
                lc.args[link.xi] += dx; lc.args[link.yi] += dy;
            });
            selectedPath.setAttribute('d', serializePath(activeCommands));
        } else {
            applyShapeHandle(h.type, local);
        }
    }
    function moveControl(idx, local) {
        const cp = activeControls[idx];
        const c = activeCommands[cp.cmdIdx];
        c.args[cp.xi] = local.x; c.args[cp.yi] = local.y;
        selectedPath.setAttribute('d', serializePath(activeCommands));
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
        }
    }

    // ---------- node deletion (keeps the layer, stitches neighbours) ----------
    function deleteSelectedAnchor() {
        if (!selectedPath || selectedPath.tagName !== 'path' || !selectedHandle) return;
        const h = activeHandles[selectedHandle.index];
        if (!h) return;
        const anchorCount = activeCommands.filter(c => c.type !== 'Z').length;
        if (anchorCount <= 2) {
            triggerAlert('Cannot Remove Node', 'A path needs at least two points. Use “Delete Element” to remove the whole shape.');
            return;
        }
        HistoryManager.record();
        const ci = h.cmdIdx;
        if (activeCommands[ci].type === 'M') {
            let ni = ci + 1;
            while (ni < activeCommands.length && activeCommands[ni].type === 'Z') ni++;
            if (ni < activeCommands.length) {
                const a = anchorOf(activeCommands[ni]);
                activeCommands[ni] = { type: 'M', args: [a.x, a.y] };
            }
        }
        activeCommands.splice(ci, 1);
        // drop a dangling leading Z if any
        while (activeCommands.length && activeCommands[0].type === 'Z') activeCommands.shift();
        selectedPath.setAttribute('d', serializePath(activeCommands));
        selectedHandle = null;
        buildHandles(selectedPath);
        drawHandles();
        syncLiveCode();
        showToast('Node removed — neighbours reconnected');
    }

    // =============================================================
    //  DRAWING TOOLS (pen / rect / circle)
    // =============================================================
    function handleCanvasClick(e) {
        const local = clientToSvgUser(e.clientX, e.clientY);
        const snapped = snapMaybe(local.x, local.y);
        const mainSvg = ensureSvg();

        if (currentMode === 'draw-path') {
            drawingPoints.push(snapped);
            renderDrawingPreview();
        } else if (currentMode === 'draw-rect') {
            HistoryManager.record();
            const r = createNS('rect');
            r.id = 'rect-' + generateId().split('-')[1];
            r.setAttribute('x', snapped.x - 40); r.setAttribute('y', snapped.y - 30);
            r.setAttribute('width', 80); r.setAttribute('height', 60);
            r.setAttribute('fill', '#3b82f6'); r.setAttribute('stroke', '#ffffff'); r.setAttribute('stroke-width', '2');
            mainSvg.appendChild(r); syncCanvasDataUI(); switchCurrentEditorMode('select'); selectElementById(r.id);
            showToast('Rectangle created');
        } else if (currentMode === 'draw-circle') {
            HistoryManager.record();
            const c = createNS('circle');
            c.id = 'circle-' + generateId().split('-')[1];
            c.setAttribute('cx', snapped.x); c.setAttribute('cy', snapped.y); c.setAttribute('r', 40);
            c.setAttribute('fill', '#ec4899'); c.setAttribute('stroke', '#ffffff'); c.setAttribute('stroke-width', '2');
            mainSvg.appendChild(c); syncCanvasDataUI(); switchCurrentEditorMode('select'); selectElementById(c.id);
            showToast('Circle created');
        }
    }

    function renderDrawingPreview(cursor) {
        clearHandlesOverlay();
        if (!drawingPoints.length) return;
        let d = `M ${drawingPoints[0].x} ${drawingPoints[0].y}`;
        for (let i = 1; i < drawingPoints.length; i++) d += ` L ${drawingPoints[i].x} ${drawingPoints[i].y}`;
        const preview = createNS('path');
        preview.setAttribute('d', d); preview.setAttribute('fill', 'none');
        preview.setAttribute('stroke', '#10b981'); preview.setAttribute('stroke-width', '2');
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

    function finishDrawingPath() {
        if (drawingPoints.length < 2) { drawingPoints = []; clearHandlesOverlay(); showToast('Drawing cancelled (need 2+ points)'); return; }
        HistoryManager.record();
        let d = `M ${drawingPoints[0].x} ${drawingPoints[0].y}`;
        for (let i = 1; i < drawingPoints.length; i++) d += ` L ${drawingPoints[i].x} ${drawingPoints[i].y}`;
        d += ' Z';
        const p = createNS('path');
        p.id = 'path-' + generateId().split('-')[1];
        p.setAttribute('d', d); p.setAttribute('fill', '#10b981'); p.setAttribute('stroke', '#ffffff'); p.setAttribute('stroke-width', '2');
        getSvg().appendChild(p);
        drawingPoints = []; clearHandlesOverlay();
        syncCanvasDataUI(); switchCurrentEditorMode('select'); selectElementById(p.id);
        showToast('Custom path saved');
    }

    // =============================================================
    //  GLOBAL MOUSE MOVEMENT
    // =============================================================
    function handleGlobalMove(e) {
        if (dragMode === 'pan') {
            panX = e.clientX - dragStartX; panY = e.clientY - dragStartY; updateViewportScale(); return;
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

        if (currentMode === 'draw-path' && drawingPoints.length) {
            renderDrawingPreview(snapMaybe(...Object.values(clientToSvgUser(e.clientX, e.clientY))));
            return;
        }
        if (dragMode === 'canvas-resize') { doCanvasResize(e); return; }

        if (dragMode === 'group') {
            const u = clientToSvgUser(e.clientX, e.clientY);
            let dx = u.x - groupDragStart.ux, dy = u.y - groupDragStart.uy;
            if (document.getElementById('snap-toggle').checked) { dx = Math.round(dx/10)*10; dy = Math.round(dy/10)*10; }
            groupDragStart.items.forEach(it => setTransformState(it.el, { tx: it.tx + dx, ty: it.ty + dy, deg: it.deg }));
            drawMultiSelection();
            return;
        }

        if (!selectedPath) return;

        if (dragMode === 'shape') {
            const u = clientToSvgUser(e.clientX, e.clientY);
            let tx = shapeDragStart.tx + (u.x - shapeDragStart.ux);
            let ty = shapeDragStart.ty + (u.y - shapeDragStart.uy);
            if (document.getElementById('snap-toggle').checked) { tx = Math.round(tx/10)*10; ty = Math.round(ty/10)*10; }
            setTransformState(selectedPath, { tx, ty, deg: shapeDragStart.deg });
            drawHandles();
            syncLiveCode();
        } else if (dragMode === 'anchor') {
            moveAnchor(dragIndex, clientToLocal(selectedPath, e.clientX, e.clientY));
            drawHandles(); syncLiveCode();
        } else if (dragMode === 'control') {
            moveControl(dragIndex, clientToLocal(selectedPath, e.clientX, e.clientY));
            drawHandles(); syncLiveCode();
        }
    }

    function handleDragEnd() {
        if (dragMode === 'marquee') { finalizeMarquee(); }
        else if (dragMode === 'group') { HistoryManager.commit(); showToast(`Moved ${selection.length} layers`); syncCanvasDataUI(); }
        else if (dragMode === 'anchor' || dragMode === 'control') { HistoryManager.commit(); showToast('Node adjusted'); syncCanvasDataUI(); }
        else if (dragMode === 'shape') { HistoryManager.commit(); showToast('Element moved'); syncCanvasDataUI(); }
        else if (dragMode === 'canvas-resize') { HistoryManager.commit(); showToast('Canvas resized'); }
        if (dragMode === 'pan') document.getElementById('viewport-area').style.cursor = isAltPressed ? 'grab' : 'default';
        marquePending = null;
        dragMode = null; dragIndex = null; shapeDragStart = null; canvasResizeStart = null; canvasResizeDir = null; groupDragStart = null;
    }

    // =============================================================
    //  ZOOM / PAN
    // =============================================================
    function adjustZoom(f) { zoomLevel = Math.max(0.2, Math.min(5.0, zoomLevel + f)); updateViewportScale(); }
    function resetZoom() { zoomLevel = 1.0; panX = 0; panY = 0; updateViewportScale(); }
    function zoomToFit() {
        const s = getSvg(); if (!s) return;
        const rect = s.getBoundingClientRect();
        const vp = document.getElementById('viewport-area').getBoundingClientRect();
        const zw = (vp.width - 60) / rect.width * zoomLevel;
        const zh = (vp.height - 60) / rect.height * zoomLevel;
        zoomLevel = Math.max(0.2, Math.min(3, Math.min(zw, zh)));
        panX = 0; panY = 0; updateViewportScale();
    }
    function updateViewportScale() {
        document.getElementById('zoom-text').innerText = `${Math.round(zoomLevel * 100)}%`;
        canvasWrapper.style.transform = `scale(${zoomLevel}) translate(${panX}px, ${panY}px)`;
        if (canvasSelected && dragMode !== 'canvas-resize') drawCanvasHandles();
    }

    // =============================================================
    //  EVENT WIRING
    // =============================================================
    function registerGlobalEvents() {
        // Selection + shape-drag start (Pointer / Node modes)
        svgSandbox.addEventListener('mousedown', (e) => {
            if (isAltPressed) return;                      // let the viewport pan
            if (currentMode !== 'select' && currentMode !== 'node') return;
            const el = e.target.closest('path, polygon, polyline, rect, circle, ellipse');
            if (!el || !svgSandbox.contains(el)) return;
            e.stopPropagation();

            // If this shape is part of a multi-selection, drag the whole group
            if (selection.length > 1 && selection.includes(el)) {
                const u = clientToSvgUser(e.clientX, e.clientY);
                groupDragStart = { ux: u.x, uy: u.y, items: selection.map(s => { const t = getTransformState(s); return { el: s, tx: t.tx, ty: t.ty, deg: t.deg }; }) };
                dragMode = 'group';
                HistoryManager.begin();
                return;
            }

            // Otherwise select just this one and start a single-shape move
            if (!selectedPath || selectedPath.id !== el.id || selection.length > 1) selectElementById(el.id);
            const u = clientToSvgUser(e.clientX, e.clientY);
            const { tx, ty, deg } = getTransformState(selectedPath);
            shapeDragStart = { ux: u.x, uy: u.y, tx, ty, deg };
            dragMode = 'shape';
            HistoryManager.begin();
        });

        // Clicks: draw-tool creation + empty artboard selects the CANVAS
        svgSandbox.addEventListener('click', (e) => {
            if (currentMode === 'draw-path' || currentMode === 'draw-rect' || currentMode === 'draw-circle') { handleCanvasClick(e); return; }
            if (didMarquee) { didMarquee = false; return; }
            const el = e.target.closest('path, polygon, polyline, rect, circle, ellipse');
            if (el) return;                 // shape selection handled on mousedown
            e.stopPropagation();
            selectCanvas();                 // clicked empty artboard → select the canvas
        });

        // Click on the grey area outside the artboard → deselect everything
        document.getElementById('viewport-area').addEventListener('click', (e) => {
            if (didMarquee) { didMarquee = false; return; }
            if (svgSandbox.contains(e.target)) return;      // handled above
            if (e.target.closest('#handles-overlay')) return; // clicked a handle
            clearSelection();
            clearCanvasSelection();
        });

        // Right-click context menu
        const viewportArea = document.getElementById('viewport-area');
        viewportArea.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            const el = e.target.closest('path, polygon, polyline, rect, circle, ellipse');
            if (el && svgSandbox.contains(el)) selectElementById(el.id);
            if (selectedPath) {
                contextMenu.style.left = `${e.clientX}px`;
                contextMenu.style.top = `${e.clientY}px`;
                contextMenu.classList.remove('hidden');
                ctxDeleteNode.classList.toggle('hidden', !(selectedHandle && selectedHandle.kind === 'anchor' && selectedPath.tagName === 'path'));
            }
        });
        document.addEventListener('click', () => contextMenu.classList.add('hidden'));

        ctxDeleteNode.addEventListener('click', () => deleteSelectedAnchor());
        ctxDeleteElement.addEventListener('click', () => { HistoryManager.record(); deleteSelectedElement(); });
        ctxDuplicateElement.addEventListener('click', duplicateSelected);
        ctxBringFront.addEventListener('click', () => { if (!selectedPath) return; HistoryManager.record(); selectedPath.parentNode.appendChild(selectedPath); drawHandles(); syncCanvasDataUI(); showToast('Moved to front'); });
        ctxSendBack.addEventListener('click', () => { if (!selectedPath) return; HistoryManager.record(); const p = selectedPath.parentNode; p.insertBefore(selectedPath, p.firstChild); drawHandles(); syncCanvasDataUI(); showToast('Moved to back'); });

        // Wheel zoom / pan
        viewportArea.addEventListener('wheel', (e) => {
            e.preventDefault();
            if (e.ctrlKey) adjustZoom(-e.deltaY * 0.005);
            else { panX -= e.deltaX / zoomLevel; panY -= e.deltaY / zoomLevel; updateViewportScale(); }
        }, { passive: false });

        // Keyboard
        window.addEventListener('keydown', (e) => {
            // Undo/redo work even while a field is focused (Ctrl/Cmd+Z, Ctrl/Cmd+Y, Cmd+Shift+Z)
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
                e.preventDefault();
                if (e.shiftKey) HistoryManager.redoAction(); else HistoryManager.undoAction();
                return;
            }
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); HistoryManager.redoAction(); return; }

            if (document.activeElement.tagName === 'INPUT' || document.activeElement.tagName === 'TEXTAREA') return;

            if (e.key === 'Delete' || e.key === 'Backspace') {
                e.preventDefault();
                if (selection.length > 1) {
                    HistoryManager.record(); const n = selection.length; selection.forEach(el => el.remove()); clearSelection(); syncCanvasDataUI(); showToast(`Deleted ${n} layers`);
                } else if (selectedHandle && selectedHandle.kind === 'anchor' && selectedPath && selectedPath.tagName === 'path') {
                    deleteSelectedAnchor();                     // delete just the node
                } else if (selectedPath) {
                    HistoryManager.record(); deleteSelectedElement();
                }
                return;
            }
            if (e.key === 'Escape') { if (currentMode === 'draw-path') finishDrawingPath(); else { clearSelection(); clearCanvasSelection(); switchCurrentEditorMode('select'); } return; }
            if (['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.key) && (selectedPath || selection.length > 1)) {
                e.preventDefault();
                HistoryManager.record();
                if (selection.length > 1) nudgeSelection(e.key, e.shiftKey ? 10 : 1);
                else nudgeSelectedElement(e.key, e.shiftKey ? 10 : 1);
                return;
            }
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

        // Alt-drag panning
        window.addEventListener('keydown', (e) => { if (e.key === 'Alt') { isAltPressed = true; if (dragMode !== 'pan') viewportArea.style.cursor = 'grab'; } });
        window.addEventListener('keyup',   (e) => { if (e.key === 'Alt') { isAltPressed = false; if (dragMode !== 'pan') viewportArea.style.cursor = 'default'; } });
        viewportArea.addEventListener('mousedown', (e) => {
            if (isAltPressed) { dragMode = 'pan'; dragStartX = e.clientX - panX; dragStartY = e.clientY - panY; viewportArea.style.cursor = 'grabbing'; return; }
            if (currentMode !== 'select') return;
            if (dragMode) return;                              // a shape/handle already grabbed
            if (e.target.closest('#handles-overlay')) return;  // clicked a resize/node handle
            marquePending = { x: e.clientX, y: e.clientY };     // may become a marquee on move
        });

        window.addEventListener('mousemove', handleGlobalMove);
        window.addEventListener('mouseup', handleDragEnd);

        // Zoom controls
        document.getElementById('btn-zoom-in').addEventListener('click', () => adjustZoom(0.15));
        document.getElementById('btn-zoom-out').addEventListener('click', () => adjustZoom(-0.15));
        document.getElementById('btn-zoom-fit').addEventListener('click', zoomToFit);

        // Tabs
        document.getElementById('tab-btn-properties').addEventListener('click', () => toggleEditorTab('properties'));
        document.getElementById('tab-btn-code').addEventListener('click', () => toggleEditorTab('code'));

        // Utility toggles
        document.getElementById('grid-toggle').addEventListener('change', (e) => {
            const v = document.getElementById('viewport-area');
            e.target.checked ? v.classList.add('grid-bg') : v.classList.remove('grid-bg');
        });
        document.getElementById('outline-toggle').addEventListener('change', (e) => {
            svgSandbox.querySelectorAll('path, polygon, polyline, rect, circle, ellipse').forEach(t => {
                if (e.target.checked) { t.style.outline = ''; t.dataset._of = t.getAttribute('fill') || ''; t.style.stroke = '#10b981'; t.style.strokeWidth = '1px'; t.style.fillOpacity = '0.25'; }
                else { t.style.stroke = ''; t.style.strokeWidth = ''; t.style.fillOpacity = ''; }
            });
        });

        // Tools
        toolSelect.addEventListener('click', () => switchCurrentEditorMode('select'));
        toolNodes.addEventListener('click', () => switchCurrentEditorMode('node'));
        btnDrawPath.addEventListener('click', () => switchCurrentEditorMode('draw-path'));
        btnDrawRect.addEventListener('click', () => switchCurrentEditorMode('draw-rect'));
        btnDrawCircle.addEventListener('click', () => switchCurrentEditorMode('draw-circle'));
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
            const deg = parseFloat(e.target.value); rotateVal.innerText = `${Math.round(deg)}°`;
            const s = getTransformState(selectedPath);
            setTransformState(selectedPath, { tx: s.tx, ty: s.ty, deg });
            drawHandles(); syncLiveCode();
        });

        document.getElementById('btn-export').addEventListener('click', triggerSVGDownload);
    }

    function duplicateSelected() {
        if (!selectedPath) return;
        HistoryManager.record();
        const clone = selectedPath.cloneNode(true);
        clone.classList.remove('canvas-selected');
        clone.id = (selectedPath.id.split('-')[0] || 'layer') + '-' + generateId().split('-')[1];
        // offset via transform so geometry stays intact
        const s = getTransformState(selectedPath);
        setTransformState(clone, { tx: s.tx + 15, ty: s.ty + 15, deg: s.deg });
        getSvg().appendChild(clone);
        syncCanvasDataUI();
        selectElementById(clone.id);
        showToast('Element duplicated');
    }

    function nudgeSelectedElement(key, amt) {
        if (!selectedPath) return;
        const s = getTransformState(selectedPath);
        if (key === 'ArrowLeft')  s.tx -= amt;
        if (key === 'ArrowRight') s.tx += amt;
        if (key === 'ArrowUp')    s.ty -= amt;
        if (key === 'ArrowDown')  s.ty += amt;
        setTransformState(selectedPath, s);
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
        [toolSelect, toolNodes, btnDrawPath, btnDrawRect, btnDrawCircle].forEach(b => b.className = base);
        noticeBar.classList.add('hidden');
        drawingPoints = [];

        if (mode === 'select') {
            toolSelect.className = active;
            if (selectedPath) { buildHandles(selectedPath); drawHandles(); }
            else if (canvasSelected) drawCanvasHandles();
            else clearHandlesOverlay();
        } else if (mode === 'node') {
            clearCanvasSelection();
            if (!selectedPath) { triggerAlert('No Selection', 'Select an element first, then switch to Node Sculptor to edit its points.'); switchCurrentEditorMode('select'); return; }
            toolNodes.className = active;
            buildHandles(selectedPath); drawHandles();
        } else {
            clearCanvasSelection();
            clearHandlesOverlay();
            if (mode === 'draw-path')   { btnDrawPath.className = active;   noticeText.innerText = 'Pen Tool: click to place points. Press Esc or Enter to finish.'; }
            if (mode === 'draw-rect')   { btnDrawRect.className = active;   noticeText.innerText = 'Rectangle: click on the canvas to drop a rectangle.'; }
            if (mode === 'draw-circle') { btnDrawCircle.className = active; noticeText.innerText = 'Circle: click on the canvas to drop a circle.'; }
            noticeBar.classList.remove('hidden');
        }
        showToast(`Tool: ${mode.replace('-', ' ').toUpperCase()}`);
    }

    async function copyCurrentCode() {
        const text = liveCodeInspector.value;
        try { await navigator.clipboard.writeText(text); showToast('Raw XML copied'); }
        catch { liveCodeInspector.select(); try { document.execCommand('copy'); } catch (_) {} showToast('Copied'); }
    }

    function triggerSVGDownload() {
        const mainSvg = getSvg();
        if (!mainSvg) { triggerAlert('Empty Workspace', 'Nothing loaded to export yet.'); return; }
        const hadSel = selectedPath;
        if (hadSel) hadSel.classList.remove('canvas-selected');
        clearHandlesOverlay();

        const clone = mainSvg.cloneNode(true);
        clone.querySelectorAll('path, polygon, polyline, rect, circle, ellipse').forEach(el => {
            el.removeAttribute('class');
            el.removeAttribute('style');
        });
        const svgString = new XMLSerializer().serializeToString(clone);
        const blob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = 'sculpted_vector_drawing.svg';
        document.body.appendChild(a); a.click(); document.body.removeChild(a);
        URL.revokeObjectURL(url);
        showToast('Clean SVG downloaded');

        if (hadSel) { hadSel.classList.add('canvas-selected'); buildHandles(hadSel); drawHandles(); }
    }

    // =============================================================
    //  IMPORT WIRING
    // =============================================================
    function setupDragAndDrop() {
        const dropOverlay = document.getElementById('drag-drop-zone');
        window.addEventListener('dragenter', (e) => { e.preventDefault(); dropOverlay.classList.remove('opacity-0'); dropOverlay.classList.add('opacity-100'); });
        dropOverlay.addEventListener('dragover', (e) => e.preventDefault());
        dropOverlay.addEventListener('dragleave', (e) => { e.preventDefault(); if (e.relatedTarget === null) { dropOverlay.classList.remove('opacity-100'); dropOverlay.classList.add('opacity-0'); } });
        dropOverlay.addEventListener('drop', (e) => {
            e.preventDefault(); dropOverlay.classList.remove('opacity-100'); dropOverlay.classList.add('opacity-0');
            const file = e.dataTransfer.files[0];
            if (file && (file.type === 'image/svg+xml' || file.name.endsWith('.svg'))) loadSvgFile(file);
            else triggerAlert('Unsupported Format', 'Only valid SVG vector files are supported.');
        });
        document.getElementById('svg-import').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) loadSvgFile(f); e.target.value = ''; });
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
    function loadSvgFile(file) { const r = new FileReader(); r.onload = (e) => injectSvgData(e.target.result); r.readAsText(file); }
