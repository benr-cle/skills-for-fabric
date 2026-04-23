/**
 * FabricClient — Fabric REST API + per-lakehouse Livy API
 *
 * Livy endpoint pattern (from SPARK-CONSUMPTION-CORE.md):
 *   POST /v1/workspaces/{workspaceId}/lakehouses/{lakehouseId}/livyapi/versions/2023-12-01/sessions
 *
 * Cross-lakehouse SQL uses Spark 3-part naming:
 *   lakehouseName.default.tableName
 */

import axios, { AxiosInstance } from 'axios';
import {
  Lakehouse,
  SparkSession,
  SparkStatement,
  TableColumn,
  TableInfo,
  Workspace,
  WorkspaceSchema,
} from '../types';
import { FABRIC_API_BASE, LIVY_VERSION, WORKSPACE_NAME } from '../constants';

const POLL_MS = 3_000;
const SESSION_TIMEOUT_MS = 5 * 60 * 1_000; // 5 min for cold start
const QUERY_TIMEOUT_MS = 2 * 60 * 1_000;   // 2 min per query

function sleep(ms: number) {
  return new Promise<void>((r) => setTimeout(r, ms));
}

export class FabricClient {
  private http: AxiosInstance;
  private workspaceId: string | null = null;
  /** lakehouseId → sessionId for the primary (first) lakehouse session */
  private sessionMap = new Map<string, number>();

  constructor(accessToken: string) {
    this.http = axios.create({
      baseURL: FABRIC_API_BASE,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      timeout: 30_000,
    });
  }

  updateToken(token: string) {
    this.http.defaults.headers['Authorization'] = `Bearer ${token}`;
  }

  // ─── Workspace / Lakehouse Discovery ──────────────────────────────────────

  async findWorkspace(name = WORKSPACE_NAME): Promise<Workspace> {
    let url: string | null = '/workspaces';
    while (url) {
      const { data } = await this.http.get<{ value: Workspace[]; continuationToken?: string }>(url);
      const match = data.value.find((w) => w.displayName === name);
      if (match) {
        this.workspaceId = match.id;
        return match;
      }
      url = data.continuationToken
        ? `/workspaces?continuationToken=${encodeURIComponent(data.continuationToken)}`
        : null;
    }
    throw new Error(`Workspace "${name}" not found or you don't have access`);
  }

  async listLakehouses(): Promise<Lakehouse[]> {
    const wsId = this.requireWorkspaceId();
    const lakehouses: Lakehouse[] = [];
    let url: string | null = `/workspaces/${wsId}/lakehouses`;
    while (url) {
      const { data } = await this.http.get<{ value: Lakehouse[]; continuationToken?: string }>(url);
      lakehouses.push(...data.value);
      url = data.continuationToken
        ? `/workspaces/${wsId}/lakehouses?continuationToken=${encodeURIComponent(data.continuationToken)}`
        : null;
    }
    return lakehouses;
  }

  // ─── Schema Discovery ─────────────────────────────────────────────────────

  async discoverTables(lakehouse: Lakehouse): Promise<TableInfo[]> {
    const wsId = this.requireWorkspaceId();
    try {
      // Fabric Tables REST API — works for non-schema-enabled lakehouses
      const { data } = await this.http.get<{ data: Array<{ name: string; schema?: string }> }>(
        `/workspaces/${wsId}/lakehouses/${lakehouse.id}/tables`
      );
      const tableRows = data.data ?? [];
      return tableRows.map((t) => ({
        name: t.name,
        schema: t.schema ?? 'default',
        lakehouseName: lakehouse.displayName,
        lakehouseId: lakehouse.id,
        columns: [], // enriched via Livy DESCRIBE after session starts
        qualifiedName: `\`${lakehouse.displayName}\`.${t.schema ?? 'default'}.${t.name}`,
      }));
    } catch {
      // Tables API unavailable — fall back to Livy SHOW TABLES
      return this.discoverTablesViaLivy(lakehouse);
    }
  }

