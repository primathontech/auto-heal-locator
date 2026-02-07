/**
 * dashboardServer.ts
 *
 * Self-hosted HTTP server for the healing dashboard.
 * No external dependencies — uses Node's built-in http module.
 *
 * Supports multi-project mode:
 *   - When projects[] is provided, the dashboard shows a project switcher
 *   - All /api/* routes accept ?project=<id> to filter by project
 *   - GET /api/projects returns the list of registered projects
 *
 * Routes:
 *   GET  /                         → Dashboard SPA
 *   GET  /health                   → Health check endpoint (for Docker)
 *   GET  /api/projects             → List of registered projects
 *   GET  /api/stats                → Aggregate healing stats
 *   GET  /api/history              → Full healing history
 *   GET  /api/reports              → List of reports
 *   GET  /api/reports/:id          → Specific report data
 *   GET  /api/ml/status            → ML model status
 *   GET  /api/ml/features          → Feature importance
 *   GET  /api/timeline             → Healing events over time
 *   GET  /api/ws/status            → WebSocket connection status
 *   POST /api/healing/feedback     → User feedback on healing
 *   POST /api/events               → Receive healing events from remote machines
 *
 * WebSocket:
 *   WS /ws?project=<id>            → Real-time healing event stream
 */

import * as http from 'http';
import * as fs from 'fs';
import * as path from 'path';
import { HistoryStore } from '../../history/historyStore';
import { HealingMLModel } from '../../ml/mlModel';
import { RegisteredProject } from '../../registry/projectRegistry';
import { createWebSocketServer, HealingEvent } from './wsServer';

export interface DashboardConfig {
  port: number;
  historyPath: string;
  modelPath: string;
  reportDir: string;
  /** Multi-project support */
  projects?: RegisteredProject[];
  /** Default project to select on load */
  defaultProject?: string;
}

const DEFAULT_DASHBOARD_CONFIG: DashboardConfig = {
  port: 4040,
  historyPath: '.auto-heal/history.json',
  modelPath: '.auto-heal/model.json',
  reportDir: '.auto-heal/reports',
};

/**
 * Per-project runtime state (lazily initialized).
 */
interface ProjectState {
  project: RegisteredProject;
  store: HistoryStore;
  model: HealingMLModel;
}

/** Server start time for uptime tracking */
const SERVER_START_TIME = Date.now();

/**
 * Start the dashboard server.
 */
export function startDashboard(config?: Partial<DashboardConfig>): void {
  const cfg = { ...DEFAULT_DASHBOARD_CONFIG, ...config };

  // Single-project fallback store/model
  const defaultStore = new HistoryStore(cfg.historyPath);
  const defaultModel = new HealingMLModel(cfg.modelPath);
  const defaultReportDir = cfg.reportDir;

  // Multi-project state cache
  const projectStates = new Map<string, ProjectState>();

  // WebSocket server for real-time updates
  const wsServer = createWebSocketServer();

  function getProjectState(projectId: string): ProjectState | null {
    if (projectStates.has(projectId)) return projectStates.get(projectId)!;

    const proj = cfg.projects?.find((p) => p.id === projectId);
    if (!proj) return null;

    const state: ProjectState = {
      project: proj,
      store: new HistoryStore(proj.historyFile),
      model: new HealingMLModel(proj.modelFile),
    };
    projectStates.set(projectId, state);
    return state;
  }

  function resolveForRequest(url: string): { store: HistoryStore; model: HealingMLModel; reportDir: string } {
    const urlObj = new URL(url, 'http://localhost');
    const projectId = urlObj.searchParams.get('project');

    if (projectId && cfg.projects) {
      const state = getProjectState(projectId);
      if (state) {
        return {
          store: state.store,
          model: state.model,
          reportDir: state.project.reportDir,
        };
      }
    }

    return { store: defaultStore, model: defaultModel, reportDir: defaultReportDir };
  }

  const server = http.createServer((req: http.IncomingMessage, res: http.ServerResponse) => {
    const url = req.url || '/';
    const method = req.method || 'GET';
    const pathname = url.split('?')[0];

    // CORS headers for all responses
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    // Handle CORS preflight
    if (method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    try {
      // Health check endpoint (for Docker)
      if (pathname === '/health') {
        handleHealth(res, wsServer.getClientCount());
      }
      // WebSocket status
      else if (pathname === '/api/ws/status') {
        handleWsStatus(res, wsServer);
      }
      // Events ingestion from remote machines
      else if (pathname === '/api/events' && method === 'POST') {
        handleEvents(req, res, defaultStore, wsServer, resolveForRequest, url);
      }
      else if (pathname === '/api/projects') {
        handleProjects(cfg, res);
      } else if (pathname === '/api/stats') {
        const { store, model } = resolveForRequest(url);
        handleStats(store, model, res);
      } else if (pathname === '/api/history') {
        const { store } = resolveForRequest(url);
        handleHistory(store, res);
      } else if (pathname === '/api/reports') {
        const { reportDir } = resolveForRequest(url);
        handleReportsList(reportDir, res);
      } else if (pathname.startsWith('/api/reports/')) {
        const { reportDir } = resolveForRequest(url);
        const id = pathname.replace('/api/reports/', '');
        handleReportDetail(reportDir, id, res);
      } else if (pathname === '/api/ml/status') {
        const { model } = resolveForRequest(url);
        handleMlStatus(model, res);
      } else if (pathname === '/api/ml/features') {
        const { model } = resolveForRequest(url);
        handleMlFeatures(model, res);
      } else if (pathname === '/api/timeline') {
        const { store } = resolveForRequest(url);
        handleTimeline(store, res);
      } else if (pathname === '/api/healing/feedback' && method === 'POST') {
        const { store } = resolveForRequest(url);
        handleFeedback(req, store, res, wsServer, url);
      } else {
        // Serve the dashboard SPA
        serveDashboardHtml(cfg, res);
      }
    } catch (err) {
      sendJson(res, 500, { error: 'Internal server error' });
    }
  });

  // Attach WebSocket upgrade handler
  server.on('upgrade', (req, socket, head) => {
    const pathname = (req.url || '').split('?')[0];
    if (pathname === '/ws') {
      wsServer.handleUpgrade(req, socket, head);
    } else {
      socket.destroy();
    }
  });

  // Start heartbeat for WebSocket clients
  wsServer.startHeartbeat();

  server.listen(cfg.port, '0.0.0.0', () => {
    console.log(`[auto-heal] Dashboard running at http://localhost:${cfg.port}`);
    console.log(`[auto-heal] WebSocket endpoint: ws://localhost:${cfg.port}/ws`);
    console.log(`[auto-heal] Health check: http://localhost:${cfg.port}/health`);
    console.log(`[auto-heal] Event ingestion: POST http://localhost:${cfg.port}/api/events`);
    if (cfg.projects && cfg.projects.length > 0) {
      console.log(`[auto-heal] Projects available:`);
      for (const p of cfg.projects) {
        console.log(`  - ${p.name} (${p.id})`);
      }
    }
  });
}

// ─── Route Handlers ─────────────────────────────────────────────────

/**
 * Health check endpoint — returns server status for Docker healthcheck.
 */
function handleHealth(res: http.ServerResponse, wsClients: number): void {
  const uptimeMs = Date.now() - SERVER_START_TIME;
  sendJson(res, 200, {
    status: 'ok',
    version: '0.2.0',
    uptime: Math.floor(uptimeMs / 1000),
    uptimeHuman: formatUptime(uptimeMs),
    wsClients,
    timestamp: new Date().toISOString(),
  });
}

function formatUptime(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;

  const parts: string[] = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0) parts.push(`${hours}h`);
  if (minutes > 0) parts.push(`${minutes}m`);
  parts.push(`${secs}s`);
  return parts.join(' ');
}

