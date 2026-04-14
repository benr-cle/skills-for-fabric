/* ═══════════════════════════════════════════════════════════════════════════
   Fabric Schema Visualizer – Frontend
   Renders workspace items and data-flow edges using vis-network.
   ═══════════════════════════════════════════════════════════════════════════ */

'use strict';

// ─── State ───────────────────────────────────────────────────────────────────

const state = {
  network: null,
  allNodes: null,     // vis DataSet
  allEdges: null,     // vis DataSet
  graphData: null,    // raw API response
  workspace: 'Operations_Prod',
  activeFilters: new Set(),   // item types currently shown
  searchQuery: '',
  currentLayout: 'physics',
};

// ─── DOM refs ─────────────────────────────────────────────────────────────────

const $ = id => document.getElementById(id);

const els = {
  wsInput:          $('ws-input'),
  loadBtn:          $('load-btn'),
  wsListContainer:  $('ws-list-container'),
  wsList:           $('ws-list'),
  graph:            $('graph'),
  loading:          $('loading'),
  loadingText:      $('loading-text'),
  loadingSub:       $('loading-sub'),
  errorPanel:       $('error-panel'),
  errorBody:        $('error-body'),
  errorHint:        $('error-hint'),
  errorRetry:       $('error-retry'),
  emptyState:       $('empty-state'),
  summarySection:   $('summary-section'),
  summaryStats:     $('summary-stats'),
  filterSection:    $('filter-section'),
  typeFilters:      $('type-filters'),
  filterAll:        $('filter-all'),
  filterNone:       $('filter-none'),
  layoutSection:    $('layout-section'),
  legendSection:    $('legend-section'),
  legend:           $('legend'),
  wsNameDisplay:    $('ws-name-display'),
  wsBadge:          $('ws-badge'),
  searchInput:      $('search-input'),
  searchClear:      $('search-clear'),
  refreshBtn:       $('refresh-btn'),
  fitBtn:           $('fit-btn'),
  resetBtn:         $('reset-btn'),
  statusText:       $('status-text'),
  statusCache:      $('status-cache'),
  detailPanel:      $('detail-panel'),
  detailClose:      $('detail-close'),
  detailIcon:       $('detail-icon'),
  detailName:       $('detail-name'),
  detailTypeBadge:  $('detail-type-badge'),
  detailProps:      $('detail-props'),
  detailPropsSection: $('detail-props-section'),
  detailTables:     $('detail-tables'),
  detailTablesSection: $('detail-tables-section'),
  detailTableCount: $('detail-table-count'),
  detailActivities: $('detail-activities'),
  detailActivitiesSection: $('detail-activities-section'),
  detailActivityCount: $('detail-activity-count'),
  detailConnections: $('detail-connections'),
  detailConnectionsSection: $('detail-connections-section'),
  detailFabricLink: $('detail-fabric-link'),
};

// ─── vis.js network options ───────────────────────────────────────────────────

function physicsOptions() {
  return {
    physics: {
      enabled: true,
      barnesHut: {
        gravitationalConstant: -12000,
        centralGravity: 0.25,
        springLength: 200,
        springConstant: 0.04,
        damping: 0.14,
        avoidOverlap: 0.5,
      },
      stabilization: { iterations: 300, updateInterval: 25 },
    },
    layout: { hierarchical: false },
  };
}

function hierarchicalOptions() {
  return {
    physics: { enabled: false },
    layout: {
      hierarchical: {
        enabled: true,
        direction: 'LR',        // Left → Right (data flow direction)
        sortMethod: 'directed',
        levelSeparation: 260,
        nodeSpacing: 140,
        treeSpacing: 200,
      },
    },
  };
}

const BASE_NETWORK_OPTIONS = {
  interaction: {
    hover: true,
    tooltipDelay: 200,
    navigationButtons: false,
    keyboard: { enabled: true, bindToWindow: false },
    zoomView: true,
    dragView: true,
  },
  edges: {
    smooth: { type: 'dynamic' },
    font: { align: 'middle', size: 10 },
    selectionWidth: 3,
    hoverWidth: 2,
  },
  nodes: {
    borderWidth: 2,
    shadow: true,
    font: { size: 13, face: 'Segoe UI, sans-serif', color: '#FFFFFF', strokeWidth: 2, strokeColor: '#000' },
  },
  groups: {
    storage:       { shape: 'database' },
    analytics:     { shape: 'diamond' },
    orchestration: { shape: 'triangle' },
    development:   { shape: 'ellipse' },
    realtime:      { shape: 'hexagon' },
    datascience:   { shape: 'ellipse' },
    other:         { shape: 'ellipse' },
  },
};

