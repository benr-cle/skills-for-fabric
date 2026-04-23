/**
 * Claude API client with tool-use loop for Fabric lakehouse queries.
 *
 * Flow:
 *  1. User message + workspace schema → Claude (with run_spark_sql tool)
 *  2. Claude emits tool_use → app executes SQL via Livy → tool result sent back
 *  3. Repeat until Claude emits a plain text response
 *  4. Return final text + any query results to the caller
 */

import { ClaudeContentBlock, ClaudeMessage, QueryResult, RunSparkSqlInput, TableInfo, WorkspaceSchema } from '../types';
import { CLAUDE_API_URL, CLAUDE_MAX_TOKENS, CLAUDE_MODEL } from '../constants';

const RUN_SQL_TOOL = {
  name: 'run_spark_sql',
  description:
    'Execute a Spark SQL query against the Operations_Prod Fabric lakehouses. ' +
    'Use 3-part naming for tables: `LakehouseName`.default.tableName. ' +
    'Results are returned as JSON rows (max 200 rows). ' +
    'Always include a LIMIT clause for exploratory queries.',
  input_schema: {
    type: 'object',
    properties: {
      sql: {
        type: 'string',
        description: 'The Spark SQL query. Use backtick-quoted lakehouse names for names with spaces.',
      },
      description: {
        type: 'string',
        description: 'One-sentence human-readable description of what this query retrieves.',
      },
    },
    required: ['sql', 'description'],
  },
};

function buildSystemPrompt(schema: WorkspaceSchema): string {
  const lakehouseSection = schema.lakehouses
    .map((lh) => {
      const tables = schema.tables.filter((t) => t.lakehouseId === lh.id);
      if (tables.length === 0) return `### \`${lh.displayName}\` (no tables discovered)`;
      const tableLines = tables.map((t) => {
        const cols =
          t.columns.length > 0
            ? t.columns.map((c) => `${c.name} ${c.dataType}`).join(', ')
            : 'columns not yet resolved';
        return `- **${t.name}** (${cols})`;
      });
      return `### \`${lh.displayName}\`\n${tableLines.join('\n')}`;
    })
    .join('\n\n');

  return `You are a data analyst AI assistant for the **${schema.workspaceName}** Microsoft Fabric workspace. \
You help operational teams query and understand their data through natural conversation.

## Available Data

${lakehouseSection}

## Query Rules

- Always use Spark SQL 3-part naming: \`LakehouseName\`.default.tableName
- Backtick-quote lakehouse names that contain spaces or special characters
- Add LIMIT 200 to exploratory queries; omit only when the user explicitly asks for all rows
- For trend queries, group by appropriate time periods (day / week / month)
- After receiving query results, provide clear insights — don't just repeat raw numbers

## Focus Areas

- **Portfolio**: composition, value, regional breakdown, performance trends
- **Assets**: status, location, health scores, maintenance history
- **KPIs**: actuals vs. targets, period-over-period changes, threshold alerts
- **Data tags**: trend lines, anomalies, sensor/tag-level analysis

When results are empty, explain possible reasons and suggest follow-up queries.
When results contain many rows, summarize key patterns rather than listing everything.`;
}

export type OnQueryExecuted = (result: QueryResult) => void;

export async function sendMessage(
  apiKey: string,
  conversationHistory: ClaudeMessage[],
  schema: WorkspaceSchema,
  executeQuery: (sql: string) => Promise<{ rows: Record<string, unknown>[]; executionMs: number }>,
  onQueryExecuted?: OnQueryExecuted
): Promise<{ text: string; queriesRun: QueryResult[] }> {
  const messages: ClaudeMessage[] = [...conversationHistory];
  const queriesRun: QueryResult[] = [];

  // Tool-use loop — stop when Claude returns a final text response
  for (let round = 0; round < 8; round++) {
    const response = await callClaude(apiKey, messages, schema);

    const assistantContent: ClaudeContentBlock[] = Array.isArray(response.content)
      ? (response.content as ClaudeContentBlock[])
      : [{ type: 'text', text: String(response.content) }];

    // Append Claude's response to history
    messages.push({ role: 'assistant', content: assistantContent });

    const toolUseBlocks = assistantContent.filter((b): b is Extract<ClaudeContentBlock, { type: 'tool_use' }> => b.type === 'tool_use');

    if (toolUseBlocks.length === 0) {
      // No tool calls — Claude's final text answer
      const textBlocks = assistantContent.filter((b): b is Extract<ClaudeContentBlock, { type: 'text' }> => b.type === 'text');
      return { text: textBlocks.map((b) => b.text).join('\n'), queriesRun };
    }

    // Execute all tool calls and collect results
    const toolResults: Array<{
      type: 'tool_result';
      tool_use_id: string;
      content: string;
    }> = [];

    for (const toolBlock of toolUseBlocks) {
      if (toolBlock.name !== 'run_spark_sql') {
        toolResults.push({
          type: 'tool_result',
          tool_use_id: toolBlock.id,
          content: JSON.stringify({ error: `Unknown tool: ${toolBlock.name}` }),
        });
        continue;
      }

      const input = toolBlock.input as RunSparkSqlInput;
      const start = Date.now();

      try {
        const { rows, executionMs } = await executeQuery(input.sql);
        const result: QueryResult = {
          sql: input.sql,
          rows,
          rowCount: rows.length,
          executionMs,
        };
        queriesRun.push(result);
        onQueryExecuted?.(result);

        const resultContent =
          rows.length === 0
            ? 'Query returned 0 rows.'
            : `Query returned ${rows.length} row(s):\n${JSON.stringify(rows, null, 2)}`;

        toolResults.push({
          type: 'tool_result',
          tool_use_id: toolBlock.id,
          content: resultContent,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        toolResults.push({
          type: 'tool_result',
          tool_use_id: toolBlock.id,
          content: JSON.stringify({ error: msg }),
        });
      }
    }

    // Send tool results back to Claude
    messages.push({ role: 'user', content: toolResults as unknown as ClaudeContentBlock[] });
  }

  return { text: 'I was unable to complete the analysis — too many tool-call rounds.', queriesRun };
}

async function callClaude(
  apiKey: string,
  messages: ClaudeMessage[],
  schema: WorkspaceSchema
): Promise<{ content: unknown; stop_reason: string }> {
  const res = await fetch(CLAUDE_API_URL, {
    method: 'POST',
    headers: {
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: CLAUDE_MODEL,
      max_tokens: CLAUDE_MAX_TOKENS,
      system: buildSystemPrompt(schema),
      tools: [RUN_SQL_TOOL],
      messages,
    }),
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Claude API error ${res.status}: ${body}`);
  }

  return res.json();
}

export function userMessage(text: string): ClaudeMessage {
  return { role: 'user', content: text };
}