/**
 * WebSocket status endpoint — shows connected client info.
 */
function handleWsStatus(res: http.ServerResponse, wsServer: ReturnType<typeof createWebSocketServer>): void {
  sendJson(res, 200, {
    connectedClients: wsServer.getClientCount(),
    clients: wsServer.getClients(),
  });
}

/**
 * Event ingestion endpoint — receives healing events from remote machines.
 * After storing the event, broadcasts it to all connected WebSocket clients.
 *
 * Expected body:
 *   {
 *     "type": "healing_attempt",
 *     "original": "#old-selector",
 *     "healed": ".new-selector",
 *     "strategy": "id",
 *     "success": true,
 *     "action": "click",
 *     "testFile": "tests/login.spec.ts",
 *     "projectId": "optional-project-id"
 *   }
 */
function handleEvents(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  defaultStore: HistoryStore,
  wsServer: ReturnType<typeof createWebSocketServer>,
  resolveForRequest: (url: string) => { store: HistoryStore; model: HealingMLModel; reportDir: string },
  url: string
): void {
  let body = '';
  req.on('data', (chunk: any) => { body += chunk; });
  req.on('end', () => {
    try {
      const event = JSON.parse(body) as HealingEvent;

      // Validate required fields
      if (!event.type) {
        sendJson(res, 400, { error: 'Missing "type" field' });
        return;
      }

      // Add timestamp if not present
      if (!event.timestamp) {
        event.timestamp = new Date().toISOString();
      }

      // Store in history if this is a healing attempt
      if (event.original && event.healed) {
        const { store } = event.projectId
          ? resolveForRequest(`/api/events?project=${event.projectId}`)
          : { store: defaultStore };

        if (event.success) {
          store.recordSuccess(
            event.original,
            event.healed,
            event.strategy || 'unknown',
            event.strategy
          );
        } else {
          store.recordFailure(
            event.original,
            event.healed,
            event.strategy || 'unknown'
          );
        }
      }

      // Broadcast to WebSocket clients
      if (event.projectId) {
        wsServer.broadcast(event.projectId, event);
      } else {
        wsServer.broadcastAll(event);
      }

      sendJson(res, 200, {
        ok: true,
        received: event.type,
        wsClientsNotified: wsServer.getClientCount(),
      });
    } catch {
      sendJson(res, 400, { error: 'Invalid JSON' });
    }
  });
}

function handleProjects(cfg: DashboardConfig, res: http.ServerResponse): void {
  const projects = (cfg.projects || []).map((p) => {
    let entryCount = 0;
    try {
      if (fs.existsSync(p.historyFile)) {
        const data = JSON.parse(fs.readFileSync(p.historyFile, 'utf-8'));
        entryCount = data.entries?.length || 0;
      }
    } catch {}

    return {
      id: p.id,
      name: p.name,
      rootPath: p.rootPath,
      entryCount,
      lastActivity: p.lastActivity,
      registeredAt: p.registeredAt,
    };
  });

  sendJson(res, 200, {
    projects,
    defaultProject: cfg.defaultProject || (projects.length > 0 ? projects[0].id : null),
  });
}