// ─── API helpers ───────────────────────────────────────────────────────────────

async function apiFetch(path) {
  const resp = await fetch(path);
  if (!resp.ok) {
    let msg = `HTTP ${resp.status}`;
    try { const j = await resp.json(); msg = j.detail || JSON.stringify(j); } catch {}
    throw new Error(msg);
  }
  return resp.json();
}

// ─── Main load flow ───────────────────────────────────────────────────────────

async function loadWorkspace(forceRefresh = false) {
  const wsName = els.wsInput.value.trim();
  if (!wsName) return;

  state.workspace = wsName;
  els.wsNameDisplay.textContent = wsName;

  showLoading('Connecting to Fabric…', 'Authenticating with Azure AD');
  hideError();
  hideEmpty();
  closeDetailPanel();

  try {
    // Auth check first (fast)
    setLoadingText('Checking authentication…', 'Verifying Azure AD token');
    await apiFetch('/api/status');

    // Fetch graph
    setLoadingText(`Loading "${wsName}"…`, 'Discovering items and schemas (may take ~30 s)');
    const qs = forceRefresh ? '?refresh=true' : '';
    const data = await apiFetch(`/api/graph/${encodeURIComponent(wsName)}${qs}`);

    state.graphData = data;

    hideLoading();

    if (!data.nodes || data.nodes.length === 0) {
      showEmpty();
      return;
    }

    renderGraph(data);
    renderSidebar(data);
    updateStatus(data);

  } catch (err) {
    hideLoading();
    showError(err.message);
  }
}

// ─── Graph rendering ──────────────────────────────────────────────────────────

function renderGraph(data) {
  // Build DataSets
  state.allNodes = new vis.DataSet(data.nodes.map(n => ({
    ...n,
    // vis requires numeric or string IDs – already strings (UUIDs)
  })));
  state.allEdges = new vis.DataSet(data.edges);

  const container = els.graph;
  const options = {
    ...BASE_NETWORK_OPTIONS,
    ...physicsOptions(),
  };

  if (state.network) {
    state.network.destroy();
  }

  state.network = new vis.Network(
    container,
    { nodes: state.allNodes, edges: state.allEdges },
    options,
  );

  // Events
  state.network.on('click', params => {
    if (params.nodes.length === 1) {
      const nodeId = params.nodes[0];
      const node = state.allNodes.get(nodeId);
      if (node) openDetailPanel(node);
    } else {
      closeDetailPanel();
    }
  });

  state.network.on('doubleClick', params => {
    if (params.nodes.length === 1) {
      state.network.focus(params.nodes[0], { scale: 1.4, animation: true });
    }
  });

  state.network.on('stabilized', () => {
    setStatus(`${data.nodes.length} items · ${data.edges.length} connections`);
  });

  // Initialise active filters (all types shown)
  state.activeFilters = new Set(data.nodes.map(n => n.type));
}

// ─── Sidebar ──────────────────────────────────────────────────────────────────

