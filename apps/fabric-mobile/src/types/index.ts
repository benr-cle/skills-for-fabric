export interface StoredTokens {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
}

export interface AuthState {
  isAuthenticated: boolean;
  isLoading: boolean;
  tokens: StoredTokens | null;
  userEmail: string | null;
  signIn: () => Promise<void>;
  signOut: () => Promise<void>;
  getValidToken: () => Promise<string>;
}

export interface Workspace {
  id: string;
  displayName: string;
  type: string;
  capacityId?: string;
}

export interface Lakehouse {
  id: string;
  displayName: string;
  workspaceId: string;
  properties?: {
    oneLakeTablesPath?: string;
    oneLakeFilesPath?: string;
    sqlEndpointProperties?: {
      connectionString?: string;
      id?: string;
      provisioningStatus?: string;
    };
  };
}

export interface TableColumn {
  name: string;
  dataType: string;
}

export interface TableInfo {
  name: string;
  schema: string;
  lakehouseName: string;
  lakehouseId: string;
  columns: TableColumn[];
  /** Fully qualified Spark SQL name: lakehouseName.schema.tableName */
  qualifiedName: string;
}

export interface WorkspaceSchema {
  workspaceId: string;
  workspaceName: string;
  lakehouses: Lakehouse[];
  tables: TableInfo[];
  discoveredAt: number;
}

export interface SparkSession {
  id: number;
  name: string;
  state: 'not_started' | 'starting' | 'idle' | 'busy' | 'shutting_down' | 'dead' | 'killed' | 'success' | 'error';
  appId?: string;
}

export interface SparkStatementOutput {
  status: 'ok' | 'error';
  execution_count?: number;
  data?: Record<string, unknown>;
  ename?: string;
  evalue?: string;
  traceback?: string[];
}

export interface SparkStatement {
  id: number;
  state: 'waiting' | 'running' | 'available' | 'error' | 'cancelling' | 'cancelled';
  output?: SparkStatementOutput;
}

export interface QueryResult {
  sql: string;
  rows: Record<string, unknown>[];
  rowCount: number;
  executionMs: number;
}

export type MessageRole = 'user' | 'assistant';

export interface ChatMessage {
  id: string;
  role: MessageRole;
  content: string;
  timestamp: Date;
  isLoading?: boolean;
  queryResult?: QueryResult;
  isError?: boolean;
}

export interface ClaudeTextBlock {
  type: 'text';
  text: string;
}

export interface ClaudeToolUseBlock {
  type: 'tool_use';
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export type ClaudeContentBlock = ClaudeTextBlock | ClaudeToolUseBlock;

export interface ClaudeMessage {
  role: 'user' | 'assistant';
  content: string | ClaudeContentBlock[];
}

export interface RunSparkSqlInput {
  sql: string;
  description: string;
}