  private async discoverTablesViaLivy(lakehouse: Lakehouse): Promise<TableInfo[]> {
    const sessionId = await this.getOrCreateSession(lakehouse);
    const code = `
import json
try:
    rows = spark.sql("SHOW TABLES IN \`${lakehouse.displayName}\`.default").collect()
    print("__TABLES__:" + json.dumps([{"name": r.tableName, "schema": r.namespace or "default"} for r in rows]))
except Exception as e:
    print("__ERR__:" + str(e))
`;
    const raw = await this.runCode(lakehouse, sessionId, code);
    const marker = '__TABLES__:';
    if (!raw.includes(marker)) return [];
    const jsonStr = raw.slice(raw.indexOf(marker) + marker.length).trim().split('\n')[0];
    const rows: Array<{ name: string; schema: string }> = JSON.parse(jsonStr);
    return rows.map((r) => ({
      name: r.name,
      schema: r.schema,
      lakehouseName: lakehouse.displayName,
      lakehouseId: lakehouse.id,
      columns: [],
      qualifiedName: `\`${lakehouse.displayName}\`.${r.schema}.${r.name}`,
    }));
  }

  async enrichColumnsViaLivy(tables: TableInfo[], lakehouse: Lakehouse): Promise<TableInfo[]> {
    if (tables.length === 0) return tables;
    const sessionId = await this.getOrCreateSession(lakehouse);
    const tableListJson = JSON.stringify(
      tables.map((t) => ({ name: t.name, fqn: t.qualifiedName }))
    );
    const code = `
import json
tables = ${tableListJson}
schema = {}
for t in tables:
    try:
        cols = spark.sql(f"DESCRIBE TABLE {t['fqn']}").collect()
        schema[t['name']] = [
            {"name": c.col_name, "dataType": c.data_type}
            for c in cols
            if c.col_name and not c.col_name.startswith('#') and c.col_name.strip()
        ]
    except:
        schema[t['name']] = []
print("__SCHEMA__:" + json.dumps(schema))
`;
    const raw = await this.runCode(lakehouse, sessionId, code);
    const marker = '__SCHEMA__:';
    if (!raw.includes(marker)) return tables;
    const jsonStr = raw.slice(raw.indexOf(marker) + marker.length).trim().split('\n')[0];
    const colMap: Record<string, TableColumn[]> = JSON.parse(jsonStr);
    return tables.map((t) => ({ ...t, columns: colMap[t.name] ?? [] }));
  }

  async discoverWorkspaceSchema(): Promise<WorkspaceSchema> {
    const workspace = await this.findWorkspace();
    const lakehouses = await this.listLakehouses();

    // Discover tables for all lakehouses (up to 5 in parallel to avoid overload)
    const BATCH = 5;
    const allTables: TableInfo[] = [];
    for (let i = 0; i < lakehouses.length; i += BATCH) {
      const batch = lakehouses.slice(i, i + BATCH);
      const results = await Promise.allSettled(batch.map((lh) => this.discoverTables(lh)));
      results.forEach((r, idx) => {
        if (r.status === 'fulfilled') allTables.push(...r.value);
        else console.warn(`Table discovery failed for ${batch[idx].displayName}:`, r.reason);
      });
    }

    // Enrich columns for tables discovered via REST (where columns are empty)
    const needsEnrichment = allTables.filter((t) => t.columns.length === 0);
    if (needsEnrichment.length > 0 && lakehouses[0]) {
      const enriched = await this.enrichColumnsViaLivy(needsEnrichment, lakehouses[0]);
      const enrichMap = Object.fromEntries(
        enriched.map((t) => [`${t.lakehouseId}:${t.name}`, t.columns])
      );
      allTables.forEach((t) => {
        const key = `${t.lakehouseId}:${t.name}`;
        if (enrichMap[key]) t.columns = enrichMap[key];
      });
    }

    return {
      workspaceId: workspace.id,
      workspaceName: workspace.displayName,
      lakehouses,
      tables: allTables,
      discoveredAt: Date.now(),
    };
  }

  // ─── Livy Session Management ──────────────────────────────────────────────

  private livyBase(lakehouseId: string): string {
    const wsId = this.requireWorkspaceId();
    return `/workspaces/${wsId}/lakehouses/${lakehouseId}/livyapi/versions/${LIVY_VERSION}`;
  }

  async getOrCreateSession(lakehouse: Lakehouse): Promise<number> {
    const existing = this.sessionMap.get(lakehouse.id);
    if (existing !== undefined) {
      try {
        const session = await this.getSession(lakehouse.id, existing);
        if (session.state === 'idle' || session.state === 'busy') return existing;
      } catch {
        /* session gone */
      }
      this.sessionMap.delete(lakehouse.id);
    }
    return this.createSession(lakehouse);
  }

