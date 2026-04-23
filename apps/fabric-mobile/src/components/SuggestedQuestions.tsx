import React from 'react';
import { ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { COLORS, FONT, RADIUS, SPACING, SUGGESTED_QUESTIONS } from '../constants';

interface Props {
  onSelect: (question: string) => void;
  disabled?: boolean;
}

export default function SuggestedQuestions({ onSelect, disabled }: Props) {
  return (
    <View style={styles.container}>
      <Text style={styles.label}>Suggested questions</Text>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.scroll}
      >
        {SUGGESTED_QUESTIONS.map((q) => (
          <TouchableOpacity
            key={q}
            style={[styles.chip, disabled && styles.chipDisabled]}
            onPress={() => !disabled && onSelect(q)}
            activeOpacity={0.7}
          >
            <Text style={[styles.chipText, disabled && styles.chipTextDisabled]} numberOfLines={2}>
              {q}
            </Text>
          </TouchableOpacity>
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    paddingVertical: SPACING.md,
  },
  label: {
    fontSize: FONT.xs,
    fontWeight: '600',
    color: COLORS.textSecondary,
    textTransform: 'uppercase',
    letterSpacing: 0.8,
    paddingHorizontal: SPACING.md,
    marginBottom: SPACING.sm,
  },
  scroll: {
    paddingHorizontal: SPACING.md,
    gap: SPACING.sm,
  },
  chip: {
    backgroundColor: COLORS.surface,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm,
    maxWidth: 220,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.04,
    shadowRadius: 2,
    elevation: 1,
  },
  chipDisabled: {
    opacity: 0.45,
  },
  chipText: {
    fontSize: FONT.sm,
    color: COLORS.primary,
    fontWeight: '500',
    lineHeight: 18,
  },
  chipTextDisabled: {
    color: COLORS.textSecondary,
  },
});
