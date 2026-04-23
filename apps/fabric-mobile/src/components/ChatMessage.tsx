import React, { useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { COLORS, FONT, RADIUS, SPACING } from '../constants';
import { ChatMessage, QueryResult } from '../types';

interface Props {
  message: ChatMessage;
}

export default function ChatMessageBubble({ message }: Props) {
  const isUser = message.role === 'user';

  return (
    <View style={[styles.row, isUser && styles.rowUser]}>
      {!isUser && <View style={styles.avatar}><Text style={styles.avatarText}>F</Text></View>}

      <View style={[styles.bubble, isUser ? styles.bubbleUser : styles.bubbleAssistant, message.isError && styles.bubbleError]}>
        {message.isLoading ? (
          <View style={styles.loadingRow}>
            <ActivityIndicator size="small" color={COLORS.primary} />
            <Text style={styles.loadingText}>Thinking…</Text>
          </View>
        ) : (
          <>
            <FormattedText text={message.content} isUser={isUser} />
            {message.queryResult && <QueryResultCard result={message.queryResult} />}
            <Text style={[styles.timestamp, isUser && styles.timestampUser]}>
              {message.timestamp.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
            </Text>
          </>
        )}
      </View>
    </View>
  );
}

/** Renders text with basic bold (**) and code (`) formatting. */
function FormattedText({ text, isUser }: { text: string; isUser: boolean }) {
  const color = isUser ? COLORS.userBubbleText : COLORS.assistantBubbleText;

  // Split on code blocks first, then inline code, then bold
  const segments: Array<{ kind: 'text' | 'code' | 'bold'; content: string }> = [];
  const codeBlockRe = /```[\s\S]*?```/g;
  let last = 0;
  let match;

  while ((match = codeBlockRe.exec(text)) !== null) {
    if (match.index > last) {
      segments.push({ kind: 'text', content: text.slice(last, match.index) });
    }
    segments.push({ kind: 'code', content: match[0].replace(/```\w*\n?/g, '').replace(/```$/g, '') });
    last = match.index + match[0].length;
  }
  if (last < text.length) segments.push({ kind: 'text', content: text.slice(last) });

  return (
    <View>
      {segments.map((seg, i) =>
        seg.kind === 'code' ? (
          <View key={i} style={styles.codeBlock}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false}>
              <Text style={styles.codeText}>{seg.content.trim()}</Text>
            </ScrollView>
          </View>
        ) : (
          <InlineText key={i} text={seg.content} color={color} />
        )
      )}
    </View>
  );
}

function InlineText({ text, color }: { text: string; color: string }) {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return (
    <Text style={[styles.messageText, { color }]}>
      {parts.map((part, i) => {
        if (part.startsWith('**') && part.endsWith('**')) {
          return <Text key={i} style={styles.bold}>{part.slice(2, -2)}</Text>;
        }
        if (part.startsWith('`') && part.endsWith('`')) {
          return <Text key={i} style={styles.inlineCode}>{part.slice(1, -1)}</Text>;
        }
        return part;
      })}
    </Text>
  );
}

function QueryResultCard({ result }: { result: QueryResult }) {
  const [expanded, setExpanded] = useState(false);

  if (result.rows.length === 0) return null;

  const columns = Object.keys(result.rows[0]);
  const displayRows = expanded ? result.rows : result.rows.slice(0, 5);

  return (
    <View style={styles.resultCard}>
      <View style={styles.resultHeader}>
        <Text style={styles.resultTitle}>
          {result.rowCount} row{result.rowCount !== 1 ? 's' : ''} · {result.executionMs}ms
        </Text>
        <TouchableOpacity onPress={() => setExpanded(!expanded)}>
          <Text style={styles.expandBtn}>{expanded ? 'Collapse' : 'Expand'}</Text>
        </TouchableOpacity>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false}>
        <View>
          {/* Header row */}
          <View style={styles.tableRow}>
            {columns.map((col) => (
              <Text key={col} style={[styles.tableCell, styles.tableHeader]} numberOfLines={1}>
                {col}
              </Text>
            ))}
          </View>
          {/* Data rows */}
          {displayRows.map((row, i) => (
            <View key={i} style={[styles.tableRow, i % 2 === 1 && styles.tableRowAlt]}>
              {columns.map((col) => (
                <Text key={col} style={styles.tableCell} numberOfLines={1}>
                  {String(row[col] ?? '')}
                </Text>
              ))}
            </View>
          ))}
          {!expanded && result.rows.length > 5 && (
            <TouchableOpacity onPress={() => setExpanded(true)}>
              <Text style={styles.moreRows}>+{result.rows.length - 5} more rows — tap to expand</Text>
            </TouchableOpacity>
          )}
        </View>
      </ScrollView>
    </View>
  );
}

