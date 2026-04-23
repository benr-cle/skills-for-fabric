export const COLORS = {
  primary: '#0078D4',
  primaryDark: '#005A9E',
  primaryLight: '#E6F2FC',
  accent: '#00B294',
  background: '#F3F4F6',
  surface: '#FFFFFF',
  userBubble: '#0078D4',
  userBubbleText: '#FFFFFF',
  assistantBubble: '#FFFFFF',
  assistantBubbleText: '#1A1A1A',
  text: '#1A1A1A',
  textSecondary: '#6B7280',
  border: '#E5E7EB',
  error: '#DC2626',
  errorLight: '#FEE2E2',
  warning: '#D97706',
  success: '#059669',
  statusBar: '#005A9E',
};

export const SPACING = {
  xs: 4,
  sm: 8,
  md: 16,
  lg: 24,
  xl: 32,
};

export const FONT = {
  xs: 11,
  sm: 13,
  md: 15,
  lg: 17,
  xl: 20,
  xxl: 24,
};

export const RADIUS = {
  sm: 8,
  md: 12,
  lg: 20,
  full: 9999,
};

export const FABRIC_API_BASE = 'https://api.fabric.microsoft.com/v1';
export const LIVY_VERSION = '2023-12-01';
export const STORAGE_TOKEN_URL = 'https://storage.azure.com';
export const FABRIC_SCOPE = 'https://api.fabric.microsoft.com/user_impersonation';

export const CLAUDE_API_URL = 'https://api.anthropic.com/v1/messages';
export const CLAUDE_MODEL = 'claude-sonnet-4-6';
export const CLAUDE_MAX_TOKENS = 4096;

export const SECURE_STORE_KEYS = {
  accessToken: 'fabric_access_token',
  refreshToken: 'fabric_refresh_token',
  tokenExpiry: 'fabric_token_expiry',
  anthropicKey: 'anthropic_api_key',
};

export const WORKSPACE_NAME =
  process.env.EXPO_PUBLIC_FABRIC_WORKSPACE ?? 'Operations_Prod';

export const SUGGESTED_QUESTIONS = [
  'What is our current portfolio value by region?',
  'Show me the top 10 assets by value',
  'What are this month\'s KPI trends?',
  'Which assets have alerts or warnings?',
  'Show me sensor readings for tag FLOW_001 over the last 7 days',
  'What is the overall portfolio health score?',
];
