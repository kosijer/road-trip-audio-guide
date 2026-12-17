import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useI18n } from '../hooks/useI18n';
import type { OrientResult, OrientSubject } from '../services/orient/types';
import { colors, radius, space, type } from '../theme';

type Props = {
  visible: boolean;
  busy: boolean;
  result: OrientResult | null;
  onClose: () => void;
  onConfirm: () => void;
  onSelectSubject: (subject: OrientSubject) => void;
};

export function WhereAmIModal({
  visible,
  busy,
  result,
  onClose,
  onConfirm,
  onSelectSubject,
}: Props) {
  const { t } = useI18n();
  const subject = result?.resolution.default;
  const narration = result?.narration?.trim() ?? '';
  const alternates = result?.resolution.alternates ?? [];

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('cancel')}
          style={StyleSheet.absoluteFill}
          onPress={onClose}
        />
        <View style={styles.card}>
          {busy && !subject?.title ? (
            <View style={styles.loading}>
              <ActivityIndicator color={colors.accent} />
              <Text style={styles.hint}>{t('orientBusy')}</Text>
            </View>
          ) : (
            <>
              <Text style={styles.title}>
                {subject?.title?.trim() || t('whereAmILink')}
              </Text>
              {busy ? (
                <ActivityIndicator
                  style={styles.inlineSpinner}
                  color={colors.accent}
                />
              ) : null}
              {narration ? (
                <Text style={styles.body}>{narration}</Text>
              ) : result?.message ? (
                <Text style={styles.hint}>{result.message}</Text>
              ) : null}
              {alternates.length > 0 ? (
                <>
                  <Text style={styles.chipHint}>{t('orientAlsoAbout')}</Text>
                  <ScrollView
                    style={styles.chipScroll}
                    contentContainerStyle={styles.chips}
                    keyboardShouldPersistTaps="handled"
                    nestedScrollEnabled>
                  {alternates.map(alt => (
                    <Pressable
                      key={`${alt.kind}:${alt.title}`}
                      accessibilityRole="button"
                      disabled={busy}
                      style={({ pressed }) => [
                        styles.chip,
                        pressed && styles.chipPressed,
                        busy && styles.chipDisabled,
                      ]}
                      onPress={() => onSelectSubject(alt)}>
                      <Text style={styles.chipText}>{alt.title}</Text>
                    </Pressable>
                  ))}
                  </ScrollView>
                </>
              ) : null}
              <View style={styles.actions}>
                <Pressable
                  accessibilityRole="button"
                  style={styles.closeBtn}
                  onPress={onClose}>
                  <Text style={styles.closeText}>{t('cancel')}</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  disabled={busy || !narration}
                  style={[
                    styles.gotItBtn,
                    (busy || !narration) && styles.gotItDisabled,
                  ]}
                  onPress={() => {
                    onConfirm();
                    onClose();
                  }}>
                  <Text style={styles.gotItText}>{t('orientGotIt')}</Text>
                </Pressable>
              </View>
            </>
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: colors.overlay,
    justifyContent: 'center',
    padding: space.lg,
  },
  card: {
    backgroundColor: colors.card,
    borderRadius: radius.lg,
    padding: space.lg,
    maxHeight: '80%',
  },
  loading: {
    alignItems: 'center',
    gap: space.md,
    paddingVertical: space.lg,
  },
  title: {
    ...type.title,
    color: colors.text,
    marginBottom: space.sm,
  },
  inlineSpinner: {
    marginBottom: space.sm,
  },
  body: {
    ...type.body,
    color: colors.muted,
    marginBottom: space.md,
  },
  hint: {
    ...type.caption,
    color: colors.dim,
    textAlign: 'center',
  },
  chipHint: {
    ...type.caption,
    color: colors.dim,
    marginBottom: space.xs,
  },
  chipScroll: {
    maxHeight: 120,
    marginBottom: space.md,
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: space.sm,
  },
  chip: {
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.accent,
    paddingHorizontal: space.md,
    paddingVertical: space.xs,
  },
  chipPressed: {
    backgroundColor: colors.ripple,
  },
  chipDisabled: {
    opacity: 0.5,
  },
  chipText: {
    ...type.caption,
    color: colors.accentSoft,
    fontWeight: '600',
  },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.md,
    marginTop: space.sm,
  },
  closeBtn: {
    paddingVertical: space.xs,
  },
  gotItBtn: {
    borderRadius: radius.md,
    backgroundColor: colors.go,
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
  },
  gotItDisabled: {
    opacity: 0.45,
  },
  gotItText: {
    ...type.button,
    color: colors.white,
    fontSize: 16,
  },
  closeText: {
    ...type.caption,
    color: colors.accent,
    fontWeight: '600',
  },
});