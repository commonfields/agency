import { useCallback, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Modal,
  Pressable,
  ScrollView,
  Text,
  View,
} from "react-native";
import * as Crypto from "expo-crypto";
import { Api, Ack } from "./api";
import { Tasks as TaskList, type Selection } from "./contracts";
import { useResource, messageOf } from "./resource";
import { Box, Button, ErrorNote, Field, Txt, styles, usePalette } from "./ui";
export function TaskScreen({
  api,
  business,
  selection,
}: {
  api: Api;
  business: string | null;
  selection: Selection | undefined;
}) {
  const t = usePalette();
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(
    (signal: AbortSignal) =>
      business
        ? api.request(`/api/businesses/${business}/agent/schedules`, TaskList, {
            signal,
          })
        : Promise.resolve({ tasks: [] }),
    [api, business],
  );
  const { state, refresh } = useResource(load, 15000);
  const act = async (id: string, enabled: boolean | null) => {
    if (!business) return;
    setBusy(id);
    setError(null);
    try {
      await api.request(
        `/api/businesses/${business}/agent/schedules/${id}`,
        Ack,
        {
          method: enabled === null ? "DELETE" : "PATCH",
          ...(enabled === null ? {} : { body: { enabled } }),
        },
      );
      refresh();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <ScrollView
      contentContainerStyle={styles.page}
      style={{ backgroundColor: t.canvas }}
    >
      <View style={styles.row}>
        <View style={styles.grow}>
          <Txt large>Recurring tasks</Txt>
        </View>
        <Button
          title="New task"
          disabled={!business}
          onPress={() => setCreating(true)}
        />
      </View>
      <Txt muted>
        Run competitor watches, buying-signal research, or your own prompt at a
        chosen time. Each run creates a chat. Missed slots are skipped, stopped
        runs pause future work, and publishing still needs approval.
      </Txt>
      <ErrorNote message={error} />
      {!business ? (
        <Txt>Select a business above to manage its tasks.</Txt>
      ) : state.kind === "loading" ? (
        <ActivityIndicator />
      ) : state.kind === "error" ? (
        <>
          <ErrorNote message={state.message} />
          <Button secondary title="Try again" onPress={refresh} />
        </>
      ) : (
        <>
          <ErrorNote message={state.stale} />
          {!state.value.tasks.length && (
            <Box>
              <Txt>No recurring tasks yet.</Txt>
              <Txt muted>
                Create the first task with a prompt, timezone and number of
                runs.
              </Txt>
            </Box>
          )}
          {state.value.tasks.map((task) => (
            <Box key={task.id}>
              <Txt large>{task.title}</Txt>
              <Txt>{task.prompt}</Txt>
              <Txt muted>
                {task.enabled ? "Enabled" : "Paused"} ·{" "}
                {task.mode === "READ_ONLY" ? "Read only" : "Assisted"} ·{" "}
                {task.remainingRuns} runs left
              </Txt>
              <Txt muted>
                Next slot: {new Date(task.nextRunAt).toLocaleString()}
              </Txt>
              <View style={styles.row}>
                <Button
                  secondary
                  title={task.enabled ? "Pause" : "Resume"}
                  busy={busy === task.id}
                  disabled={!task.enabled && task.remainingRuns === 0}
                  onPress={() => {
                    void act(task.id, !task.enabled);
                  }}
                />
                <Button
                  secondary
                  title="Remove schedule"
                  disabled={busy !== null}
                  onPress={() =>
                    Alert.alert(
                      "Remove schedule?",
                      "Future runs stop. Existing chats and the audit history are kept. Stop any running turn from its chat.",
                      [
                        { text: "Keep", style: "cancel" },
                        {
                          text: "Remove",
                          style: "destructive",
                          onPress: () => {
                            void act(task.id, null);
                          },
                        },
                      ],
                    )
                  }
                />
              </View>
            </Box>
          ))}
        </>
      )}
      {business && creating && (
        <TaskForm
          api={api}
          business={business}
          selection={selection}
          onClose={() => setCreating(false)}
          onCreated={() => {
            setCreating(false);
            refresh();
          }}
        />
      )}
    </ScrollView>
  );
}
function TaskForm({
  api,
  business,
  selection,
  onClose,
  onCreated,
}: {
  api: Api;
  business: string;
  selection: Selection | undefined;
  onClose: () => void;
  onCreated: () => void;
}) {
  const t = usePalette();
  const id = useRef(Crypto.randomUUID());
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const [time, setTime] = useState("09:00");
  const [zone, setZone] = useState(
    () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
  );
  const [runs, setRuns] = useState("30");
  const [days, setDays] = useState([1, 2, 3, 4, 5]);
  const [assisted, setAssisted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const create = async () => {
    if (
      !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time) ||
      !/^\d{1,5}$/.test(runs) ||
      Number(runs) < 1 ||
      Number(runs) > 10000 ||
      !days.length
    ) {
      setError("Choose a valid time, at least one weekday, and 1–10,000 runs.");
      return;
    }
    try {
      new Intl.DateTimeFormat("en", { timeZone: zone });
    } catch {
      setError("Enter a valid IANA time zone, such as Asia/Makassar.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.request(`/api/businesses/${business}/agent/schedules`, Ack, {
        method: "POST",
        body: {
          id: id.current,
          title: title.trim(),
          prompt: prompt.trim(),
          schedule: { kind: "daily", time, timeZone: zone, weekdays: days },
          mode: assisted ? "ASSISTED" : "READ_ONLY",
          runs: Number(runs),
          ...(selection ? { selection } : {}),
        },
      });
      onCreated();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      visible
      animationType="none"
      presentationStyle="pageSheet"
      onRequestClose={() => {
        if (!busy) onClose();
      }}
    >
      <ScrollView
        keyboardShouldPersistTaps="handled"
        style={{ backgroundColor: t.canvas }}
        contentContainerStyle={styles.page}
      >
        <Txt large>New recurring task</Txt>
        <Field
          label="Task title"
          value={title}
          onChangeText={setTitle}
          maxLength={100}
        />
        <Field
          label="What should the agent do?"
          value={prompt}
          onChangeText={setPrompt}
          multiline
          maxLength={4000}
          style={{ minHeight: 120 }}
        />
        <Field
          label="Time (24-hour HH:MM)"
          value={time}
          onChangeText={setTime}
          maxLength={5}
        />
        <Field
          label="Time zone"
          value={zone}
          autoCapitalize="none"
          onChangeText={setZone}
        />
        <View style={styles.row}>
          {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map(
            (day, index) => (
              <Pressable
                key={day}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: days.includes(index) }}
                accessibilityLabel={day}
                onPress={() =>
                  setDays((previous) =>
                    previous.includes(index)
                      ? previous.filter((d) => d !== index)
                      : [...previous, index].sort(),
                  )
                }
                style={{
                  flex: 1,
                  minHeight: 44,
                  borderRadius: 7,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: days.includes(index) ? t.action : t.soft,
                }}
              >
                <Text
                  style={{
                    fontSize: 12,
                    color: days.includes(index) ? t.onAction : t.ink,
                  }}
                >
                  {day}
                </Text>
              </Pressable>
            ),
          )}
        </View>
        <Field
          label="Number of runs"
          value={runs}
          onChangeText={setRuns}
          keyboardType="number-pad"
        />
        <Button
          secondary
          title={
            assisted
              ? "Assisted: drafts and proposals allowed"
              : "Read only: research observations"
          }
          onPress={() => setAssisted(!assisted)}
        />
        <Txt muted>
          This uses the model selected in Chat. Provider fees and normal
          per-turn limits apply. No external change is approved by creating a
          schedule.
        </Txt>
        <ErrorNote message={error} />
        <Button
          title="Create recurring task"
          busy={busy}
          disabled={!title.trim() || !prompt.trim()}
          onPress={() => {
            void create();
          }}
        />
        <Button secondary title="Cancel" disabled={busy} onPress={onClose} />
      </ScrollView>
    </Modal>
  );
}