  async createSession(lakehouse: Lakehouse): Promise<number> {
    const base = this.livyBase(lakehouse.id);
    const { data } = await this.http.post<SparkSession>(`${base}/sessions`, {
      name: `mobile-ops-${Date.now()}`,
      driverMemory: '28g',
      driverCores: 4,
      executorMemory: '28g',
      executorCores: 4,
      numExecutors: 1,
      conf: {
        'spark.dynamicAllocation.enabled': 'true',
        'spark.fabric.pool.name': 'Starter Pool',
      },
    });

    const sessionId = data.id;
    const deadline = Date.now() + SESSION_TIMEOUT_MS;
    while (Date.now() < deadline) {
      await sleep(POLL_MS);
      const session = await this.getSession(lakehouse.id, sessionId);
      if (session.state === 'idle') {
        this.sessionMap.set(lakehouse.id, sessionId);
        return sessionId;
      }
      if (['dead', 'killed', 'error'].includes(session.state)) {
        throw new Error(`Spark session failed to start (state: ${session.state})`);
      }
    }
    throw new Error('Spark session startup timed out (>5 min)');
  }

  private async getSession(lakehouseId: string, sessionId: number): Promise<SparkSession> {
    const { data } = await this.http.get<SparkSession>(
      `${this.livyBase(lakehouseId)}/sessions/${sessionId}`
    );
    return data;
  }

  async deleteSessions(): Promise<void> {
    for (const [lakehouseId, sessionId] of this.sessionMap) {
      try {
        await this.http.delete(`${this.livyBase(lakehouseId)}/sessions/${sessionId}`);
      } catch {
        /* best-effort */
      }
    }
    this.sessionMap.clear();
  }

  // ─── Statement Execution ──────────────────────────────────────────────────

  private async runCode(
    lakehouse: Lakehouse,
    sessionId: number,
    code: string
  ): Promise<string> {
    const base = this.livyBase(lakehouse.id);
    const { data: stmt } = await this.http.post<SparkStatement>(
      `${base}/sessions/${sessionId}/statements`,
      { code, kind: 'pyspark' }
    );

    const stmtId = stmt.id;
    const deadline = Date.now() + QUERY_TIMEOUT_MS;
    while (Date.now() < deadline) {
      await sleep(POLL_MS);
      const { data: current } = await this.http.get<SparkStatement>(
        `${base}/sessions/${sessionId}/statements/${stmtId}`
      );

      if (current.state === 'available') {
        if (current.output?.status === 'error') {
          throw new Error(`${current.output.ename}: ${current.output.evalue}`);
        }
        const textOutput = current.output?.data?.['text/plain'];
        if (Array.isArray(textOutput)) return textOutput.join('\n');
        return String(textOutput ?? '');
      }

      if (current.state === 'error') {
        throw new Error('Statement execution error');
      }
    }
    throw new Error('Query timed out after 2 minutes');
  }

  async runQuery(sql: string, primaryLakehouse: Lakehouse): Promise<Record<string, unknown>[]> {
    const sessionId = await this.getOrCreateSession(primaryLakehouse);

    const escapedSql = sql.replace(/"""/g, "'''");
    const code = `
import json

try:
    _df = spark.sql("""${escapedSql}""").limit(200)
    _result = _df.toPandas().to_json(orient='records', date_format='iso', default_handler=str)
    print("__OK__:" + _result)
except Exception as _e:
    print("__ERR__:" + str(_e))
`;

    const raw = await this.runCode(primaryLakehouse, sessionId, code);

    if (raw.includes('__ERR__:')) {
      const msg = raw.slice(raw.indexOf('__ERR__:') + '__ERR__:'.length).split('\n')[0].trim();
      throw new Error(msg);
    }

    const marker = '__OK__:';
    if (!raw.includes(marker)) return [];
    const jsonStr = raw.slice(raw.indexOf(marker) + marker.length).trim().split('\n')[0];
    return JSON.parse(jsonStr) as Record<string, unknown>[];
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  getWorkspaceId(): string | null {
    return this.workspaceId;
  }

  private requireWorkspaceId(): string {
    if (!this.workspaceId) throw new Error('Workspace not resolved — call findWorkspace() first');
    return this.workspaceId;
  }
}
