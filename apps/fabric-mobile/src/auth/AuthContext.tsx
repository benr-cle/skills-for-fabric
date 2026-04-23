import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import * as AuthSession from 'expo-auth-session';
import * as SecureStore from 'expo-secure-store';
import * as WebBrowser from 'expo-web-browser';
import { AuthState, StoredTokens } from '../types';
import { FABRIC_SCOPE, SECURE_STORE_KEYS } from '../constants';

WebBrowser.maybeCompleteAuthSession();

const CLIENT_ID = process.env.EXPO_PUBLIC_AZURE_CLIENT_ID ?? '';
const TENANT_ID = process.env.EXPO_PUBLIC_AZURE_TENANT_ID ?? '';

const discovery = {
  authorizationEndpoint: `https://login.microsoftonline.com/${TENANT_ID}/oauth2/v2.0/authorize`,
  tokenEndpoint: `https://login.microsoftonline.com/${TENANT_ID}/oauth2/v2.0/token`,
  revocationEndpoint: `https://login.microsoftonline.com/${TENANT_ID}/oauth2/v2.0/logout`,
};

const REDIRECT_URI = AuthSession.makeRedirectUri({ scheme: 'fabricops', path: 'auth' });

const AuthContext = createContext<AuthState | null>(null);

function decodeJwtPayload(token: string): Record<string, unknown> {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return {};
    const payload = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = payload + '='.repeat((4 - (payload.length % 4)) % 4);
    return JSON.parse(atob(padded));
  } catch {
    return {};
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [tokens, setTokens] = useState<StoredTokens | null>(null);
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  const [request, response, promptAsync] = AuthSession.useAuthRequest(
    {
      clientId: CLIENT_ID,
      scopes: [FABRIC_SCOPE, 'offline_access', 'openid', 'profile', 'email'],
      redirectUri: REDIRECT_URI,
      responseType: AuthSession.ResponseType.Code,
      usePKCE: true,
    },
    discovery
  );

  useEffect(() => {
    loadStoredTokens();
  }, []);

  useEffect(() => {
    if (response?.type === 'success' && response.params.code && request?.codeVerifier) {
      exchangeCode(response.params.code, request.codeVerifier);
    }
  }, [response]);

  async function loadStoredTokens() {
    try {
      const [stored, email] = await Promise.all([
        SecureStore.getItemAsync(SECURE_STORE_KEYS.accessToken),
        SecureStore.getItemAsync('user_email'),
      ]);
      if (stored) {
        const parsed: StoredTokens = JSON.parse(stored);
        if (parsed.expiresAt > Date.now() + 60_000) {
          setTokens(parsed);
          setUserEmail(email);
        } else if (parsed.refreshToken) {
          await refreshTokens(parsed.refreshToken);
        }
      }
    } catch {
      // Stored tokens unreadable — require re-login
    } finally {
      setIsLoading(false);
    }
  }

  async function exchangeCode(code: string, codeVerifier: string) {
    setIsLoading(true);
    try {
      const result = await AuthSession.exchangeCodeAsync(
        { clientId: CLIENT_ID, redirectUri: REDIRECT_URI, code, extraParams: { code_verifier: codeVerifier } },
        discovery
      );
      await persistTokens(result);
    } catch (err) {
      console.error('Token exchange failed:', err);
    } finally {
      setIsLoading(false);
    }
  }

  async function refreshTokens(refreshToken: string): Promise<void> {
    const result = await AuthSession.refreshAsync(
      { clientId: CLIENT_ID, refreshToken },
      discovery
    );
    await persistTokens(result);
  }

  async function persistTokens(result: AuthSession.TokenResponse) {
    const stored: StoredTokens = {
      accessToken: result.accessToken,
      refreshToken: result.refreshToken,
      expiresAt: Date.now() + (result.expiresIn ?? 3600) * 1000,
    };
    setTokens(stored);
    const payload = decodeJwtPayload(result.accessToken);
    const email = (payload.preferred_username ?? payload.email ?? null) as string | null;
    setUserEmail(email);
    await Promise.all([
      SecureStore.setItemAsync(SECURE_STORE_KEYS.accessToken, JSON.stringify(stored)),
      email ? SecureStore.setItemAsync('user_email', email) : Promise.resolve(),
    ]);
  }

  const signIn = useCallback(async () => {
    await promptAsync();
  }, [promptAsync]);

  const signOut = useCallback(async () => {
    setTokens(null);
    setUserEmail(null);
    await Promise.all([
      SecureStore.deleteItemAsync(SECURE_STORE_KEYS.accessToken),
      SecureStore.deleteItemAsync('user_email'),
    ]);
  }, []);

  const getValidToken = useCallback(async (): Promise<string> => {
    if (!tokens) throw new Error('Not authenticated');
    if (tokens.expiresAt > Date.now() + 60_000) return tokens.accessToken;
    if (!tokens.refreshToken) throw new Error('Session expired — please sign in again');
    await refreshTokens(tokens.refreshToken);
    // After refresh, tokens state is updated; return the new value via re-read
    const stored = await SecureStore.getItemAsync(SECURE_STORE_KEYS.accessToken);
    if (!stored) throw new Error('Token refresh failed');
    const parsed: StoredTokens = JSON.parse(stored);
    setTokens(parsed);
    return parsed.accessToken;
  }, [tokens]);

  return (
    <AuthContext.Provider
      value={{
        isAuthenticated: !!tokens && tokens.expiresAt > Date.now(),
        isLoading: isLoading || !request,
        tokens,
        userEmail,
        signIn,
        signOut,
        getValidToken,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