function renderSidebar(data) {
  const { summary, legend } = data;

  // Summary stats
  els.summaryStats.innerHTML = `
    <div class="stat-card">
      <div class="stat-value">${summary.total_items}</div>
      <div class="stat-label">Items</div>
    </div>
    <div class="stat-card">
      <div class="stat-value">${summary.total_tables}</div>
      <div class="stat-label">Tables</div>
    </div>
    ${Object.entries(summary.by_type).sort((a, b) => b[1] - a[1]).map(([type, count]) => {
      const style = legend.find(l => l.type === type);
      const color = style ? style.color : '#424242';
      return `
        <div class="type-row" style="grid-column:1/-1">
          <span><span class="type-dot" style="background:${color}"></span>${type}</span>
          <span class="type-count">${count}</span>
        </div>`;
    }).join('')}
  `;
  show(els.summarySection);

  // Type filters
  const types = [...new Set(data.nodes.map(n => n.type))].sort();
  els.typeFilters.innerHTML = types.map(type => {
    const style = legend.find(l => l.type === type) || {};
    const color = style.color || '#424242';
    return `
      <div class="filter-row">
        <input type="checkbox" id="f-${type}" data-type="${type}" checked />
        <label for="f-${type}">
          <span class="filter-dot" style="background:${color}"></span>
          ${type}
        </label>
      </div>`;
  }).join('');

  els.typeFilters.querySelectorAll('input[type=checkbox]').forEach(cb => {
    cb.addEventListener('change', () => applyFilters());
  });
  show(els.filterSection);
  show(els.layoutSection);

  // Legend
  els.legend.innerHTML = legend.map(l => `
    <div class="legend-item">
      <span class="legend-swatch" style="background:${l.color}"></span>
      <span>${l.icon} ${l.type}</span>
    </div>`).join('');
  show(els.legendSection);
}

// ─── Filtering & search ───────────────────────────────────────────────────────

function applyFilters() {
  if (!state.allNodes || !state.graphData) return;

  // Collect checked types
  const checked = new Set(
    [...els.typeFilters.querySelectorAll('input:checked')].map(cb => cb.dataset.type)
  );
  state.activeFilters = checked;

  const query = state.searchQuery.toLowerCase();

  const visibleNodeIds = new Set();
  const updatedNodes = state.graphData.nodes.map(n => {
    const typeVisible = checked.has(n.type);
    const searchMatch = !query
      || n.displayName.toLowerCase().includes(query)
      || n.type.toLowerCase().includes(query)
      || (n.tables || []).some(t => t.toLowerCase().includes(query));
    const hidden = !typeVisible || !searchMatch;
    if (!hidden) visibleNodeIds.add(n.id);
    return { ...n, hidden };
  });

  state.allNodes.update(updatedNodes);

  // Hide edges where either endpoint is hidden
  const updatedEdges = state.graphData.edges.map(e => ({
    ...e,
    hidden: !visibleNodeIds.has(e.from) || !visibleNodeIds.has(e.to),
  }));
  state.allEdges.update(updatedEdges);

  const visCount = updatedNodes.filter(n => !n.hidden).length;
  setStatus(`Showing ${visCount} of ${state.graphData.nodes.length} items`);
}

function applySearch(query) {
  state.searchQuery = query;
  els.searchClear.style.display = query ? 'block' : 'none';
  applyFilters();
}

// ─── Layout switching ─────────────────────────────────────────────────────────

function setLayout(layout) {
  if (!state.network) return;
  state.currentLayout = layout;

  document.querySelectorAll('.layout-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.layout === layout);
  });

  const opts = layout === 'hierarchical' ? hierarchicalOptions() : physicsOptions();
  state.network.setOptions(opts);

  if (layout === 'hierarchical') {
    // After hierarchical layout, fit view
    setTimeout(() => state.network?.fit({ animation: true }), 800);
  }
}

// ─── Detail panel ─────────────────────────────────────────────────────────────

