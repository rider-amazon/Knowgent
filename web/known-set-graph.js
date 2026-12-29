import { query } from './api.js';
import { el, ib, icon, createHeaderFold } from './dom.js';

const NS = 'http://www.w3.org/2000/svg';
const STATUS_META = {
  solid:     { label: '稳固', cls: 'ks-solid' },
  fragile:   { label: '薄弱', cls: 'ks-fragile' },
  regressed: { label: '回退', cls: 'ks-regressed' },
  skipped:   { label: '跳过', cls: 'ks-skipped' },
  unseen:    { label: '未学', cls: 'ks-unseen' },
};

function svgEl(tag, attrs = {}) {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

function latestConceptEvidence(reports = [], conceptId) {
  const merged = reports
    .filter(r => r.status === 'merged')
    .slice()
    .sort((a, b) => Date.parse(a.createdAt || 0) - Date.parse(b.createdAt || 0));
  let hit = null;
  for (const r of merged) {
    const list = r.payload?.conceptAssessments ?? [];
    for (const item of list) {
      if (item.conceptId === conceptId && item.outcome !== 'not_tested') {
        hit = {
          note: item.note || '',
          quote: item.evidence?.[0]?.quote || '',
          createdAt: Date.parse(r.createdAt || 0) || 0,
        };
      }
    }
  }
  return hit;
}

function proposedConceptMeta(reports = []) {
  const map = new Map();
  const merged = reports
    .filter(r => r.status === 'merged')
    .slice()
    .sort((a, b) => Date.parse(a.createdAt || 0) - Date.parse(b.createdAt || 0));
  for (const r of merged) {
    const accepted = new Set(r.acceptedProposedConceptIds ?? []);
    if (!accepted.size) continue;
    for (const p of (r.payload?.proposedConcepts ?? [])) {
      if (accepted.has(p.id)) map.set(p.id, { reason: p.reason || '', nodeId: r.nodeId });
    }
  }
  return map;
}

function buildCourseGraphData(course, route, knownSet = [], reports = []) {
  const concepts = route?.concepts ?? [];
  const relations = route?.conceptRelations ?? [];
  const nodesDef = route?.nodes ?? [];
  const knownMap = new Map(knownSet.map(k => [k.conceptId, k]));
  const proposedMap = proposedConceptMeta(reports);

  const nodes = concepts.map((c, idx) => {
    const firstNodeIdx = nodesDef.findIndex(n => (n.conceptIds ?? []).includes(c.id));
    const nodeIdx = firstNodeIdx >= 0 ? firstNodeIdx : idx;
    const nodeTitle = firstNodeIdx >= 0 ? `第 ${firstNodeIdx + 1} 节 · ${nodesDef[firstNodeIdx].title}` : '课程概念';
    const ks = knownMap.get(c.id);
    const status = ks?.status ?? 'unseen';
    const ev = latestConceptEvidence(reports, c.id);
    const proposed = proposedMap.get(c.id);
    return {
      id: c.id,
      name: c.name,
      scopeNote: c.scopeNote || '',
      nodeIndex: nodeIdx,
      nodeTitle,
      course: course.title,
      courseId: course.id,
      status,
      isProposed: Boolean(proposed),
      proposedReason: proposed?.reason || '',
      note: ev?.note || c.scopeNote || (status === 'unseen' ? '尚未学习该概念。' : `当前状态：${STATUS_META[status]?.label ?? status}`),
      quote: ev?.quote || '',
      updatedAt: ev?.createdAt ?? 0,
    };
  });

  const valid = new Set(nodes.map(n => n.id));
  const rawEdges = relations
    .filter(r => valid.has(r.from) && valid.has(r.to) && r.from !== r.to)
    // Domain stores requires as (current -> prereq); visual arrow flows prereq -> current
    .map(r => (r.type === 'requires'
      ? { from: r.to, to: r.from, type: 'requires' }
      : { from: r.from, to: r.to, type: r.type }));
  // Deduplicate parallel edges on the same concept pair (requires > extends > contrasts) for legacy drafts
  const rank = { requires: 3, extends: 2, contrasts: 1 };
  const byPair = new Map();
  for (const e of rawEdges) {
    const pk = [e.from, e.to].sort().join('\0');
    const prev = byPair.get(pk);
    if (!prev || (rank[e.type] ?? 0) > (rank[prev.type] ?? 0)) byPair.set(pk, e);
  }
  const edges = [...byPair.values()];

  return { nodes, edges };
}

function buildProfileGraphData(courseEntries) {
  // Merge same-name concepts across courses, strictly keeping the latest merged report status
  const byKey = new Map();
  const idRemap = new Map(); // `${courseId}:${conceptId}` -> merged node id
  const rawEdges = [];

  for (const entry of courseEntries) {
    const { nodes, edges } = buildCourseGraphData(entry.course, entry.route, entry.knownSet, entry.reports);
    for (const n of nodes) {
      const key = n.name.trim().toLowerCase();
      const fullKey = `${n.courseId}:${n.id}`;
      const existing = byKey.get(key);
      if (!existing) {
        const mergedId = `p:${key}`;
        byKey.set(key, { ...n, id: mergedId, courses: [n.course] });
        idRemap.set(fullKey, mergedId);
      } else {
        idRemap.set(fullKey, existing.id);
        if (!existing.courses.includes(n.course)) existing.courses.push(n.course);
        if (n.isProposed) {
          existing.isProposed = true;
          if (n.proposedReason && !existing.proposedReason) existing.proposedReason = n.proposedReason;
        }
        const existingRank = existing.status === 'unseen' ? -1 : existing.updatedAt;
        const incomingRank = n.status === 'unseen' ? -1 : n.updatedAt;
        if (incomingRank > existingRank || (incomingRank === existingRank && existing.status === 'unseen' && n.status !== 'unseen')) {
          Object.assign(existing, {
            status: n.status,
            note: n.note,
            quote: n.quote,
            updatedAt: n.updatedAt,
            course: n.course,
            nodeTitle: n.nodeTitle,
          });
        }
      }
    }
    for (const e of edges) {
      rawEdges.push({ fromKey: `${entry.course.id}:${e.from}`, toKey: `${entry.course.id}:${e.to}`, type: e.type });
    }
  }

  const nodes = [...byKey.values()];
  const rank = { requires: 3, extends: 2, contrasts: 1 };
  const byPair = new Map();
  for (const e of rawEdges) {
    const from = idRemap.get(e.fromKey), to = idRemap.get(e.toKey);
    if (!from || !to || from === to) continue;
    const pk = [from, to].sort().join('\0');
    const prev = byPair.get(pk);
    if (!prev || (rank[e.type] ?? 0) > (rank[prev.type] ?? 0)) byPair.set(pk, { from, to, type: e.type });
  }
  const edges = [...byPair.values()];
  const courses = [...new Set(nodes.map(n => n.course))];
  return { nodes, edges, courses };
}

function layoutUniversalDAG(rawNodes, rawEdges) {
  if (!rawNodes.length) return { nodes: [], guides: [], bounds: { minX: -200, maxX: 200, minY: -150, maxY: 150 }, meta: '暂无概念数据' };
  const byId = new Map(rawNodes.map(n => [n.id, n]));
  const ids = new Set(rawNodes.map(n => n.id));
  const reqParents = Object.fromEntries(rawNodes.map(n => [n.id, []]));
  const reqChildren = Object.fromEntries(rawNodes.map(n => [n.id, []]));
  const allAdj = Object.fromEntries(rawNodes.map(n => [n.id, []]));
  const softAdj = Object.fromEntries(rawNodes.map(n => [n.id, []]));

  for (const e of rawEdges) {
    if (!ids.has(e.from) || !ids.has(e.to) || e.from === e.to) continue;
    allAdj[e.from].push(e.to);
    allAdj[e.to].push(e.from);
    if (e.type === 'requires') {
      reqParents[e.to].push(e.from);
      reqChildren[e.from].push(e.to);
    } else {
      softAdj[e.from].push(e.to);
      softAdj[e.to].push(e.from);
    }
  }

  // 1. Split into undirected connected components so independent modules never tangle
  const visited = new Set();
  const components = [];
  for (const n of rawNodes) {
    if (visited.has(n.id)) continue;
    const comp = [];
    const queue = [n.id];
    visited.add(n.id);
    while (queue.length) {
      const cur = queue.shift();
      comp.push(byId.get(cur));
      for (const nxt of allAdj[cur]) {
        if (!visited.has(nxt)) { visited.add(nxt); queue.push(nxt); }
      }
    }
    comp.sort((a, b) => (a.nodeIndex ?? 0) - (b.nodeIndex ?? 0));
    components.push(comp);
  }

  // Group isolated singletons together into a clean compact block instead of scattering them
  const multiComps = components.filter(c => c.length > 1);
  const singletons = components.filter(c => c.length === 1).flat();
  multiComps.sort((a, b) => b.length - a.length || ((a[0]?.nodeIndex ?? 0) - (b[0]?.nodeIndex ?? 0)));

  const colGap = 215, rowGap = 98;
  const hasAnyReq = rawEdges.some(e => e.type === 'requires');

  // 2. Layout each connected component with ASAP + Pull-Right + 6-pass Barycenter sweep
  const layoutComponent = (compNodes) => {
    const cIds = new Set(compNodes.map(n => n.id));
    const depth = {};
    const visiting = new Set();
    const getDepth = (id) => {
      if (depth[id] !== undefined) return depth[id];
      if (visiting.has(id)) return 0;
      visiting.add(id);
      const ps = reqParents[id].filter(p => cIds.has(p));
      depth[id] = ps.length ? Math.max(...ps.map(getDepth)) + 1 : 0;
      visiting.delete(id);
      return depth[id];
    };

    const compHasReq = compNodes.some(n => reqParents[n.id].some(p => cIds.has(p)) || reqChildren[n.id].some(ch => cIds.has(ch)));
    if (!compHasReq) {
      // Pure contrasts/extends cluster (e.g. parallel anatomy module): spread cleanly in 2-3 columns
      const colsCount = Math.min(3, Math.max(1, Math.ceil(Math.sqrt(compNodes.length))));
      const perCol = Math.max(1, Math.ceil(compNodes.length / colsCount));
      compNodes.forEach((n, i) => { depth[n.id] = Math.floor(i / perCol); });
    } else {
      compNodes.forEach(n => {
        if (reqParents[n.id].some(p => cIds.has(p)) || reqChildren[n.id].some(ch => cIds.has(ch))) getDepth(n.id);
      });
      // Pull-right tightening: move parents closer to their earliest child to eliminate needless multi-column spans
      const reqOrder = compNodes.filter(n => depth[n.id] !== undefined).sort((a, b) => depth[b.id] - depth[a.id]);
      for (const n of reqOrder) {
        const ch = reqChildren[n.id].filter(x => cIds.has(x) && depth[x] !== undefined);
        if (ch.length) {
          const minChildCol = Math.min(...ch.map(x => depth[x]));
          if (minChildCol - 1 > depth[n.id]) depth[n.id] = minChildCol - 1;
        }
      }
      // Place soft-only nodes next to their connected neighbors
      for (let pass = 0; pass < 3; pass++) {
        for (const n of compNodes) {
          if (depth[n.id] !== undefined) continue;
          const nbCols = softAdj[n.id].filter(x => cIds.has(x) && depth[x] !== undefined).map(x => depth[x]);
          if (nbCols.length) depth[n.id] = Math.round(nbCols.reduce((a, b) => a + b, 0) / nbCols.length);
        }
      }
      compNodes.forEach(n => { if (depth[n.id] === undefined) depth[n.id] = 0; });
    }

    const minC = Math.min(...Object.values(depth));
    for (const id of Object.keys(depth)) depth[id] -= minC;
    const maxC = Math.max(0, ...Object.values(depth));
    const cols = Array.from({ length: maxC + 1 }, () => []);
    compNodes.forEach((n, idx) => cols[depth[n.id]].push({ ...n, col: depth[n.id], _idx: idx }));
    cols.forEach(col => col.sort((a, b) => (a.nodeIndex ?? 0) - (b.nodeIndex ?? 0) || a._idx - b._idx));

    // Track fractional row rank for barycenter sweeping
    const rankMap = new Map();
    const syncRanks = () => {
      for (const col of cols) {
        const offset = -(col.length - 1) / 2;
        col.forEach((n, i) => rankMap.set(n.id, offset + i));
      }
    };
    syncRanks();

    const barycenter = (n, dir) => {
      let sum = 0, w = 0;
      const primary = dir > 0 ? reqParents[n.id] : reqChildren[n.id];
      for (const nb of primary) {
        if (cIds.has(nb) && rankMap.has(nb) && depth[nb] !== depth[n.id]) { sum += rankMap.get(nb) * 2.2; w += 2.2; }
      }
      for (const nb of softAdj[n.id]) {
        if (cIds.has(nb) && rankMap.has(nb)) { sum += rankMap.get(nb) * 0.9; w += 0.9; }
      }
      return w > 0 ? sum / w : (rankMap.get(n.id) ?? 0);
    };

    for (let sweep = 0; sweep < 6; sweep++) {
      // Left -> right
      for (let c = 1; c <= maxC; c++) {
        cols[c].sort((a, b) => barycenter(a, 1) - barycenter(b, 1) || (a.nodeIndex ?? 0) - (b.nodeIndex ?? 0));
        syncRanks();
      }
      // Right -> left
      for (let c = maxC - 1; c >= 0; c--) {
        cols[c].sort((a, b) => barycenter(a, -1) - barycenter(b, -1) || (a.nodeIndex ?? 0) - (b.nodeIndex ?? 0));
        syncRanks();
      }
    }

    const maxRows = Math.max(1, ...cols.map(c => c.length));
    const width = Math.max(1, maxC) * colGap;
    const height = Math.max(1, maxRows - 1) * rowGap;
    const placed = [];
    cols.forEach((col, c) => {
      const startY = -((col.length - 1) * rowGap) / 2;
      col.forEach((n, i) => {
        placed.push({ ...n, col: c, lx: c * colGap, ly: startY + i * rowGap });
      });
    });
    return { nodes: placed, colCount: maxC + 1, width, height, compHasReq };
  };

  const blocks = multiComps.map(layoutComponent);
  if (singletons.length) {
    const colsCount = Math.min(4, Math.max(1, Math.ceil(Math.sqrt(singletons.length))));
    const rowsCount = Math.ceil(singletons.length / colsCount);
    const placed = singletons.map((n, i) => {
      const c = i % colsCount, r = Math.floor(i / colsCount);
      return { ...n, col: c, lx: c * colGap, ly: (r - (rowsCount - 1) / 2) * rowGap };
    });
    blocks.push({ nodes: placed, colCount: colsCount, width: Math.max(0, colsCount - 1) * colGap, height: Math.max(0, rowsCount - 1) * rowGap, compHasReq: false });
  }

  // 3. Arrange component blocks: stack vertically for deep DAGs, or wrap into a 2-column grid for wide/parallel courses (e.g. anatomy)
  const blockGapY = 128, blockGapX = 180;
  const totalStackH = blocks.reduce((s, b) => s + b.height + blockGapY, 0);
  const maxBlockW = Math.max(colGap, ...blocks.map(b => b.width));
  const useGridBlocks = blocks.length >= 3 && totalStackH > maxBlockW * 1.45;

  const placedAll = [];
  let guides = [];

  if (useGridBlocks) {
    const gridCols = blocks.length >= 5 ? 3 : 2;
    const colHeights = Array(gridCols).fill(0);
    const colWidths = Array(gridCols).fill(0);
    const assignments = blocks.map(b => {
      let best = 0;
      for (let i = 1; i < gridCols; i++) if (colHeights[i] < colHeights[best]) best = i;
      const yTop = colHeights[best];
      colHeights[best] += b.height + blockGapY;
      colWidths[best] = Math.max(colWidths[best], b.width);
      return { block: b, gc: best, yTop };
    });
    const colX = [0];
    for (let i = 1; i < gridCols; i++) colX[i] = colX[i - 1] + colWidths[i - 1] + blockGapX;
    for (const { block, gc, yTop } of assignments) {
      const cy = yTop + block.height / 2;
      for (const n of block.nodes) {
        const tx = colX[gc] + n.lx, ty = cy + n.ly;
        placedAll.push({ ...n, tx, ty, x: tx, y: ty, vx: 0, vy: 0 });
      }
    }
  } else {
    let cursorY = 0;
    for (const block of blocks) {
      const cy = cursorY + block.height / 2;
      for (const n of block.nodes) {
        const tx = n.lx, ty = cy + n.ly;
        placedAll.push({ ...n, tx, ty, x: tx, y: ty, vx: 0, vy: 0 });
      }
      cursorY += block.height + blockGapY;
    }
    const maxCol = Math.max(0, ...placedAll.map(n => n.col ?? 0));
    const ys = placedAll.map(n => n.ty);
    const minY = Math.min(...ys) - 65, maxY = Math.max(...ys) + 65;
    guides = Array.from({ length: maxCol + 1 }, (_, c) => ({
      type: 'col', x: c * colGap, y1: minY + 18, y2: maxY - 12,
      label: hasAnyReq ? `L${c + 1}` : `阶段 ${c + 1}`,
    }));
  }

  const xs = placedAll.map(n => n.tx), ys = placedAll.map(n => n.ty);
  const minY = Math.min(...ys) - 65, maxY = Math.max(...ys) + 65;
  const layerCount = useGridBlocks ? blocks.length : (Math.max(0, ...placedAll.map(n => n.col ?? 0)) + 1);
  return {
    nodes: placedAll,
    guides,
    bounds: { minX: Math.min(...xs) - 105, maxX: Math.max(...xs) + 105, minY: minY - 25, maxY: maxY + 25 },
    meta: `${placedAll.length} 个概念 · ${rawEdges.length} 条关系 · ${useGridBlocks ? `${layerCount} 个知识模块` : `${layerCount} 层`}`,
  };
}

function layoutUniversalProfile(rawNodes, rawEdges, courses) {
  if (!rawNodes.length) return { nodes: [], guides: [], bounds: { minX: -200, maxX: 200, minY: -150, maxY: 150 }, meta: '暂无概念数据' };

  const gridCols = Math.min(3, Math.max(1, Math.ceil(Math.sqrt(courses.length))));
  const anchors = {};
  const spreadX = 430, spreadY = 340;
  courses.forEach((cname, i) => {
    const col = i % gridCols;
    const row = Math.floor(i / gridCols);
    const colsInRow = Math.min(gridCols, courses.length - row * gridCols);
    anchors[cname] = {
      x: (col - (colsInRow - 1) / 2) * spreadX,
      y: row * spreadY + (col % 2 === 1 ? -32 : 24),
    };
  });

  // Topological seeding per course cluster to minimize edge crossings before force relaxation
  const reqParents = Object.fromEntries(rawNodes.map(n => [n.id, []]));
  for (const e of rawEdges) {
    if (e.type === 'requires' && reqParents[e.to] && reqParents[e.from]) {
      reqParents[e.to].push(e.from);
    }
  }
  const depthMap = {};
  const vis = new Set();
  const getDepth = (id) => {
    if (depthMap[id] !== undefined) return depthMap[id];
    if (vis.has(id)) return 0;
    vis.add(id);
    const ps = reqParents[id] || [];
    depthMap[id] = ps.length ? Math.max(...ps.map(getDepth)) + 1 : 0;
    vis.delete(id);
    return depthMap[id];
  };
  rawNodes.forEach(n => getDepth(n.id));

  const simNodes = [];
  courses.forEach((cname) => {
    const anc = anchors[cname];
    const members = rawNodes.filter(n => n.course === cname);
    const maxD = Math.max(0, ...members.map(m => depthMap[m.id] || 0));
    const layers = Array.from({ length: maxD + 1 }, () => []);
    members.forEach(m => layers[depthMap[m.id] || 0].push(m));
    const posY = {};
    layers.forEach((layer, d) => {
      layer.sort((a, b) => {
        const pA = reqParents[a.id], pB = reqParents[b.id];
        const avgA = pA.length ? pA.reduce((s, p) => s + (posY[p] ?? 0), 0) / pA.length : (a.nodeIndex ?? 0) * 20;
        const avgB = pB.length ? pB.reduce((s, p) => s + (posY[p] ?? 0), 0) / pB.length : (b.nodeIndex ?? 0) * 20;
        return avgA - avgB || (a.nodeIndex ?? 0) - (b.nodeIndex ?? 0);
      });
      const colX = anc.x + (d - maxD / 2) * 58;
      layer.forEach((n, i) => {
        const ly = (i - (layer.length - 1) / 2) * 54;
        posY[n.id] = ly;
        simNodes.push({
          ...n,
          x: colX,
          y: anc.y + ly,
          vx: 0,
          vy: 0,
          ancX: colX,
          ancY: anc.y + ly * 0.65,
          isQuiet: n.status === 'unseen',
        });
      });
    });
  });

  const byId = new Map(simNodes.map(n => [n.id, n]));

  // Gentle force relaxation (160 iterations) preserving topological order with organic spacing
  for (let iter = 0; iter < 160; iter++) {
    const alpha = Math.max(0.06, 1 - iter / 180);
    for (let i = 0; i < simNodes.length; i++) {
      const a = simNodes[i];
      for (let j = i + 1; j < simNodes.length; j++) {
        const b = simNodes[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.hypot(dx, dy) || 0.1;
        const minW = (a.isQuiet && b.isQuiet) ? 44 : 96;
        const minH = (a.isQuiet && b.isQuiet) ? 36 : 52;
        const rep = (a.course === b.course ? 900 : 2400) / (dist * dist + 140);
        const fx = (dx / dist) * rep * alpha;
        const fy = (dy / dist) * rep * alpha;
        a.vx -= fx; a.vy -= fy;
        b.vx += fx; b.vy += fy;

        if (Math.abs(dx) < minW && Math.abs(dy) < minH) {
          const ox = (minW - Math.abs(dx)) * 0.14;
          const oy = (minH - Math.abs(dy)) * 0.14;
          if (ox < oy) {
            const s = dx >= 0 ? 1 : -1;
            a.vx -= s * ox; b.vx += s * ox;
          } else {
            const s = dy >= 0 ? 1 : -1;
            a.vy -= s * oy; b.vy += s * oy;
          }
        }
      }
    }
    for (const e of rawEdges) {
      const a = byId.get(e.from), b = byId.get(e.to);
      if (!a || !b) continue;
      const dx = b.x - a.x, dy = b.y - a.y;
      const dist = Math.hypot(dx, dy) || 1;
      const target = (a.isQuiet && b.isQuiet) ? 58 : 88;
      const pull = (dist - target) * 0.036 * alpha;
      const fx = (dx / dist) * pull, fy = (dy / dist) * pull;
      a.vx += fx; a.vy += fy;
      b.vx -= fx; b.vy -= fy;
    }
    for (const n of simNodes) {
      n.vx += (n.ancX - n.x) * 0.026 * alpha;
      n.vy += (n.ancY - n.y) * 0.022 * alpha;
      n.vx *= 0.80; n.vy *= 0.80;
      n.x += n.vx; n.y += n.vy;
    }
  }

  simNodes.forEach(n => { n.tx = n.x; n.ty = n.y; n.vx = 0; n.vy = 0; });

  const guides = courses.map(cname => {
    const members = simNodes.filter(n => n.course === cname);
    const cx = members.reduce((s, m) => s + m.x, 0) / Math.max(1, members.length);
    const minY = Math.min(...members.map(m => m.y));
    const learned = members.filter(m => m.status !== 'unseen').length;
    return { type: 'cluster-header', x: cx, y: minY - 34, title: cname, sub: `已接触 ${learned} / ${members.length}` };
  });

  const xs = simNodes.map(n => n.x), ys = simNodes.map(n => n.y);
  return {
    nodes: simNodes,
    guides,
    bounds: { minX: Math.min(...xs) - 90, maxX: Math.max(...xs) + 90, minY: Math.min(...ys) - 85, maxY: Math.max(...ys) + 60 },
    meta: `${courses.length} 门教学 · ${simNodes.length} 个概念（同名自动合并取最新状态）`,
  };
}

function edgePath(a, b, isDag) {
  if (!isDag) {
    return `M ${a.x.toFixed(1)} ${a.y.toFixed(1)} L ${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
  }
  const dxRaw = b.x - a.x;
  const colSpan = Math.abs((b.col ?? 0) - (a.col ?? 0));
  if (Math.abs(dxRaw) < 12 || colSpan === 0) {
    const bend = Math.min(54, 26 + Math.abs(b.y - a.y) * 0.22);
    const mx = Math.max(a.x, b.x) + bend, my = (a.y + b.y) / 2;
    return `M ${a.x.toFixed(1)} ${a.y.toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)}, ${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
  }
  if (colSpan > 1) {
    // Route multi-column edges gently above (avoids slicing through node labels placed underneath dots)
    const lift = -(26 + Math.min(3, colSpan) * 16);
    const cx1 = a.x + dxRaw * 0.34, cx2 = a.x + dxRaw * 0.66;
    return `M ${a.x.toFixed(1)} ${a.y.toFixed(1)} C ${cx1.toFixed(1)} ${(a.y + lift).toFixed(1)}, ${cx2.toFixed(1)} ${(b.y + lift).toFixed(1)}, ${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
  }
  const sx = dxRaw >= 0 ? 1 : -1;
  const dx = Math.max(36, Math.abs(dxRaw) * 0.44);
  return `M ${a.x.toFixed(1)} ${a.y.toFixed(1)} C ${(a.x + sx * dx).toFixed(1)} ${a.y.toFixed(1)}, ${(b.x - sx * dx).toFixed(1)} ${b.y.toFixed(1)}, ${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
}

export function knownSetView(container, tab, ctx) {
  let disposed = false;
  let mode = tab.mode || 'course'; // 'course' | 'profile'
  let previewTarget = tab.previewTarget || null; // 'draft' | 'proposal' | null
  let unseenLabelMode = 'auto'; // 'auto' | 'show' | 'hide'
  let selectedCourseId = tab.courseId || ctx.currentCourseId || '';
  let filter = 'all';
  let entries = [];
  let nodes = [], edges = [], guides = [];
  let worldBounds = { minX: -200, maxX: 200, minY: -150, maxY: 150 };
  let view = { x: 0, y: 0, k: 1 };
  let hoveredId = null, selectedId = null, dragNode = null, dragMoved = false;
  let panning = false, panStart = { x: 0, y: 0, vx: 0, vy: 0 };
  let animId = null;

  const header = el('header', { class: 'content-head ks-head' });
  const track = el('div', { class: 'ks-track', role: 'tablist', 'aria-label': '知识图谱视图轨道' });
  const trackWrap = el('div', { class: 'ks-track-wrap' }, track);
  const legend = el('div', { class: 'ks-legend' });
  const filterBar = el('div', { class: 'ks-subbar' }, trackWrap, legend);
  const headerFold = createHeaderFold('knownset', collapsed => {
    header.hidden = collapsed;
    filterBar.hidden = collapsed;
  });
  header.hidden = headerFold.isCollapsed();
  filterBar.hidden = headerFold.isCollapsed();
  const stageWrap = el('div', { class: 'graph-stage ks-stage' });
  const svg = svgEl('svg', { class: 'ks-svg' });
  const defs = svgEl('defs');
  // Fixed userSpaceOnUse markers so arrow size & node-edge clearance stay crisp regardless of stroke-width
  const marker = svgEl('marker', {
    id: 'ks-arrow', viewBox: '0 0 10 10', markerUnits: 'userSpaceOnUse',
    refX: 19.5, refY: 5, markerWidth: 10, markerHeight: 10, orient: 'auto',
  });
  marker.append(svgEl('path', { d: 'M 1 1.5 L 9.5 5 L 1 8.5 L 3.2 5 z', fill: 'currentColor', opacity: 0.92 }));
  const markerSm = svgEl('marker', {
    id: 'ks-arrow-sm', viewBox: '0 0 10 10', markerUnits: 'userSpaceOnUse',
    refX: 17, refY: 5, markerWidth: 9, markerHeight: 9, orient: 'auto',
  });
  markerSm.append(svgEl('path', { d: 'M 1 1.5 L 9.5 5 L 1 8.5 L 3.2 5 z', fill: 'currentColor', opacity: 0.92 }));
  defs.append(marker, markerSm);
  const viewport = svgEl('g');
  const gGuides = svgEl('g');
  const gEdges = svgEl('g');
  const gNodes = svgEl('g');
  viewport.append(gGuides, gEdges, gNodes);
  svg.append(defs, viewport);

  const emptyBox = el('div', { class: 'graph-empty', hidden: true });
  const popover = el('div', { class: 'ks-popover', hidden: true });
  stageWrap.append(svg, emptyBox, popover);

  const metaSpan = el('span', { class: 'ks-meta' }, '载入概念图谱…');
  const zoomLabel = el('span', { class: 'zoom' }, '100%');
  const footer = el('footer', { class: 'graph-footer' },
    metaSpan,
    el('span', { class: 'graph-hint' }, '拖动圆点晃动 · 拖动空白平移 · 滚轮缩放 · 点击圆点看诊断'),
    el('div', { class: 'tool-row' },
      ib('minus', '缩小图谱', () => zoomBy(0.88)),
      zoomLabel,
      ib('plus', '放大图谱', () => zoomBy(1.12)),
      ib('focus', '适应视口', () => fitToView()),
    ),
  );

  container.replaceChildren(header, filterBar, headerFold.dock, stageWrap, footer);

  // Horizontal mouse drag-to-scroll & edge fade for the schematic node track
  let trackDragging = false, trackDragged = false, trackStartX = 0, trackStartScroll = 0;
  function updateTrackFade() {
    const maxScroll = Math.max(0, track.scrollWidth - track.clientWidth);
    trackWrap.classList.toggle('fade-left', track.scrollLeft > 4);
    trackWrap.classList.toggle('fade-right', maxScroll > 4 && track.scrollLeft < maxScroll - 4);
  }
  track.addEventListener('scroll', updateTrackFade, { passive: true });
  track.addEventListener('wheel', ev => {
    if (track.scrollWidth <= track.clientWidth) return;
    if (Math.abs(ev.deltaY) > Math.abs(ev.deltaX)) {
      ev.preventDefault();
      track.scrollLeft += ev.deltaY;
      updateTrackFade();
    }
  }, { passive: false });
  track.addEventListener('pointerdown', ev => {
    if (ev.button !== 0 || track.scrollWidth <= track.clientWidth) return;
    trackDragging = true; trackDragged = false;
    trackStartX = ev.clientX; trackStartScroll = track.scrollLeft;
    track.classList.add('dragging');
  });
  const onTrackMove = ev => {
    if (!trackDragging) return;
    const dx = ev.clientX - trackStartX;
    if (Math.abs(dx) > 4) trackDragged = true;
    if (trackDragged) {
      track.scrollLeft = trackStartScroll - dx;
      updateTrackFade();
    }
  };
  const onTrackUp = () => {
    if (!trackDragging) return;
    trackDragging = false;
    track.classList.remove('dragging');
    if (trackDragged) setTimeout(() => { trackDragged = false; }, 0);
  };
  window.addEventListener('pointermove', onTrackMove);
  window.addEventListener('pointerup', onTrackUp);
  const trackResizeObs = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateTrackFade) : null;
  trackResizeObs?.observe(track);

  function applyTransform() {
    viewport.setAttribute('transform', `translate(${view.x.toFixed(1)}, ${view.y.toFixed(1)}) scale(${view.k.toFixed(3)})`);
    zoomLabel.textContent = `${Math.round(view.k * 100)}%`;
    const revealQuiet = mode === 'profile' && (unseenLabelMode === 'show' || (unseenLabelMode === 'auto' && view.k >= 1.35));
    stageWrap.classList.toggle('ks-show-quiet-labels', revealQuiet);
  }

  function zoomBy(factor, cx, cy) {
    const r = svg.getBoundingClientRect();
    const mx = cx ?? r.width / 2, my = cy ?? r.height / 2;
    const nextK = Math.max(0.32, Math.min(2.2, view.k * factor));
    const ratio = nextK / view.k;
    view.x = mx - (mx - view.x) * ratio;
    view.y = my - (my - view.y) * ratio;
    view.k = nextK;
    applyTransform();
  }

  function fitToView() {
    const r = svg.getBoundingClientRect();
    const vw = Math.max(300, r.width), vh = Math.max(260, r.height);
    const bw = Math.max(220, worldBounds.maxX - worldBounds.minX);
    const bh = Math.max(180, worldBounds.maxY - worldBounds.minY);
    view.k = Math.max(0.35, Math.min(1.15, Math.min((vw - 80) / bw, (vh - 80) / bh)));
    view.x = vw / 2 - ((worldBounds.minX + worldBounds.maxX) / 2) * view.k;
    view.y = vh / 2 - ((worldBounds.minY + worldBounds.maxY) / 2) * view.k;
    applyTransform();
  }

  function clientToWorld(ev) {
    const r = svg.getBoundingClientRect();
    return { x: (ev.clientX - r.left - view.x) / view.k, y: (ev.clientY - r.top - view.y) / view.k };
  }

  function hidePopover() { popover.hidden = true; selectedId = null; }

  function showPopover(n) {
    const st = STATUS_META[n.status] ?? STATUS_META.unseen;
    popover.replaceChildren(
      el('div', { class: 'ks-pop-head' },
        el('div', { class: 'ks-pop-title' },
          el('span', { class: `ks-dot-swatch ${st.cls}` }),
          el('strong', {}, n.name),
          el('span', { class: `badge ${st.cls}` }, st.label),
          n.isProposed ? el('span', { class: 'badge accent' }, '动态补录') : null,
        ),
        ib('close', '关闭详情', hidePopover, { class: 'icon-button row-action' }),
      ),
      el('p', { class: 'muted small' }, `${n.courses?.length > 1 ? n.courses.join(' / ') : n.course} · ${n.nodeTitle}`),
      n.scopeNote && n.scopeNote !== n.note ? el('p', { class: 'muted small' }, `定义范围：${n.scopeNote}`) : null,
      el('p', { class: 'ks-pop-note' }, n.note),
      n.isProposed && n.proposedReason ? el('p', { class: 'muted small' }, `补录说明：${n.proposedReason}`) : null,
    );
    popover.hidden = false;
  }

  function buildUnseenLabelButton() {
    const meta = {
      auto: { label: '未学文字：自动（放大或悬停显示，点击切换）', next: 'show' },
      show: { label: '未学文字：全部显示（点击切换）', next: 'hide' },
      hide: { label: '未学文字：隐藏（仅悬停显示，点击切换）', next: 'auto' },
    }[unseenLabelMode];
    const ico = svgEl('svg', { viewBox: '0 0 18 18', width: 17, height: 17, 'aria-hidden': 'true' });
    if (unseenLabelMode === 'show') {
      ico.append(svgEl('circle', { cx: 9, cy: 9, r: 6.5, fill: 'currentColor' }));
    } else if (unseenLabelMode === 'auto') {
      ico.append(
        svgEl('circle', { cx: 9, cy: 9, r: 6.5, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5 }),
        svgEl('circle', { cx: 9, cy: 9, r: 3, fill: 'currentColor' }),
      );
    } else {
      ico.append(svgEl('circle', { cx: 9, cy: 9, r: 6.5, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5 }));
    }
    return el('button', {
      type: 'button',
      class: 'icon-button ks-label-mode-btn',
      title: meta.label,
      'aria-label': meta.label,
      onclick: () => {
        unseenLabelMode = meta.next;
        renderHeader();
        applyTransform();
      },
    }, ico);
  }

  function activeCourseRoute(entry) {
    if (!entry) return { route: null, previewLabel: '' };
    if (previewTarget === 'proposal' && entry.proposalRoute?.concepts?.length) {
      return { route: entry.proposalRoute, previewLabel: '提案预览' };
    }
    if (previewTarget === 'draft' && !entry.route?.concepts?.length && entry.draftRoute?.concepts?.length) {
      return { route: entry.draftRoute, previewLabel: '草图预览' };
    }
    if (entry.route?.concepts?.length) return { route: entry.route, previewLabel: '' };
    if (entry.draftRoute?.concepts?.length) return { route: entry.draftRoute, previewLabel: '草图预览' };
    if (entry.proposalRoute?.concepts?.length) return { route: entry.proposalRoute, previewLabel: '提案预览' };
    return { route: null, previewLabel: '' };
  }

  function renderHeader() {
    const activeCourse = entries.find(e => e.course.id === selectedCourseId);
    const { previewLabel } = mode === 'course' ? activeCourseRoute(activeCourse) : { previewLabel: '' };
    const titleText = mode === 'profile' ? '个人知识画像' : (activeCourse?.course.title || '教学概念图谱');

    header.replaceChildren(
      el('div', {},
        el('p', { class: 'eyebrow' }, 'Known Set'),
        el('div', { class: 'ks-title-row' },
          el('h2', {}, titleText),
          previewLabel ? el('span', { class: 'badge warn' }, previewLabel) : null,
        ),
      ),
      el('div', { class: 'ks-controls tool-row' },
        mode === 'profile' ? buildUnseenLabelButton() : null,
        ib('retry', '刷新概念状态', () => void loadData()),
        headerFold.collapseBtn(),
      ),
    );
    headerFold.refresh(() => [
      mode === 'profile' ? buildUnseenLabelButton() : null,
      { icon: 'retry', label: '刷新概念状态', onclick: () => void loadData() },
      { icon: 'focus', label: '适应视口', onclick: () => fitToView() },
    ]);
  }

  function makeTrackNode(label, active, isRoot, onSelect) {
    const dotSvg = svgEl('svg', { viewBox: '0 0 16 16', width: 14, height: 14, class: 'ks-tn-ico', 'aria-hidden': 'true' });
    dotSvg.append(
      svgEl('circle', { cx: 8, cy: 8, r: 6, class: 'ks-tn-ring' }),
      svgEl('circle', { cx: 8, cy: 8, r: active ? 3.5 : 3.2, class: 'ks-tn-dot' }),
    );
    return el('button', {
      type: 'button',
      role: 'tab',
      'aria-selected': active ? 'true' : 'false',
      class: `ks-track-node${active ? ' active' : ''}${isRoot ? ' root' : ''}`,
      onclick: () => {
        if (trackDragged) return;
        onSelect();
      },
    }, dotSvg, el('span', {}, label));
  }

  function renderTrack() {
    const prevScroll = track.scrollLeft;
    const parts = [
      makeTrackNode('个人画像', mode === 'profile', true, () => {
        if (mode !== 'profile') { mode = 'profile'; previewTarget = null; rebuildGraph(); }
      }),
    ];
    entries.forEach((en, idx) => {
      parts.push(el('span', { class: `ks-track-line${idx === 0 ? ' root-gap' : ''}`, 'aria-hidden': 'true' }));
      const isAct = mode === 'course' && selectedCourseId === en.course.id;
      parts.push(makeTrackNode(en.course.title, isAct, false, () => {
        if (mode !== 'course' || selectedCourseId !== en.course.id) {
          mode = 'course';
          selectedCourseId = en.course.id;
          previewTarget = null;
          rebuildGraph();
        }
      }));
    });
    track.replaceChildren(...parts);
    track.scrollLeft = prevScroll;
    requestAnimationFrame(updateTrackFade);
  }

  function renderFilters() {
    renderTrack();
    const counts = { all: nodes.length, solid: 0, fragile: 0, regressed: 0, unseen: 0 };
    nodes.forEach(n => { if (counts[n.status] !== undefined) counts[n.status]++; });
    const items = [
      ['all', '全部', counts.all, ''],
      ['solid', '稳固', counts.solid, 'ks-solid'],
      ['fragile', '薄弱', counts.fragile, 'ks-fragile'],
      ['regressed', '回退', counts.regressed, 'ks-regressed'],
      ['unseen', '未学', counts.unseen, 'ks-unseen'],
    ];
    legend.replaceChildren(
      ...items.map(([key, label, cnt, cls]) =>
        el('button', {
          type: 'button',
          class: `ks-legend-btn${filter === key ? ' active' : ''}`,
          onclick: () => { filter = key; renderFilters(); },
        },
          cls ? el('span', { class: `ks-dot-swatch ${cls}` }) : null,
          label,
          el('span', { class: 'ks-cnt' }, String(cnt)),
        ),
      ),
    );
  }

  function buildSVG() {
    gGuides.replaceChildren(); gEdges.replaceChildren(); gNodes.replaceChildren();
    if (!nodes.length) {
      emptyBox.replaceChildren(
        icon('knownset', 32),
        el('strong', {}, mode === 'course' ? '该教学暂无概念图数据' : '还没有带概念定义的学习路线'),
        el('p', { class: 'small' }, '生成并确认带核心概念的新路线后，这里会自动呈现掌握状态图谱。'),
      );
      emptyBox.hidden = false;
      return;
    }
    emptyBox.hidden = true;

    for (const g of guides) {
      if (g.type === 'col') {
        gGuides.append(
          svgEl('line', { x1: g.x, y1: g.y1, x2: g.x, y2: g.y2, class: 'ks-guide-line' }),
          Object.assign(svgEl('text', { x: g.x, y: g.y1 - 8, 'text-anchor': 'middle', class: 'ks-guide-label' }), { textContent: g.label }),
        );
      } else if (g.type === 'cluster-header') {
        gGuides.append(
          Object.assign(svgEl('text', { x: g.x, y: g.y, 'text-anchor': 'middle', class: 'ks-cluster-label' }), { textContent: g.title }),
          Object.assign(svgEl('text', { x: g.x, y: g.y + 15, 'text-anchor': 'middle', class: 'ks-cluster-sub' }), { textContent: g.sub }),
        );
      }
    }

    const isProfile = mode === 'profile';
    edges.forEach((e, idx) => {
      const attrs = { class: `ks-edge${e.type !== 'requires' ? ' dashed' : ''}${isProfile ? ' ks-edge-profile' : ''}`, 'data-idx': idx };
      if (!isProfile && e.type === 'requires') attrs['marker-end'] = 'url(#ks-arrow)';
      gEdges.append(svgEl('path', attrs));
    });

    for (const n of nodes) {
      const st = STATUS_META[n.status] ?? STATUS_META.unseen;
      const isQuiet = isProfile && n.status === 'unseen';
      const dotR = isQuiet ? 4.6 : 6.5;
      const ringR = isQuiet ? 10 : 12;
      const g = svgEl('g', { class: `ks-node ${st.cls}${isQuiet ? ' ks-unseen-quiet' : ''}${n.isProposed ? ' ks-proposed' : ''}`, 'data-id': n.id });
      const hit = svgEl('circle', { r: 18, class: 'ks-hit' });
      const ring = svgEl('circle', { r: ringR, class: 'ks-focus-ring' });
      const proposedRing = n.isProposed ? svgEl('circle', { r: dotR + 3.4, class: 'ks-proposed-ring' }) : null;
      const dot = svgEl('circle', { r: dotR, class: 'ks-dot' });
      const label = Object.assign(svgEl('text', { y: isQuiet ? 18 : 22, 'text-anchor': 'middle', class: 'ks-label' }), { textContent: n.name });
      g.append(hit, ring, ...(proposedRing ? [proposedRing] : []), dot, label);
      g.addEventListener('pointerenter', () => { hoveredId = n.id; });
      g.addEventListener('pointerleave', () => { if (hoveredId === n.id) hoveredId = null; });
      g.addEventListener('pointerdown', ev => {
        ev.stopPropagation();
        dragNode = n; dragMoved = false;
        g.classList.add('dragging');
        svg.setPointerCapture(ev.pointerId);
      });
      gNodes.append(g);
    }
  }

  function rebuildGraph() {
    hidePopover(); hoveredId = null;
    if (!entries.length) {
      nodes = []; edges = []; guides = [];
      metaSpan.textContent = '暂无教学';
      renderHeader(); renderFilters(); buildSVG();
      return;
    }
    if (!entries.some(e => e.course.id === selectedCourseId)) {
      selectedCourseId = entries.find(e => e.route?.concepts?.length || e.draftRoute?.concepts?.length)?.course.id ?? entries[0].course.id;
    }
    if (mode === 'course') {
      const target = entries.find(e => e.course.id === selectedCourseId);
      const { route: activeRoute, previewLabel } = activeCourseRoute(target);
      const isPreview = Boolean(previewLabel);
      const data = target && activeRoute
        ? buildCourseGraphData(target.course, activeRoute, isPreview ? [] : target.knownSet, isPreview ? [] : target.reports)
        : { nodes: [], edges: [] };
      edges = data.edges;
      const laid = layoutUniversalDAG(data.nodes, edges);
      nodes = laid.nodes; guides = laid.guides; worldBounds = laid.bounds;
      metaSpan.textContent = isPreview ? `${laid.meta} · ${previewLabel}（尚未确认）` : laid.meta;
    } else {
      const data = buildProfileGraphData(entries.filter(e => e.route?.concepts?.length));
      edges = data.edges;
      const laid = layoutUniversalProfile(data.nodes, edges, data.courses);
      nodes = laid.nodes; guides = laid.guides; worldBounds = laid.bounds; metaSpan.textContent = laid.meta;
    }
    renderHeader(); renderFilters(); buildSVG();
    requestAnimationFrame(() => { if (!disposed) fitToView(); });
  }

  async function loadData() {
    const courseList = ctx.getCourses();
    const loaded = await Promise.all(courseList.map(async course => {
      const [r, rep, draftEd, propEd] = await Promise.allSettled([
        query({ type: 'route.get', courseId: course.id }),
        query({ type: 'report.list', courseId: course.id }),
        query({ type: 'editor.get', courseId: course.id, target: 'draft' }),
        query({ type: 'editor.get', courseId: course.id, target: 'proposal' }),
      ]);
      const pickEditing = res => {
        if (res.status !== 'fulfilled') return null;
        const ed = res.value;
        return ed?.status === 'editing' ? (ed.history?.[ed.cursor] ?? null) : null;
      };
      return {
        course,
        route: r.status === 'fulfilled' ? r.value?.route : null,
        draftRoute: pickEditing(draftEd),
        proposalRoute: pickEditing(propEd),
        knownSet: r.status === 'fulfilled' ? (r.value?.knownSet ?? []) : [],
        reports: rep.status === 'fulfilled' ? (rep.value?.reports ?? []) : [],
      };
    }));
    if (disposed) return;
    entries = loaded;
    rebuildGraph();
  }

  function tick() {
    if (disposed) return;
    if (nodes.length) {
      const byId = Object.fromEntries(nodes.map(n => [n.id, n]));
      const isDag = mode === 'course';

      for (const n of nodes) {
        if (n === dragNode) continue;
        n.vx += (n.tx - n.x) * 0.085;
        n.vy += (n.ty - n.y) * 0.085;
      }
      for (const e of edges) {
        const a = byId[e.from], b = byId[e.to];
        if (!a || !b) continue;
        const daX = a.x - a.tx, daY = a.y - a.ty;
        const dbX = b.x - b.tx, dbY = b.y - b.ty;
        const k = 0.032;
        if (a !== dragNode) { a.vx += (dbX - daX) * k; a.vy += (dbY - daY) * k; }
        if (b !== dragNode) { b.vx += (daX - dbX) * k; b.vy += (daY - dbY) * k; }
      }
      for (const n of nodes) {
        if (n === dragNode) continue;
        n.vx *= 0.80; n.vy *= 0.80;
        n.x += n.vx; n.y += n.vy;
      }

      const focusId = dragNode?.id || hoveredId || selectedId;
      const connected = new Set();
      if (focusId) {
        connected.add(focusId);
        for (const e of edges) {
          if (e.from === focusId) connected.add(e.to);
          if (e.to === focusId) connected.add(e.from);
        }
      }

      const baseOp = edges.length > 20 ? 0.16 : 0.28;
      const pathEls = gEdges.children;
      edges.forEach((e, idx) => {
        const a = byId[e.from], b = byId[e.to], path = pathEls[idx];
        if (!a || !b || !path) return;
        path.setAttribute('d', edgePath(a, b, isDag));
        const mf = filter === 'all' || a.status === filter || b.status === filter;
        const mc = !focusId || e.from === focusId || e.to === focusId;
        if (isDag) {
          const isLongSpan = Math.abs((b.col ?? 0) - (a.col ?? 0)) > 1;
          const restOp = isLongSpan ? (baseOp * 0.62).toFixed(2) : String(baseOp);
          path.setAttribute('opacity', mf && mc ? (focusId ? '0.78' : restOp) : '0.05');
        } else {
          const isQuietEdge = a.status === 'unseen' && b.status === 'unseen';
          const hi = Boolean(focusId && mf && mc);
          path.setAttribute('opacity', mf && mc ? (hi ? '0.82' : (isQuietEdge ? '0.09' : '0.22')) : '0.04');
          path.setAttribute('stroke-width', hi ? '1.55' : (isQuietEdge ? '0.85' : '1'));
          if (e.type === 'requires') {
            if (hi) path.setAttribute('marker-end', b.status === 'unseen' ? 'url(#ks-arrow-sm)' : 'url(#ks-arrow)');
            else path.removeAttribute('marker-end');
          }
        }
      });

      const nodeEls = gNodes.children;
      nodes.forEach((n, idx) => {
        const g = nodeEls[idx];
        if (!g) return;
        g.setAttribute('transform', `translate(${n.x.toFixed(1)}, ${n.y.toFixed(1)})`);
        const mf = filter === 'all' || n.status === filter;
        const mc = !focusId || connected.has(n.id);
        g.setAttribute('opacity', mf && mc ? '1' : '0.16');
        const active = n.id === dragNode?.id || n.id === selectedId || n.id === hoveredId;
        g.classList.toggle('focused', active);
        g.classList.toggle('neighbor-hi', Boolean(focusId && connected.has(n.id)));
      });
    }
    animId = requestAnimationFrame(tick);
  }

  svg.addEventListener('pointerdown', ev => {
    if (dragNode || ev.button !== 0) return;
    panning = true;
    panStart = { x: ev.clientX, y: ev.clientY, vx: view.x, vy: view.y };
    svg.setPointerCapture(ev.pointerId);
  });
  svg.addEventListener('pointermove', ev => {
    if (dragNode) {
      const p = clientToWorld(ev);
      if (Math.hypot(p.x - dragNode.x, p.y - dragNode.y) > 3) dragMoved = true;
      dragNode.x = p.x; dragNode.y = p.y; dragNode.vx = 0; dragNode.vy = 0;
      return;
    }
    if (panning) {
      view.x = panStart.vx + (ev.clientX - panStart.x);
      view.y = panStart.vy + (ev.clientY - panStart.y);
      applyTransform();
    }
  });
  svg.addEventListener('pointerup', ev => {
    if (dragNode) {
      const clicked = !dragMoved ? dragNode : null;
      const g = gNodes.querySelector(`[data-id="${CSS.escape(dragNode.id)}"]`);
      g?.classList.remove('dragging');
      dragNode = null;
      if (clicked) { selectedId = clicked.id; showPopover(clicked); }
      return;
    }
    if (panning) {
      const moved = Math.hypot(ev.clientX - panStart.x, ev.clientY - panStart.y) > 4;
      panning = false;
      if (!moved) hidePopover();
    }
  });
  svg.addEventListener('wheel', ev => {
    ev.preventDefault();
    const r = svg.getBoundingClientRect();
    zoomBy(ev.deltaY > 0 ? 0.9 : 1.1, ev.clientX - r.left, ev.clientY - r.top);
  }, { passive: false });

  void loadData();
  animId = requestAnimationFrame(tick);

  return () => {
    disposed = true;
    headerFold.dispose();
    if (animId) cancelAnimationFrame(animId);
    window.removeEventListener('pointermove', onTrackMove);
    window.removeEventListener('pointerup', onTrackUp);
    trackResizeObs?.disconnect();
  };
}
