import React from 'react';
import {
  ActivityIndicator,
  Image,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '../auth/AuthContext';
import { COLORS, FONT, RADIUS, SPACING, WORKSPACE_NAME } from '../constants';

export default function LoginScreen() {
  const { signIn, isLoading } = useAuth();

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.logoSection}>
        {/* Microsoft Fabric wordmark placeholder — replace with actual asset */}
        <View style={styles.iconCircle}>
          <Text style={styles.iconText}>F</Text>
        </View>
        <Text style={styles.appName}>Fabric Operations</Text>
        <Text style={styles.workspace}>{WORKSPACE_NAME}</Text>
      </View>

      <View style={styles.card}>
        <Text style={styles.cardTitle}>Welcome</Text>
        <Text style={styles.cardBody}>
          Sign in with your Microsoft account to query lakehouses and chat with
          your operations data.
        </Text>

        <TouchableOpacity
          style={[styles.msButton, isLoading && styles.msButtonDisabled]}
          onPress={signIn}
          disabled={isLoading}
          activeOpacity={0.8}
        >
          {isLoading ? (
            <ActivityIndicator color={COLORS.primary} size="small" />
          ) : (
            <>
              <MicrosoftLogo />
              <Text style={styles.msButtonText}>Sign in with Microsoft</Text>
            </>
          )}
        </TouchableOpacity>
      </View>

      <Text style={styles.footer}>
        Your credentials are handled by Microsoft&apos;s identity platform.{'\n'}
        No passwords are stored on this device.
      </Text>
    </SafeAreaView>
  );
}

function MicrosoftLogo() {
  return (
    <View style={styles.msLogo}>
      <View style={[styles.msSquare, { backgroundColor: '#F25022' }]} />
      <View style={[styles.msSquare, { backgroundColor: '#7FBA00' }]} />
      <View style={[styles.msSquare, { backgroundColor: '#00A4EF' }]} />
      <View style={[styles.msSquare, { backgroundColor: '#FFB900' }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: COLORS.background,
    alignItems: 'center',
    justifyContent: 'center',
    padding: SPACING.xl,
  },
  logoSection: {
    alignItems: 'center',
    marginBottom: SPACING.xl * 1.5,
  },
  iconCircle: {
    width: 80,
    height: 80,
    borderRadius: 40,
    backgroundColor: COLORS.primary,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: SPACING.md,
    shadowColor: COLORS.primary,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 6,
  },
  iconText: {
    fontSize: 36,
    fontWeight: '700',
    color: '#FFFFFF',
    letterSpacing: 1,
  },
  appName: {
    fontSize: FONT.xxl,
    fontWeight: '700',
    color: COLORS.text,
    letterSpacing: 0.5,
  },
  workspace: {
    fontSize: FONT.sm,
    color: COLORS.textSecondary,
    marginTop: SPACING.xs,
    letterSpacing: 0.3,
  },
  card: {
    width: '100%',
    backgroundColor: COLORS.surface,
    borderRadius: RADIUS.lg,
    padding: SPACING.lg,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.08,
    shadowRadius: 12,
    elevation: 3,
  },
  cardTitle: {
    fontSize: FONT.xl,
    fontWeight: '600',
    color: COLORS.text,
    marginBottom: SPACING.sm,
  },
  cardBody: {
    fontSize: FONT.md,
    color: COLORS.textSecondary,
    lineHeight: 22,
    marginBottom: SPACING.lg,
  },
  msButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: COLORS.surface,
    borderWidth: 1.5,
    borderColor: COLORS.border,
    borderRadius: RADIUS.sm,
    paddingVertical: SPACING.md,
    paddingHorizontal: SPACING.lg,
    gap: SPACING.sm,
    minHeight: 50,
  },
  msButtonDisabled: {
    opacity: 0.6,
  },
  msButtonText: {
    fontSize: FONT.md,
    fontWeight: '600',
    color: COLORS.text,
  },
  msLogo: {
    width: 20,
    height: 20,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 2,
  },
  msSquare: {
    width: 9,
    height: 9,
  },
  footer: {
    marginTop: SPACING.xl,
    fontSize: FONT.xs,
    color: COLORS.textSecondary,
    textAlign: 'center',
    lineHeight: 18,
  },
});