function openDetailPanel(node) {
  const schema = node.schema || {};
  const props  = node.properties || {};
  const tables = schema.tables || [];
  const activities = schema.activities || [];
  const connections = schema.connections || [];

  // Header
  const legendItem = (state.graphData?.legend || []).find(l => l.type === node.type) || {};
  els.detailIcon.textContent = legendItem.icon || '📦';
  els.detailName.textContent = node.displayName;
  els.detailTypeBadge.textContent = node.type;

  // Properties
  const propRows = [];
  if (props.connection_string)     propRows.push(['SQL Endpoint', props.connection_string]);
  if (props.sql_connection_string) propRows.push(['SQL Endpoint', props.sql_connection_string]);
  if (props.query_service_uri)     propRows.push(['KQL URI', props.query_service_uri]);
  if (props.ingestion_service_uri) propRows.push(['Ingestion URI', props.ingestion_service_uri]);
  if (props.onelake_path)          propRows.push(['OneLake Path', props.onelake_path]);
  if (props.database_type)         propRows.push(['DB Type', props.database_type]);
  propRows.push(['Item ID', node.id]);

  if (propRows.length) {
    els.detailProps.innerHTML = propRows.map(([k, v]) =>
      `<div class="prop-row"><span class="prop-key">${k}</span><span class="prop-val">${escHtml(v)}</span></div>`
    ).join('');
    show(els.detailPropsSection);
  } else {
    hide(els.detailPropsSection);
  }

  // Tables
  if (tables.length) {
    els.detailTableCount.textContent = tables.length;
    els.detailTables.innerHTML = tables.map(t => {
      const cols = t.columns || [];
      const measures = t.measures || [];
      const meta = [t.format, t.type].filter(Boolean).join(' · ');
      return `
        <div class="table-item">
          <div class="table-header" onclick="toggleTableCols(this)">
            <span class="table-name">${escHtml(t.name)}</span>
            <span class="table-meta">${meta ? escHtml(meta) + ' · ' : ''}${cols.length || measures.length ? (cols.length + measures.length) + ' fields' : 'no columns fetched'}</span>
            <span class="table-expand">▾</span>
          </div>
          <div class="table-columns">
            ${cols.map(c => `
              <div class="col-row">
                <span class="col-name">${escHtml(c.name)}</span>
                <span class="col-type">${escHtml(c.dataType || '')}</span>
              </div>`).join('')}
            ${measures.map(m => `
              <div class="col-row">
                <span class="col-name" style="color:#CE93D8">[${escHtml(m.name)}]</span>
                <span class="col-type">measure</span>
              </div>`).join('')}
            ${!cols.length && !measures.length ? '<div style="font-size:11px;color:var(--text-dim);padding:4px 0">Column details require a direct SQL/KQL connection</div>' : ''}
          </div>
        </div>`;
    }).join('');
    show(els.detailTablesSection);
  } else {
    hide(els.detailTablesSection);
  }

  // Activities (pipelines)
  if (activities.length) {
    els.detailActivityCount.textContent = activities.length;
    els.detailActivities.innerHTML = activities.map(a => `
      <div class="activity-item">
        <div class="activity-name">${escHtml(a.name || '(unnamed)')}</div>
        <div class="activity-type">${escHtml(a.type || '')}${a.parent ? ` · in ${escHtml(a.parent)}` : ''}</div>
      </div>`).join('');
    show(els.detailActivitiesSection);
  } else {
    hide(els.detailActivitiesSection);
  }

  // Connections
  if (connections.length) {
    els.detailConnections.innerHTML = connections.map(c => `
      <div class="conn-item">
        <span class="conn-dir ${c.direction || 'in'}">${c.direction === 'out' ? '→ out' : '← in'}</span>
        <span class="conn-name">${escHtml(c.name || '')}</span>
        <span class="conn-type-tag">${escHtml(c.connection_type || '')}</span>
      </div>`).join('');
    show(els.detailConnectionsSection);
  } else {
    hide(els.detailConnectionsSection);
  }

  // Fabric portal link
  const wsId = state.graphData?.workspace?.id;
  if (wsId) {
    const url = `https://app.fabric.microsoft.com/groups/${wsId}/items/${node.id}`;
    els.detailFabricLink.href = url;
    show(els.detailFabricLink);
  } else {
    hide(els.detailFabricLink);
  }

  els.detailPanel.classList.remove('hidden');
}

function closeDetailPanel() {
  els.detailPanel.classList.add('hidden');
  if (state.network) state.network.unselectAll();
}

// Exposed globally for inline onclick
window.toggleTableCols = function(header) {
  const cols = header.nextElementSibling;
  cols.classList.toggle('open');
  header.querySelector('.table-expand').textContent = cols.classList.contains('open') ? '▴' : '▾';
};

// ─── Workspace list ───────────────────────────────────────────────────────────

async function loadWorkspaceList() {
  try {
    const data = await apiFetch('/api/workspaces');
    if (!data.workspaces.length) return;

    els.wsList.innerHTML = data.workspaces
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(ws => `<div class="ws-item" data-name="${escHtml(ws.name)}">${escHtml(ws.name)}</div>`)
      .join('');

    els.wsList.querySelectorAll('.ws-item').forEach(item => {
      item.addEventListener('click', () => {
        els.wsInput.value = item.dataset.name;
        els.wsListContainer.style.display = 'none';
        loadWorkspace(false);
      });
    });

    els.wsListContainer.style.display = 'block';
  } catch {
    // Silently fail – workspace list is optional
  }
}