function handleStats(store: HistoryStore, model: HealingMLModel, res: http.ServerResponse): void {
  const entries = store.getAllEntries();
  const totalHealed = entries.filter((e) => e.successCount > 0).length;
  const totalFailed = entries.filter((e) => e.successCount === 0 && e.failureCount > 0).length;
  const totalAttempts = entries.reduce((s, e) => s + e.successCount + e.failureCount, 0);
  const successRate = totalAttempts > 0 ? totalHealed / (totalHealed + totalFailed) : 0;

  // Strategy breakdown
  const strategyMap: Record<string, { success: number; failure: number }> = {};
  for (const e of entries) {
    const strat = e.strategy || 'unknown';
    if (!strategyMap[strat]) strategyMap[strat] = { success: 0, failure: 0 };
    strategyMap[strat].success += e.successCount;
    strategyMap[strat].failure += e.failureCount;
  }

  // Top healed locators
  const topHealed = entries
    .filter((e) => e.successCount > 0)
    .sort((a, b) => b.successCount - a.successCount)
    .slice(0, 10)
    .map((e) => ({
      original: e.originalLocator,
      healed: e.healedLocator,
      successCount: e.successCount,
      strategy: e.strategy,
    }));

  sendJson(res, 200, {
    totalEntries: entries.length,
    totalHealed,
    totalFailed,
    totalAttempts,
    successRate: Math.round(successRate * 100),
    strategyBreakdown: strategyMap,
    topHealed,
    mlReady: model.isReady,
  });
}

function handleHistory(store: HistoryStore, res: http.ServerResponse): void {
  sendJson(res, 200, { entries: store.getAllEntries() });
}

function handleReportsList(reportDir: string, res: http.ServerResponse): void {
  try {
    if (!fs.existsSync(reportDir)) {
      sendJson(res, 200, { reports: [] });
      return;
    }

    const files = fs.readdirSync(reportDir)
      .filter((f: string) => f.endsWith('.json'))
      .sort()
      .reverse()
      .map((f: string) => ({
        id: f.replace('.json', ''),
        filename: f,
        path: path.join(reportDir, f),
      }));

    sendJson(res, 200, { reports: files });
  } catch {
    sendJson(res, 200, { reports: [] });
  }
}

function handleReportDetail(reportDir: string, id: string, res: http.ServerResponse): void {
  const filePath = path.join(reportDir, `${id}.json`);
  try {
    if (fs.existsSync(filePath)) {
      const data = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
      sendJson(res, 200, data);
    } else {
      sendJson(res, 404, { error: 'Report not found' });
    }
  } catch {
    sendJson(res, 500, { error: 'Failed to read report' });
  }
}

function handleMlStatus(model: HealingMLModel, res: http.ServerResponse): void {
  sendJson(res, 200, model.getStats());
}

function handleMlFeatures(model: HealingMLModel, res: http.ServerResponse): void {
  sendJson(res, 200, { features: model.getFeatureImportance() });
}

function handleTimeline(store: HistoryStore, res: http.ServerResponse): void {
  const entries = store.getAllEntries();

  // Group by date
  const dateMap: Record<string, { healed: number; failed: number }> = {};
  for (const e of entries) {
    const date = e.lastUsed.substring(0, 10); // YYYY-MM-DD
    if (!dateMap[date]) dateMap[date] = { healed: 0, failed: 0 };
    dateMap[date].healed += e.successCount;
    dateMap[date].failed += e.failureCount;
  }

  const timeline = Object.entries(dateMap)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, counts]) => ({ date, ...counts }));

  sendJson(res, 200, { timeline });
}

function handleFeedback(
  req: http.IncomingMessage,
  store: HistoryStore,
  res: http.ServerResponse,
  wsServer: ReturnType<typeof createWebSocketServer>,
  url: string
): void {
  let body = '';
  req.on('data', (chunk: any) => { body += chunk; });
  req.on('end', () => {
    try {
      const { originalLocator, healedLocator, success } = JSON.parse(body);
      if (success) {
        store.recordSuccess(originalLocator, healedLocator, 'feedback');
      } else {
        store.recordFailure(originalLocator, healedLocator, 'feedback');
      }
      sendJson(res, 200, { ok: true });

      // Broadcast feedback event via WebSocket
      const urlObj = new URL(url, 'http://localhost');
      const projectId = urlObj.searchParams.get('project');
      const event: HealingEvent = {
        type: 'history_update',
        timestamp: new Date().toISOString(),
        original: originalLocator,
        healed: healedLocator,
        success,
        projectId: projectId || undefined,
      };
      if (projectId) {
        wsServer.broadcast(projectId, event);
      } else {
        wsServer.broadcastAll(event);
      }
    } catch {
      sendJson(res, 400, { error: 'Invalid JSON' });
    }
  });
}

// ─── Helpers ─────────────────────────────────────────────────────────

function sendJson(res: http.ServerResponse, status: number, data: any): void {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(JSON.stringify(data));
}

/**
 * Serve the self-contained dashboard HTML.
 */
function serveDashboardHtml(cfg: DashboardConfig, res: http.ServerResponse): void {
  const hasProjects = cfg.projects && cfg.projects.length > 0;
  const defaultProjectId = cfg.defaultProject || (hasProjects ? cfg.projects![0].id : '');

  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(getDashboardHtml(hasProjects || false, defaultProjectId));
}

/**
 * Self-contained dashboard SPA with multi-project support and real-time WebSocket.
 */