const CELL_MIN_WIDTH = 100;

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    marginBottom: SPACING.sm,
  },
  rowUser: { justifyContent: 'flex-end' },
  avatar: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: COLORS.primary,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: SPACING.xs,
    flexShrink: 0,
  },
  avatarText: { fontSize: FONT.sm, fontWeight: '700', color: '#FFFFFF' },
  bubble: {
    maxWidth: '82%',
    borderRadius: RADIUS.md,
    padding: SPACING.md,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.06,
    shadowRadius: 3,
    elevation: 1,
  },
  bubbleUser: {
    backgroundColor: COLORS.userBubble,
    borderBottomRightRadius: RADIUS.xs ?? 4,
  },
  bubbleAssistant: {
    backgroundColor: COLORS.assistantBubble,
    borderBottomLeftRadius: RADIUS.xs ?? 4,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  bubbleError: { backgroundColor: COLORS.errorLight, borderColor: COLORS.error },
  loadingRow: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm },
  loadingText: { fontSize: FONT.sm, color: COLORS.textSecondary, fontStyle: 'italic' },
  messageText: { fontSize: FONT.md, lineHeight: 22 },
  bold: { fontWeight: '700' },
  inlineCode: {
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    fontSize: FONT.sm,
    backgroundColor: COLORS.background,
    borderRadius: 4,
    paddingHorizontal: 4,
    color: COLORS.primary,
  },
  codeBlock: {
    backgroundColor: '#1E1E1E',
    borderRadius: RADIUS.sm,
    padding: SPACING.sm,
    marginVertical: SPACING.xs,
  },
  codeText: {
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    fontSize: FONT.xs,
    color: '#D4D4D4',
    lineHeight: 18,
  },
  timestamp: {
    fontSize: FONT.xs,
    color: 'rgba(0,0,0,0.35)',
    alignSelf: 'flex-end',
    marginTop: SPACING.xs,
  },
  timestampUser: { color: 'rgba(255,255,255,0.55)' },
  // Query result card
  resultCard: {
    marginTop: SPACING.sm,
    borderRadius: RADIUS.sm,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.background,
    overflow: 'hidden',
  },
  resultHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: SPACING.sm,
    paddingVertical: SPACING.xs,
    backgroundColor: COLORS.primaryLight,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  resultTitle: { fontSize: FONT.xs, color: COLORS.primary, fontWeight: '600' },
  expandBtn: { fontSize: FONT.xs, color: COLORS.primary, fontWeight: '600' },
  tableRow: { flexDirection: 'row' },
  tableRowAlt: { backgroundColor: COLORS.border + '40' },
  tableHeader: { fontWeight: '700', backgroundColor: COLORS.surface, color: COLORS.text },
  tableCell: {
    minWidth: CELL_MIN_WIDTH,
    paddingHorizontal: SPACING.sm,
    paddingVertical: SPACING.xs,
    fontSize: FONT.xs,
    color: COLORS.text,
    borderRightWidth: 1,
    borderRightColor: COLORS.border,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  moreRows: {
    fontSize: FONT.xs,
    color: COLORS.primary,
    textAlign: 'center',
    padding: SPACING.sm,
    fontStyle: 'italic',
  },
});