// ─── UI helpers ───────────────────────────────────────────────────────────────

function showLoading(text, sub) {
  els.loadingText.textContent = text || 'Loading…';
  els.loadingSub.textContent = sub || '';
  els.loading.classList.remove('hidden');
}
function setLoadingText(text, sub) {
  els.loadingText.textContent = text;
  if (sub) els.loadingSub.textContent = sub;
}
function hideLoading() { els.loading.classList.add('hidden'); }

function showError(msg) {
  const isAuth = msg.toLowerCase().includes('auth') || msg.toLowerCase().includes('401') || msg.toLowerCase().includes('login');
  els.errorBody.textContent = msg;
  els.errorHint.textContent = isAuth
    ? 'Run: az login\nThen: az account get-access-token --resource https://api.fabric.microsoft.com'
    : 'Check the workspace name and your Azure AD permissions.';
  els.errorPanel.classList.remove('hidden');
}
function hideError() { els.errorPanel.classList.add('hidden'); }

function showEmpty() { els.emptyState.classList.remove('hidden'); }
function hideEmpty() { els.emptyState.classList.add('hidden'); }

function show(el) { if (el) el.classList.remove('hidden'); el && (el.style.display = ''); }
function hide(el) { if (el) el.style.display = 'none'; }

function setStatus(text) { els.statusText.textContent = text; }

function updateStatus(data) {
  const cacheMsg = data.cached
    ? ` · cached ${data.cache_age_s}s ago`
    : ' · live';
  els.statusCache.textContent = cacheMsg;
  setStatus(`${data.summary.total_items} items · ${data.edges?.length || 0} connections${cacheMsg}`);
}

function escHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ─── Event wiring ─────────────────────────────────────────────────────────────

els.loadBtn.addEventListener('click', () => {
  els.wsListContainer.style.display = 'none';
  loadWorkspace(false);
});

els.wsInput.addEventListener('keydown', e => {
  if (e.key === 'Enter') {
    els.wsListContainer.style.display = 'none';
    loadWorkspace(false);
  }
  if (e.key === 'Escape') els.wsListContainer.style.display = 'none';
});

// Show workspace dropdown on focus
els.wsInput.addEventListener('focus', () => {
  if (els.wsList.children.length) els.wsListContainer.style.display = 'block';
  else loadWorkspaceList();
});
document.addEventListener('click', e => {
  if (!e.target.closest('#ws-row') && !e.target.closest('#ws-list-container')) {
    els.wsListContainer.style.display = 'none';
  }
});

els.refreshBtn.addEventListener('click', () => loadWorkspace(true));
els.errorRetry.addEventListener('click', () => { hideError(); loadWorkspace(false); });

els.searchInput.addEventListener('input', e => applySearch(e.target.value));
els.searchClear.addEventListener('click', () => {
  els.searchInput.value = '';
  applySearch('');
});

els.filterAll.addEventListener('click', () => {
  els.typeFilters.querySelectorAll('input[type=checkbox]').forEach(cb => cb.checked = true);
  applyFilters();
});
els.filterNone.addEventListener('click', () => {
  els.typeFilters.querySelectorAll('input[type=checkbox]').forEach(cb => cb.checked = false);
  applyFilters();
});

document.querySelectorAll('.layout-btn').forEach(btn => {
  btn.addEventListener('click', () => setLayout(btn.dataset.layout));
});

els.fitBtn.addEventListener('click', () => state.network?.fit({ animation: true }));
els.resetBtn.addEventListener('click', () => state.network?.moveTo({ scale: 1, animation: true }));

els.detailClose.addEventListener('click', closeDetailPanel);

// Keyboard shortcuts
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') closeDetailPanel();
  if ((e.ctrlKey || e.metaKey) && e.key === 'f') {
    e.preventDefault();
    els.searchInput.focus();
  }
});

// ─── Boot ─────────────────────────────────────────────────────────────────────

(function init() {
  setStatus('Ready — enter a workspace name and click load');
  // Auto-load the default workspace
  loadWorkspace(false);
})();
