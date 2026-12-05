import React from "react";
import { Pressable, Text, View } from "react-native";
import Feather from "@expo/vector-icons/Feather";

import { useTheme } from "../../hooks/useTheme";
import { uploadFailureText, type UploadResult } from "../../services/imageUploadQueue";

interface UploadQueueCardProps {
  styles: any;
  pending: { watermarkId: string } | null;
  result: UploadResult | null;
  onRetry: () => void;
  onStop: () => void;
  onDismiss: () => void;
}

// Shows a protected photo whose record is waiting to upload, or why the last upload didn't finish.
export default function UploadQueueCard({ styles, pending, result, onRetry, onStop, onDismiss }: UploadQueueCardProps) {
  const { colors } = useTheme();

  if (pending) {
    return (
      <View style={[styles.card, { borderColor: `${colors.warning}8F`, gap: 8 }]}>
        <View style={styles.statusHeader}>
          <Feather name="upload-cloud" size={18} color={colors.warning} />
          <Text style={[styles.statusTitle, { color: colors.warning }]}>Waiting to upload</Text>
        </View>
        <Text style={styles.resultLine}>
          Your last protected photo will upload by itself when you're online, even with the app closed. Protect is
          paused until then.
        </Text>
        <View style={{ flexDirection: "row", gap: 10, flexWrap: "wrap" }}>
          <Pressable style={({ pressed }) => [styles.outlineButton, pressed && styles.pressedButton]} onPress={onRetry}>
            <Feather name="refresh-cw" size={14} color={colors.accent} />
            <Text style={styles.outlineButtonText}>Try now</Text>
          </Pressable>
          <Pressable
            style={({ pressed }) => [styles.outlineButton, { borderColor: `${colors.danger}9A` }, pressed && styles.pressedButton]}
            onPress={onStop}
          >
            <Feather name="x" size={14} color={colors.danger} />
            <Text style={[styles.outlineButtonText, { color: colors.danger }]}>Stop trying</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  if (result && result.state !== "uploaded") {
    return (
      <View style={[styles.card, { borderColor: `${colors.danger}8F`, gap: 8 }]}>
        <View style={styles.statusHeader}>
          <Feather name="alert-circle" size={18} color={colors.danger} />
          <Text style={[styles.statusTitle, { color: colors.danger }]}>Upload didn't finish</Text>
        </View>
        <Text style={styles.resultLine}>
          {uploadFailureText(result.reason)} That photo can still be checked for edits, but not for who protected it.
        </Text>
        <Pressable style={({ pressed }) => [styles.outlineButton, pressed && styles.pressedButton]} onPress={onDismiss}>
          <Text style={styles.outlineButtonText}>Dismiss</Text>
        </Pressable>
      </View>
    );
  }

  return null;
}