function getDashboardHtml(multiProject: boolean, defaultProjectId: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Auto-Heal Dashboard</title>
  <style>
    :root {
      --bg: #0f1117; --surface: #1a1d27; --border: #2a2d3a;
      --text: #e1e4eb; --text-muted: #8b8fa3;
      --green: #22c55e; --red: #ef4444; --blue: #3b82f6;
      --purple: #a855f7; --orange: #f97316; --yellow: #eab308;
    }
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif; background: var(--bg); color: var(--text); }
    .app { display: flex; min-height: 100vh; }

    /* Sidebar */
    .sidebar { width: 240px; background: var(--surface); border-right: 1px solid var(--border); padding: 20px 0; flex-shrink: 0; display: flex; flex-direction: column; }
    .sidebar-brand { padding: 0 20px 16px; border-bottom: 1px solid var(--border); margin-bottom: 8px; }
    .sidebar-brand h1 { font-size: 16px; font-weight: 700; }
    .sidebar-brand span { font-size: 11px; color: var(--text-muted); }

    /* WebSocket status indicator */
    .ws-status { padding: 6px 20px 10px; font-size: 10px; color: var(--text-muted); display: flex; align-items: center; gap: 6px; }
    .ws-dot { width: 7px; height: 7px; border-radius: 50%; transition: background 0.3s; }
    .ws-dot.connected { background: var(--green); box-shadow: 0 0 6px var(--green); }
    .ws-dot.disconnected { background: var(--red); }
    .ws-dot.connecting { background: var(--yellow); animation: pulse 1.5s infinite; }
    @keyframes pulse { 0%,100% { opacity: 1; } 50% { opacity: 0.4; } }

    /* Live event feed */
    .live-feed { max-height: 0; overflow: hidden; transition: max-height 0.3s ease; }
    .live-feed.visible { max-height: 300px; }
    .live-feed-header { padding: 8px 20px; font-size: 10px; text-transform: uppercase; letter-spacing: 0.5px; color: var(--text-muted); cursor: pointer; display: flex; justify-content: space-between; align-items: center; }
    .live-feed-header:hover { color: var(--text); }
    .live-feed-items { max-height: 200px; overflow-y: auto; padding: 0 16px 8px; }
    .live-item { padding: 6px 8px; margin-bottom: 4px; border-radius: 6px; background: rgba(255,255,255,0.03); font-size: 10px; line-height: 1.4; border-left: 3px solid var(--blue); animation: slideIn 0.3s ease; }
    .live-item.success { border-left-color: var(--green); }
    .live-item.failure { border-left-color: var(--red); }
    .live-item .time { color: var(--text-muted); }
    @keyframes slideIn { from { opacity: 0; transform: translateY(-8px); } to { opacity: 1; transform: translateY(0); } }

    /* Project selector */
    .project-selector { padding: 8px 16px 12px; border-bottom: 1px solid var(--border); margin-bottom: 8px; }
    .project-selector label { font-size: 10px; text-transform: uppercase; letter-spacing: 0.5px; color: var(--text-muted); display: block; margin-bottom: 6px; }
    .project-select {
      width: 100%; padding: 7px 10px; border-radius: 6px;
      background: var(--bg); color: var(--text); border: 1px solid var(--border);
      font-size: 12px; cursor: pointer; outline: none;
    }
    .project-select:focus { border-color: var(--blue); }
    .project-meta { font-size: 10px; color: var(--text-muted); margin-top: 5px; }
    .project-meta .dot { display: inline-block; width: 6px; height: 6px; border-radius: 50%; margin-right: 4px; vertical-align: middle; }
    .project-meta .dot.has-data { background: var(--green); }
    .project-meta .dot.no-data { background: var(--text-muted); }

    .nav-section { flex: 1; }
    .nav-item { display: block; padding: 10px 20px; color: var(--text-muted); cursor: pointer; font-size: 13px; text-decoration: none; border-left: 3px solid transparent; transition: all 0.15s; }
    .nav-item:hover { background: rgba(255,255,255,0.04); color: var(--text); }
    .nav-item.active { color: var(--blue); border-left-color: var(--blue); background: rgba(59,130,246,0.08); }
    .nav-icon { display: inline-block; width: 18px; margin-right: 8px; text-align: center; }

    /* Main */
    .main { flex: 1; padding: 24px 32px; overflow-y: auto; }
    .page-title { font-size: 20px; font-weight: 600; margin-bottom: 20px; }
    .page-subtitle { font-size: 12px; color: var(--text-muted); font-weight: 400; margin-left: 10px; }

    /* Cards */
    .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 16px; margin-bottom: 24px; }
    .card { background: var(--surface); border: 1px solid var(--border); border-radius: 10px; padding: 18px 20px; }
    .card-label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.5px; color: var(--text-muted); margin-bottom: 6px; }
    .card-value { font-size: 28px; font-weight: 700; }
    .card-value.green { color: var(--green); }
    .card-value.red { color: var(--red); }
    .card-value.blue { color: var(--blue); }
    .card-value.purple { color: var(--purple); }
    .card-sub { font-size: 11px; color: var(--text-muted); margin-top: 4px; }

    /* Chart containers */
    .chart-row { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-bottom: 24px; }
    .chart-card { background: var(--surface); border: 1px solid var(--border); border-radius: 10px; padding: 18px 20px; }
    .chart-title { font-size: 13px; font-weight: 600; margin-bottom: 14px; }

    /* Bar chart */
    .bar-chart { display: flex; align-items: flex-end; gap: 8px; height: 140px; padding-top: 8px; }
    .bar-group { flex: 1; display: flex; flex-direction: column; align-items: center; }
    .bar { width: 100%; border-radius: 4px 4px 0 0; min-height: 2px; transition: height 0.3s; }
    .bar.success { background: var(--green); }
    .bar.failure { background: var(--red); }
    .bar-label { font-size: 10px; color: var(--text-muted); margin-top: 6px; text-align: center; }

    /* Donut chart */
    .donut-container { display: flex; align-items: center; gap: 20px; }
    .donut-svg { width: 120px; height: 120px; }
    .donut-legend { font-size: 12px; }
    .legend-item { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; }
    .legend-dot { width: 10px; height: 10px; border-radius: 50%; }

    /* Table */
    .table-card { background: var(--surface); border: 1px solid var(--border); border-radius: 10px; overflow: hidden; margin-bottom: 24px; }
    .table-header { padding: 14px 20px; border-bottom: 1px solid var(--border); font-size: 13px; font-weight: 600; }
    table { width: 100%; border-collapse: collapse; }
    th { padding: 10px 16px; text-align: left; font-size: 11px; text-transform: uppercase; color: var(--text-muted); border-bottom: 1px solid var(--border); font-weight: 500; }
    td { padding: 10px 16px; font-size: 12px; border-bottom: 1px solid var(--border); vertical-align: middle; max-width: 280px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    tr:last-child td { border-bottom: none; }
    tr:hover { background: rgba(255,255,255,0.02); }
    code { background: rgba(255,255,255,0.06); padding: 2px 6px; border-radius: 3px; font-size: 11px; }
    .badge { display: inline-block; padding: 2px 8px; border-radius: 10px; font-size: 10px; font-weight: 600; }
    .badge.success { background: rgba(34,197,94,0.15); color: var(--green); }
    .badge.failure { background: rgba(239,68,68,0.15); color: var(--red); }

    /* ML section */
    .feature-bar { display: flex; align-items: center; gap: 10px; margin-bottom: 8px; }
    .feature-name { font-size: 11px; width: 120px; color: var(--text-muted); }
    .feature-track { flex: 1; height: 6px; background: var(--border); border-radius: 3px; overflow: hidden; }
    .feature-fill { height: 100%; border-radius: 3px; background: var(--purple); transition: width 0.3s; }
    .feature-value { font-size: 11px; width: 50px; text-align: right; }

    /* Status indicators */
    .status-dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 6px; }
    .status-dot.active { background: var(--green); }
    .status-dot.inactive { background: var(--text-muted); }

    /* Loading */
    .loading { text-align: center; padding: 40px; color: var(--text-muted); }

    /* Empty state */
    .empty-state { text-align: center; padding: 60px 20px; color: var(--text-muted); }
    .empty-state h3 { margin-bottom: 8px; color: var(--text); font-size: 16px; }
    .empty-state p { font-size: 13px; line-height: 1.6; }
    .empty-state code { display: inline-block; margin-top: 10px; padding: 6px 12px; font-size: 12px; }

    /* Toast notification */
    .toast { position: fixed; top: 20px; right: 20px; padding: 12px 18px; border-radius: 8px; font-size: 12px; z-index: 1000; animation: toastIn 0.3s ease, toastOut 0.3s ease 3.7s; pointer-events: none; }
    .toast.success { background: rgba(34,197,94,0.2); border: 1px solid var(--green); color: var(--green); }
    .toast.failure { background: rgba(239,68,68,0.2); border: 1px solid var(--red); color: var(--red); }
    @keyframes toastIn { from { opacity: 0; transform: translateY(-10px); } to { opacity: 1; transform: translateY(0); } }
    @keyframes toastOut { from { opacity: 1; } to { opacity: 0; } }

    @media (max-width: 768px) {
      .sidebar { display: none; }
      .chart-row { grid-template-columns: 1fr; }
      .main { padding: 16px; }
    }
  </style>
