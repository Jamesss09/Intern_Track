import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Constants from 'expo-constants';

interface Props {
  children: ReactNode;
}

interface State {
  failed: boolean;
}

/**
 * Last-resort render safeguard.
 *
 * Operational errors are handled near their actions; this boundary exists for
 * unexpected render failures that would otherwise leave a pilot tester staring
 * at a blank screen. It deliberately sends nothing to a third party.
 */
export class AppErrorBoundary extends Component<Props, State> {
  state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Unhandled InternTrack render error', error, info.componentStack);
  }

  render() {
    if (!this.state.failed) return this.props.children;

    return (
      <View style={styles.screen}>
        <Text style={styles.title}>InternTrack hit an unexpected error</Text>
        <Text style={styles.body} accessibilityLiveRegion="polite">
          Your records are still saved on this device. Try reopening the screen. If the
          problem keeps happening, include the reference below when you report it.
        </Text>
        <Text selectable style={styles.reference}>
          Session reference: {Constants.sessionId.slice(0, 8)}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Try again"
          onPress={() => this.setState({ failed: false })}
          style={({ pressed }) => [styles.button, pressed && styles.pressed]}
        >
          <Text style={styles.buttonText}>Try again</Text>
        </Pressable>
      </View>
    );
  }
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    justifyContent: 'center',
    padding: 24,
    gap: 16,
    backgroundColor: '#F8F6FC',
  },
  title: { color: '#201832', fontSize: 22, fontWeight: '700' },
  body: { color: '#625A70', fontSize: 16, lineHeight: 24 },
  reference: { color: '#625A70', fontSize: 14 },
  button: {
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 12,
    backgroundColor: '#5A35A5',
  },
  pressed: { opacity: 0.8 },
  buttonText: { color: '#FFFFFF', fontSize: 16, fontWeight: '600' },
});
