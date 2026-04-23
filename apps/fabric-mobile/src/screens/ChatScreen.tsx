import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '../auth/AuthContext';
import { FabricClient } from '../api/fabricClient';
import { sendMessage, userMessage } from '../api/claudeClient';
import ChatMessageBubble from '../components/ChatMessage';
import ChatInput from '../components/ChatInput';
import SuggestedQuestions from '../components/SuggestedQuestions';
import {
  COLORS,
  FONT,
  RADIUS,
  SECURE_STORE_KEYS,
  SPACING,
  WORKSPACE_NAME,
} from '../constants';
import { ChatMessage, ClaudeMessage, Lakehouse, QueryResult, WorkspaceSchema } from '../types';
import * as SecureStore from 'expo-secure-store';

type ConnectionStatus = 'connecting' | 'ready' | 'error';

function makeId() {
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export default function ChatScreen() {
  const { getValidToken, signOut, userEmail } = useAuth();

  const [status, setStatus] = useState<ConnectionStatus>('connecting');
  const [statusMsg, setStatusMsg] = useState('Connecting to workspace…');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isThinking, setIsThinking] = useState(false);
  const [schema, setSchema] = useState<WorkspaceSchema | null>(null);
  const [primaryLakehouse, setPrimaryLakehouse] = useState<Lakehouse | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [anthropicKey, setAnthropicKey] = useState('');
  const [keyInput, setKeyInput] = useState('');
  const [conversationHistory, setConversationHistory] = useState<ClaudeMessage[]>([]);

  const clientRef = useRef<FabricClient | null>(null);
  const listRef = useRef<FlatList>(null);

  // ─── Initialise Fabric connection ─────────────────────────────────────────

  useEffect(() => {
    (async () => {
      try {
        const key = await SecureStore.getItemAsync(SECURE_STORE_KEYS.anthropicKey);
        if (key) setAnthropicKey(key);

        const token = await getValidToken();
        const client = new FabricClient(token);
        clientRef.current = client;

        setStatusMsg('Resolving workspace…');
        const ws = await client.findWorkspace();

        setStatusMsg('Discovering lakehouses and schema…');
        const discovered = await client.discoverWorkspaceSchema();
        setSchema(discovered);

        if (discovered.lakehouses.length > 0) {
          setPrimaryLakehouse(discovered.lakehouses[0]);
        }

        // Warm up Spark session in the background
        if (discovered.lakehouses[0]) {
          setStatusMsg('Warming up Spark engine…');
          await client.getOrCreateSession(discovered.lakehouses[0]);
        }

        setStatus('ready');
        setStatusMsg('');
        appendSystemMessage(
          `Connected to **${ws.displayName}** — ${discovered.lakehouses.length} lakehouse(s), ${discovered.tables.length} table(s) discovered. Ask me anything about your portfolio, assets, KPIs, or data tags.`
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setStatus('error');
        setStatusMsg(msg);
      }
    })();
  }, []);

  function appendSystemMessage(content: string) {
    setMessages((prev) => [
      ...prev,
      { id: makeId(), role: 'assistant', content, timestamp: new Date() },
    ]);
  }

  // ─── Send a message ───────────────────────────────────────────────────────

  const handleSend = useCallback(
    async (text: string) => {
      if (!text.trim() || isThinking || status !== 'ready') return;

      const apiKey = anthropicKey || process.env.EXPO_PUBLIC_ANTHROPIC_API_KEY || '';
      if (!apiKey) {
        Alert.alert(
          'API Key Required',
          'Please add your Anthropic API key in Settings (⚙) to enable the AI assistant.',
          [{ text: 'Open Settings', onPress: () => setShowSettings(true) }]
        );
        return;
      }

      if (!schema || !primaryLakehouse || !clientRef.current) return;

      const userMsg: ChatMessage = {
        id: makeId(),
        role: 'user',
        content: text,
        timestamp: new Date(),
      };
      const loadingMsg: ChatMessage = {
        id: makeId(),
        role: 'assistant',
        content: '',
        timestamp: new Date(),
        isLoading: true,
      };

      setMessages((prev) => [...prev, userMsg, loadingMsg]);
      setIsThinking(true);

      const newHistory: ClaudeMessage[] = [...conversationHistory, userMessage(text)];

      try {
        // Ensure token is fresh
        const token = await getValidToken();
        clientRef.current.updateToken(token);

        const { text: reply, queriesRun } = await sendMessage(
          apiKey,
          newHistory,
          schema,
          async (sql) => {
            const start = Date.now();
            const rows = await clientRef.current!.runQuery(sql, primaryLakehouse);
            return { rows, executionMs: Date.now() - start };
          }
        );

        const assistantMsg: ChatMessage = {
          id: makeId(),
          role: 'assistant',
          content: reply,
          timestamp: new Date(),
          queryResult: queriesRun[queriesRun.length - 1],
        };

        setMessages((prev) => [...prev.slice(0, -1), assistantMsg]);
        setConversationHistory([
          ...newHistory,
          { role: 'assistant', content: reply },
        ]);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setMessages((prev) => [
          ...prev.slice(0, -1),
          {
            id: makeId(),
            role: 'assistant',
            content: `Sorry, I ran into an error: ${msg}`,
            timestamp: new Date(),
            isError: true,
          },
        ]);
      } finally {
        setIsThinking(false);
      }
    },
    [anthropicKey, conversationHistory, isThinking, primaryLakehouse, schema, status, getValidToken]
  );

  const handleSuggestedQuestion = useCallback(
    (q: string) => handleSend(q),
    [handleSend]
  );

  // ─── Settings modal ───────────────────────────────────────────────────────

  async function saveApiKey() {
    const trimmed = keyInput.trim();
    setAnthropicKey(trimmed);
    await SecureStore.setItemAsync(SECURE_STORE_KEYS.anthropicKey, trimmed);
    setShowSettings(false);
    setKeyInput('');
  }

  // ─── UI ───────────────────────────────────────────────────────────────────

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'left', 'right']}>
      {/* Header */}
      <View style={styles.header}>
        <View>
          <Text style={styles.headerTitle}>{WORKSPACE_NAME}</Text>
          {userEmail && <Text style={styles.headerSubtitle}>{userEmail}</Text>}
        </View>
        <View style={styles.headerActions}>
          <TouchableOpacity onPress={() => setShowSettings(true)} style={styles.iconBtn}>
            <Text style={styles.iconBtnText}>⚙</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={signOut} style={styles.iconBtn}>
            <Text style={styles.iconBtnText}>↪</Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* Status banner */}
      {status !== 'ready' && (
        <View style={[styles.banner, status === 'error' && styles.bannerError]}>
          {status === 'connecting' && (
            <ActivityIndicator color={COLORS.primary} size="small" style={{ marginRight: 8 }} />
          )}
          <Text style={[styles.bannerText, status === 'error' && styles.bannerErrorText]}>
            {statusMsg}
          </Text>
        </View>
      )}

      {/* Schema pill */}
      {schema && status === 'ready' && (
        <View style={styles.schemaPill}>
          <Text style={styles.schemaPillText}>
            {schema.lakehouses.length} lakehouse{schema.lakehouses.length !== 1 ? 's' : ''} ·{' '}
            {schema.tables.length} table{schema.tables.length !== 1 ? 's' : ''}
          </Text>
        </View>
      )}

      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        keyboardVerticalOffset={0}
      >
        {/* Message list */}
        <FlatList
          ref={listRef}
          data={messages}
          keyExtractor={(m) => m.id}
          renderItem={({ item }) => <ChatMessageBubble message={item} />}
          contentContainerStyle={styles.listContent}
          onContentSizeChange={() => listRef.current?.scrollToEnd({ animated: true })}
          ListFooterComponent={
            messages.length > 0 && status === 'ready' ? null : (
              <SuggestedQuestions onSelect={handleSuggestedQuestion} disabled={status !== 'ready'} />
            )
          }
        />

        {/* Input */}
        <ChatInput onSend={handleSend} disabled={status !== 'ready' || isThinking} />
      </KeyboardAvoidingView>

      {/* Settings modal */}
      <Modal visible={showSettings} animationType="slide" presentationStyle="pageSheet">
        <SafeAreaView style={styles.modalContainer}>
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle}>Settings</Text>
            <TouchableOpacity onPress={() => setShowSettings(false)}>
              <Text style={styles.modalClose}>✕</Text>
            </TouchableOpacity>
          </View>

          <ScrollView style={styles.modalBody}>
            <Text style={styles.settingLabel}>Anthropic API Key</Text>
            <Text style={styles.settingHint}>
              Used to power the AI assistant (Claude). For production deployments, route this
              through a secure backend proxy instead.
            </Text>
            <TextInput
              style={styles.settingInput}
              value={keyInput}
              onChangeText={setKeyInput}
              placeholder={anthropicKey ? '••••••••••••••••' : 'sk-ant-...'}
              placeholderTextColor={COLORS.textSecondary}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
            />
            <TouchableOpacity style={styles.saveBtn} onPress={saveApiKey}>
              <Text style={styles.saveBtnText}>Save Key</Text>
            </TouchableOpacity>

            <View style={styles.divider} />

            <Text style={styles.settingLabel}>Connected Workspace</Text>
            <Text style={styles.settingValue}>{schema?.workspaceName ?? WORKSPACE_NAME}</Text>

            {schema && (
              <>
                <Text style={styles.settingLabel}>Lakehouses</Text>
                {schema.lakehouses.map((lh) => (
                  <View key={lh.id} style={styles.lhRow}>
                    <Text style={styles.lhName}>{lh.displayName}</Text>
                    <Text style={styles.lhCount}>
                      {schema.tables.filter((t) => t.lakehouseId === lh.id).length} tables
                    </Text>
                  </View>
                ))}
              </>
            )}

            <View style={styles.divider} />

            <TouchableOpacity style={styles.signOutBtn} onPress={signOut}>
              <Text style={styles.signOutBtnText}>Sign Out</Text>
            </TouchableOpacity>
          </ScrollView>
        </SafeAreaView>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: COLORS.statusBar },
  flex: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: COLORS.primary,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm,
  },
  headerTitle: {
    fontSize: FONT.lg,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  headerSubtitle: {
    fontSize: FONT.xs,
    color: 'rgba(255,255,255,0.75)',
    marginTop: 2,
  },
  headerActions: { flexDirection: 'row', gap: SPACING.xs },
  iconBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(255,255,255,0.15)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconBtnText: { fontSize: 16, color: '#FFFFFF' },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.primaryLight,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  bannerError: { backgroundColor: COLORS.errorLight },
  bannerText: { fontSize: FONT.sm, color: COLORS.primary, flex: 1 },
  bannerErrorText: { color: COLORS.error },
  schemaPill: {
    alignSelf: 'center',
    backgroundColor: COLORS.surface,
    borderRadius: RADIUS.full,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.xs,
    marginVertical: SPACING.xs,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  schemaPillText: { fontSize: FONT.xs, color: COLORS.textSecondary },
  listContent: { paddingHorizontal: SPACING.md, paddingVertical: SPACING.sm, flexGrow: 1 },
  // Settings modal
  modalContainer: { flex: 1, backgroundColor: COLORS.background },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: SPACING.md,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    backgroundColor: COLORS.surface,
  },
  modalTitle: { fontSize: FONT.lg, fontWeight: '700', color: COLORS.text },
  modalClose: { fontSize: FONT.xl, color: COLORS.textSecondary, padding: SPACING.xs },
  modalBody: { padding: SPACING.md },
  settingLabel: {
    fontSize: FONT.sm,
    fontWeight: '600',
    color: COLORS.textSecondary,
    textTransform: 'uppercase',
    letterSpacing: 0.8,
    marginTop: SPACING.lg,
    marginBottom: SPACING.xs,
  },
  settingHint: { fontSize: FONT.sm, color: COLORS.textSecondary, lineHeight: 19, marginBottom: SPACING.sm },
  settingValue: { fontSize: FONT.md, color: COLORS.text, marginBottom: SPACING.sm },
  settingInput: {
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: RADIUS.sm,
    padding: SPACING.md,
    fontSize: FONT.md,
    color: COLORS.text,
    marginBottom: SPACING.md,
  },
  saveBtn: {
    backgroundColor: COLORS.primary,
    borderRadius: RADIUS.sm,
    padding: SPACING.md,
    alignItems: 'center',
  },
  saveBtnText: { fontSize: FONT.md, fontWeight: '600', color: '#FFFFFF' },
  divider: { height: 1, backgroundColor: COLORS.border, marginVertical: SPACING.lg },
  lhRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: SPACING.xs,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  lhName: { fontSize: FONT.md, color: COLORS.text },
  lhCount: { fontSize: FONT.sm, color: COLORS.textSecondary },
  signOutBtn: {
    borderWidth: 1.5,
    borderColor: COLORS.error,
    borderRadius: RADIUS.sm,
    padding: SPACING.md,
    alignItems: 'center',
    marginBottom: SPACING.xl,
  },
  signOutBtnText: { fontSize: FONT.md, fontWeight: '600', color: COLORS.error },
});