</head>
<body>
  <div class="app">
    <nav class="sidebar">
      <div class="sidebar-brand">
        <h1>Auto-Heal</h1>
        <span>Locator Dashboard</span>
      </div>
      <div class="ws-status" id="ws-status">
        <span class="ws-dot connecting" id="ws-dot"></span>
        <span id="ws-text">Connecting...</span>
      </div>
      <div class="project-selector" id="project-selector" style="display:none">
        <label>Project</label>
        <select class="project-select" id="project-select" onchange="onProjectChange()"></select>
        <div class="project-meta" id="project-meta"></div>
      </div>
      <div class="nav-section">
        <a class="nav-item active" onclick="showPage('overview')" id="nav-overview">
          <span class="nav-icon">&#9632;</span> Overview
        </a>
        <a class="nav-item" onclick="showPage('history')" id="nav-history">
          <span class="nav-icon">&#8634;</span> Healing History
        </a>
        <a class="nav-item" onclick="showPage('ml')" id="nav-ml">
          <span class="nav-icon">&#9881;</span> ML Model
        </a>
        <a class="nav-item" onclick="showPage('reports')" id="nav-reports">
          <span class="nav-icon">&#9776;</span> Reports
        </a>
      </div>
      <div class="live-feed-header" onclick="toggleLiveFeed()">
        Live Events <span id="live-count">0</span>
      </div>
      <div class="live-feed" id="live-feed">
        <div class="live-feed-items" id="live-feed-items"></div>
      </div>
    </nav>
    <main class="main" id="content">
      <div class="loading">Loading dashboard...</div>
    </main>
  </div>

  <script>
    const MULTI_PROJECT = ${multiProject};
    let currentProject = '${defaultProjectId}';
    let projectsData = [];
    let currentPage = 'overview';
    let ws = null;
    let wsReconnectDelay = 1000;
    let liveEventCount = 0;
    let liveFeedVisible = false;

    function apiUrl(endpoint) {
      const sep = endpoint.includes('?') ? '&' : '?';
      return currentProject ? endpoint + sep + 'project=' + encodeURIComponent(currentProject) : endpoint;
    }

    async function fetchJson(url) {
      const res = await fetch(apiUrl(url));
      return res.json();
    }

    // ─── WebSocket Connection ─────────────────────────────
    function connectWebSocket() {
      const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = protocol + '//' + location.host + '/ws' +
        (currentProject ? '?project=' + encodeURIComponent(currentProject) : '');

      updateWsStatus('connecting');

      try {
        ws = new WebSocket(wsUrl);
      } catch(e) {
        updateWsStatus('disconnected');
        scheduleReconnect();
        return;
      }

      ws.onopen = function() {
        wsReconnectDelay = 1000; // Reset backoff
        updateWsStatus('connected');
      };

      ws.onmessage = function(event) {
        try {
          const data = JSON.parse(event.data);
          handleWsMessage(data);
        } catch(e) {
          // ignore
        }
      };

      ws.onclose = function() {
        updateWsStatus('disconnected');
        scheduleReconnect();
      };

      ws.onerror = function() {
        updateWsStatus('disconnected');
      };
    }

    function scheduleReconnect() {
      setTimeout(function() {
        wsReconnectDelay = Math.min(wsReconnectDelay * 1.5, 30000); // Exponential backoff, max 30s
        connectWebSocket();
      }, wsReconnectDelay);
    }

    function updateWsStatus(status) {
      const dot = document.getElementById('ws-dot');
      const text = document.getElementById('ws-text');
      dot.className = 'ws-dot ' + status;
      if (status === 'connected') text.textContent = 'Live';
      else if (status === 'connecting') text.textContent = 'Connecting...';
      else text.textContent = 'Offline';
    }

    function handleWsMessage(data) {
      if (data.type === 'connected' || data.type === 'subscribed' || data.type === 'pong') return;

      // Add to live feed
      addLiveEvent(data);

      // Show toast notification
      if (data.type === 'healing_attempt' || data.type === 'healing_success' || data.type === 'healing_failure') {
        showToast(data);
      }

      // Auto-refresh current page on healing events
      if (data.type === 'healing_attempt' || data.type === 'history_update') {
        // Debounce page refresh to avoid flooding
        if (!window._refreshTimer) {
          window._refreshTimer = setTimeout(function() {
            showPage(currentPage);
            window._refreshTimer = null;
          }, 2000);
        }
      }
    }

    function addLiveEvent(data) {
      liveEventCount++;
      document.getElementById('live-count').textContent = liveEventCount;

      const items = document.getElementById('live-feed-items');
      const time = new Date(data.timestamp || Date.now()).toLocaleTimeString();
      const isSuccess = data.success !== false;
      const cls = isSuccess ? 'success' : 'failure';

      const original = data.original ? esc(data.original).substring(0, 30) : '?';
      const healed = data.healed ? esc(data.healed).substring(0, 30) : '?';

      const el = document.createElement('div');
      el.className = 'live-item ' + cls;
      el.innerHTML = '<span class="time">' + time + '</span> ' +
        (isSuccess ? 'Healed' : 'Failed') + ': ' +
        '<code>' + original + '</code>';
      items.prepend(el);

      // Keep max 50 items
      while (items.children.length > 50) {
        items.removeChild(items.lastChild);
      }

      // Auto-show feed on first event
      if (liveEventCount === 1) {
        liveFeedVisible = true;
        document.getElementById('live-feed').classList.add('visible');
      }
    }

    function toggleLiveFeed() {
      liveFeedVisible = !liveFeedVisible;
      document.getElementById('live-feed').classList.toggle('visible', liveFeedVisible);
    }

    function showToast(data) {
      const isSuccess = data.success !== false;
      const toast = document.createElement('div');
      toast.className = 'toast ' + (isSuccess ? 'success' : 'failure');

      const strategy = data.strategy ? ' via ' + esc(data.strategy) : '';
      toast.textContent = (isSuccess ? 'Healed' : 'Failed to heal') + ': ' +
        (data.original || 'locator').substring(0, 40) + strategy;

      document.body.appendChild(toast);
      setTimeout(function() { toast.remove(); }, 4000);
    }

    // ─── Project Switcher ─────────────────────────────────
    async function initProjects() {
      if (!MULTI_PROJECT) return;

      try {
        const data = await fetch('/api/projects').then(r => r.json());
        projectsData = data.projects || [];
        if (data.defaultProject) currentProject = data.defaultProject;

        if (projectsData.length > 0) {
          const selector = document.getElementById('project-selector');
          const select = document.getElementById('project-select');
          selector.style.display = 'block';

          select.innerHTML = projectsData.map(p =>
            '<option value="' + esc(p.id) + '"' +
            (p.id === currentProject ? ' selected' : '') +
            '>' + esc(p.name) + '</option>'
          ).join('');

          updateProjectMeta();
        }
      } catch(e) {
        console.warn('Failed to load projects:', e);
      }
    }

    function updateProjectMeta() {
      const meta = document.getElementById('project-meta');
      const proj = projectsData.find(p => p.id === currentProject);
      if (!proj) { meta.innerHTML = ''; return; }

      const hasData = proj.entryCount > 0;
      meta.innerHTML =
        '<span class="dot ' + (hasData ? 'has-data' : 'no-data') + '"></span>' +
        proj.entryCount + ' healing events' +
        (proj.lastActivity ? ' &middot; Last: ' + new Date(proj.lastActivity).toLocaleDateString() : '');
    }

    function onProjectChange() {
      const select = document.getElementById('project-select');
      currentProject = select.value;
      updateProjectMeta();
      showPage(currentPage);

      // Resubscribe WebSocket to new project
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'subscribe', projectId: currentProject }));
      }
    }

    // ─── Pages ─────────────────────────────────────────────
    async function showPage(page) {
      currentPage = page;
      document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
      document.getElementById('nav-' + page)?.classList.add('active');

      const content = document.getElementById('content');
      content.innerHTML = '<div class="loading">Loading...</div>';

      switch(page) {
        case 'overview': await renderOverview(content); break;
        case 'history': await renderHistory(content); break;
        case 'ml': await renderML(content); break;
        case 'reports': await renderReports(content); break;
      }
    }

    // ─── Overview ──────────────────────────────────────────
    async function renderOverview(el) {
      const stats = await fetchJson('/api/stats');
      const timeline = await fetchJson('/api/timeline');

      const projName = MULTI_PROJECT ? getProjectName() : '';
      const subtitle = projName ? '<span class="page-subtitle">' + esc(projName) + '</span>' : '';

      el.innerHTML = '<h2 class="page-title">Overview' + subtitle + '</h2>' +
        renderCards(stats) +
        '<div class="chart-row">' +
          renderTimelineChart(timeline.timeline) +
          renderStrategyDonut(stats.strategyBreakdown) +
        '</div>' +
        renderTopHealed(stats.topHealed);
    }

    function getProjectName() {
      const p = projectsData.find(p => p.id === currentProject);
      return p ? p.name : '';
    }

    function renderCards(s) {
      return '<div class="cards">' +
        card('Total Events', s.totalEntries, 'blue') +
        card('Healed', s.totalHealed, 'green') +
        card('Failed', s.totalFailed, 'red') +
        card('Success Rate', s.successRate + '%', s.successRate >= 60 ? 'green' : 'red') +
        card('ML Model', s.mlReady ? 'Active' : 'Training', s.mlReady ? 'purple' : '') +
      '</div>';
    }

    function card(label, value, color) {
      return '<div class="card"><div class="card-label">' + label + '</div>' +
        '<div class="card-value ' + color + '">' + value + '</div></div>';
    }

    function renderTimelineChart(data) {
      if (!data || data.length === 0) return '<div class="chart-card"><div class="chart-title">Healing Timeline</div><div class="empty-state"><h3>No timeline data</h3><p>Run tests with healing enabled to see data here.</p></div></div>';

      const maxVal = Math.max(...data.map(d => d.healed + d.failed), 1);
      const bars = data.slice(-14).map(d => {
        const hPct = (d.healed / maxVal * 100);
        const fPct = (d.failed / maxVal * 100);
        return '<div class="bar-group">' +
          '<div class="bar success" style="height:' + hPct + '%"></div>' +
          '<div class="bar failure" style="height:' + fPct + '%"></div>' +
          '<div class="bar-label">' + d.date.slice(5) + '</div></div>';
      }).join('');

      return '<div class="chart-card"><div class="chart-title">Healing Timeline (last 14 days)</div>' +
        '<div class="bar-chart">' + bars + '</div></div>';
    }

    function renderStrategyDonut(breakdown) {
      if (!breakdown || Object.keys(breakdown).length === 0) {
        return '<div class="chart-card"><div class="chart-title">Strategy Breakdown</div><div class="empty-state"><h3>No strategy data</h3><p>Healing events will appear here.</p></div></div>';
      }

      const colors = ['var(--blue)','var(--green)','var(--purple)','var(--orange)','var(--yellow)','var(--red)'];
      const entries = Object.entries(breakdown);
      const total = entries.reduce((s, [, v]) => s + v.success + v.failure, 0);

      let offset = 0;
      let paths = '';
      let legend = '';

      entries.forEach(([name, v], i) => {
        const val = v.success + v.failure;
        const pct = total > 0 ? val / total : 0;
        const color = colors[i % colors.length];

        if (pct > 0) {
          const angle = pct * 360;
          const large = angle > 180 ? 1 : 0;
          const startAngle = offset * Math.PI / 180;
          const endAngle = (offset + angle) * Math.PI / 180;
          const x1 = 60 + 50 * Math.sin(startAngle);
          const y1 = 60 - 50 * Math.cos(startAngle);
          const x2 = 60 + 50 * Math.sin(endAngle);
          const y2 = 60 - 50 * Math.cos(endAngle);
          paths += '<path d="M60,60 L' + x1 + ',' + y1 + ' A50,50 0 ' + large + ',1 ' + x2 + ',' + y2 + ' Z" fill="' + color + '"/>';
          offset += angle;
        }

        legend += '<div class="legend-item"><div class="legend-dot" style="background:' + color + '"></div>' +
          name + ' (' + val + ')</div>';
      });

      return '<div class="chart-card"><div class="chart-title">Strategy Breakdown</div>' +
        '<div class="donut-container">' +
          '<svg class="donut-svg" viewBox="0 0 120 120">' + paths + '<circle cx="60" cy="60" r="25" fill="var(--surface)"/></svg>' +
          '<div class="donut-legend">' + legend + '</div>' +
        '</div></div>';
    }

    function renderTopHealed(items) {
      if (!items || items.length === 0) return '';

      const rows = items.map(i =>
        '<tr><td><code>' + esc(i.original) + '</code></td>' +
        '<td><code>' + esc(i.healed) + '</code></td>' +
        '<td>' + esc(i.strategy || 'N/A') + '</td>' +
        '<td><span class="badge success">' + i.successCount + 'x</span></td></tr>'
      ).join('');

      return '<div class="table-card"><div class="table-header">Top Healed Locators</div>' +
        '<table><thead><tr><th>Original</th><th>Healed To</th><th>Strategy</th><th>Count</th></tr></thead>' +
        '<tbody>' + rows + '</tbody></table></div>';
    }

    // ─── History ───────────────────────────────────────────
    async function renderHistory(el) {
      const data = await fetchJson('/api/history');

      const projName = MULTI_PROJECT ? getProjectName() : '';
      const subtitle = projName ? '<span class="page-subtitle">' + esc(projName) + '</span>' : '';

      if (!data.entries || data.entries.length === 0) {
        el.innerHTML = '<h2 class="page-title">Healing History' + subtitle + '</h2>' +
          '<div class="empty-state"><h3>No healing history yet</h3>' +
          '<p>Run your tests with healing enabled to see healing events here.<br>' +
          'Use broken locators to trigger the healing engine.</p>' +
          '<code>MERCHANT=YourMerchant npx playwright test your-healed-test.spec.js</code></div>';
        return;
      }

      const rows = data.entries.map(e =>
        '<tr><td><code>' + esc(e.originalLocator) + '</code></td>' +
        '<td><code>' + esc(e.healedLocator) + '</code></td>' +
        '<td>' + esc(e.strategy || 'N/A') + '</td>' +
        '<td><span class="badge success">' + e.successCount + '</span></td>' +
        '<td><span class="badge failure">' + e.failureCount + '</span></td>' +
        '<td>' + new Date(e.lastUsed).toLocaleString() + '</td></tr>'
      ).join('');

      el.innerHTML = '<h2 class="page-title">Healing History' + subtitle + '</h2>' +
        '<div class="table-card"><table><thead><tr>' +
        '<th>Original Locator</th><th>Healed Locator</th><th>Strategy</th>' +
        '<th>Success</th><th>Failures</th><th>Last Used</th>' +
        '</tr></thead><tbody>' + rows + '</tbody></table></div>';
    }

    // ─── ML Model ──────────────────────────────────────────
    async function renderML(el) {
      const status = await fetchJson('/api/ml/status');
      const features = await fetchJson('/api/ml/features');

      const statusHtml = '<div class="cards">' +
        '<div class="card"><div class="card-label">Model Status</div>' +
          '<div class="card-value ' + (status.isReady ? 'green' : '') + '">' +
          '<span class="status-dot ' + (status.isReady ? 'active' : 'inactive') + '"></span>' +
          (status.isReady ? 'Active' : 'Training') + '</div>' +
          '<div class="card-sub">' + status.trainingCount + ' / ' + status.threshold + ' examples needed</div></div>' +
        card('Training Examples', status.trainingCount, 'blue') +
        card('Learning Rate', status.learningRate.toFixed(4), 'purple') +
      '</div>';

      const maxWeight = Math.max(...features.features.map(f => f.importance), 0.001);
      const featureBars = features.features.map(f => {
        const pct = (f.importance / maxWeight * 100).toFixed(0);
        const color = f.weight >= 0 ? 'var(--green)' : 'var(--red)';
        return '<div class="feature-bar">' +
          '<div class="feature-name">' + f.feature + '</div>' +
          '<div class="feature-track"><div class="feature-fill" style="width:' + pct + '%;background:' + color + '"></div></div>' +
          '<div class="feature-value">' + f.weight.toFixed(3) + '</div></div>';
      }).join('');

      el.innerHTML = '<h2 class="page-title">ML Model</h2>' + statusHtml +
        '<div class="chart-card" style="margin-top:16px">' +
        '<div class="chart-title">Feature Importance (weight magnitude)</div>' +
        featureBars + '</div>' +
        '<div class="chart-card" style="margin-top:16px">' +
        '<div class="chart-title">How It Works</div>' +
        '<p style="font-size:12px;color:var(--text-muted);line-height:1.6">' +
        'The model uses <strong>logistic regression</strong> trained online on each healing outcome. ' +
        'It extracts 16 features from each candidate (LCS score, node similarity, attribute overlap, ' +
        'history success rate, etc.) and learns which combinations predict successful heals.<br><br>' +
        'Until ' + status.threshold + ' training examples are collected, the system falls back to ' +
        'Healenium-style rule-based scoring. After that, the ML model re-ranks candidates with a ' +
        '60/40 blend (ML prediction / original score).<br><br>' +
        '<strong style="color:var(--green)">Green</strong> weights increase confidence. ' +
        '<strong style="color:var(--red)">Red</strong> weights decrease confidence.</p></div>';
    }

    // ─── Reports ───────────────────────────────────────────
    async function renderReports(el) {
      const data = await fetchJson('/api/reports');

      if (!data.reports || data.reports.length === 0) {
        el.innerHTML = '<h2 class="page-title">Reports</h2>' +
          '<div class="empty-state"><h3>No reports generated yet</h3>' +
          '<p>Run tests with healing enabled to generate reports.</p></div>';
        return;
      }

      const rows = data.reports.map(r =>
        '<tr><td>' + esc(r.id) + '</td><td>' + esc(r.filename) + '</td>' +
        '<td><a href="' + apiUrl('/api/reports/' + esc(r.id)) + '" target="_blank" style="color:var(--blue)">View JSON</a></td></tr>'
      ).join('');

      el.innerHTML = '<h2 class="page-title">Reports</h2>' +
        '<div class="table-card"><table><thead><tr><th>Report ID</th><th>File</th><th>Actions</th></tr></thead>' +
        '<tbody>' + rows + '</tbody></table></div>';
    }

    // ─── Utilities ─────────────────────────────────────────
    function esc(s) {
      if (!s) return '';
      const d = document.createElement('div');
      d.textContent = s;
      return d.innerHTML;
    }

    // Boot
    async function boot() {
      await initProjects();
      showPage('overview');
      connectWebSocket();
    }
    boot();
  </script>
</body>
</html>`;
}
