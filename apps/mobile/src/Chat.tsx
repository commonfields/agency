import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  Share,
  View,
} from "react-native";
import { Schema } from "effect";
import * as Crypto from "expo-crypto";
import { Api, Ack, agentBase } from "./api";
import {
  ActiveRequest,
  Chats,
  ConversationResult,
  Permission,
  type Chat,
  type Conversation,
  type Selection,
} from "./contracts";
import { useResource, messageOf } from "./resource";
import { Box, Button, ErrorNote, Field, Txt, styles, usePalette } from "./ui";
import { MessageView } from "./markdown";
export type ModelChoice =
  | { kind: "hosted"; label: string }
  | { kind: "subscription"; label: string; selection: Selection };
export const choiceKey = (c: ModelChoice) =>
  c.kind === "hosted"
    ? "hosted"
    : `${c.selection.instanceId}:${c.selection.model}`;
export const selectionOf = (c: ModelChoice | null) =>
  c?.kind === "subscription" ? c.selection : undefined;
export type ChatTarget = {
  id: string;
  business: string | null;
  fresh: boolean;
  draft?: string;
};
export function ChatList({
  api,
  business,
  onOpen,
  onNew,
}: {
  api: Api;
  business: string | null;
  onOpen: (c: Chat) => void;
  onNew: () => void;
}) {
  const t = usePalette();
  const load = useCallback(
    (signal: AbortSignal) =>
      api.request("/api/agent/conversations", Chats, { signal }),
    [api],
  );
  const { state, refresh } = useResource(load, 10000);
  return (
    <View style={styles.grow}>
      <View style={[styles.row, styles.page]}>
        <View style={styles.grow}>
          <Txt large>Recent chats</Txt>
        </View>
        <Button title="New chat" onPress={onNew} />
      </View>
      {state.kind === "loading" ? (
        <ActivityIndicator />
      ) : state.kind === "error" ? (
        <View style={styles.page}>
          <ErrorNote message={state.message} />
          <Button secondary title="Try again" onPress={refresh} />
        </View>
      ) : (
        <FlatList
          data={state.value.conversations.filter(
            (c) => c.businessId === business,
          )}
          refreshing={state.refreshing}
          onRefresh={refresh}
          keyExtractor={(c) => c.id}
          contentContainerStyle={styles.page}
          ListHeaderComponent={<ErrorNote message={state.stale} />}
          ListEmptyComponent={
            <Box>
              <Txt>No recent chats for this business.</Txt>
              <Txt muted>
                Start a conversation about the work you want the agent to do.
              </Txt>
            </Box>
          }
          renderItem={({ item }) => (
            <View
              style={{
                borderBottomWidth: 1,
                borderBottomColor: t.line,
                paddingVertical: 5,
              }}
            >
              <Button
                secondary
                title={item.title ?? "Conversation"}
                onPress={() => onOpen(item)}
              />
            </View>
          )}
        />
      )}
    </View>
  );
}
const NewConversation = Schema.Struct({
  conversation: Schema.Struct({
    id: Schema.UUID,
    revision: Schema.NonNegativeInt,
    messages: Schema.Array(Schema.Unknown),
  }),
});
const Sent = Schema.Struct({
  requestId: Schema.UUID,
  status: Schema.String,
  conversationId: Schema.UUID,
});
const ShareLink = Schema.Struct({
  path: Schema.String.pipe(Schema.pattern(/^\/shared\/orc_[A-Za-z0-9_-]+$/)),
});
export type Pending = {
  requestId: string;
  message: string;
  conversationId: string;
  revision: number;
  selection?: Selection | undefined;
};
export function ConversationScreen({
  api,
  target,
  models,
  selected,
  onModel,
  onBack,
  active,
  drafts,
}: {
  api: Api;
  target: ChatTarget;
  models: readonly ModelChoice[];
  selected: ModelChoice | null;
  onModel: (value: ModelChoice) => void;
  onBack: () => void;
  active: boolean;
  drafts: Map<string, { text: string; pending: Pending | null }>;
}) {
  const t = usePalette();
  const [draft, setDraft] = useState(drafts.get(target.id)?.text ?? target.draft ?? "");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [modelPicker, setModelPicker] = useState(false);
  const [more, setMore] = useState(false);
  const pending = useRef<Pending | null>(drafts.get(target.id)?.pending ?? null);
  const created = useRef(!target.fresh);
  const list = useRef<FlatList<Conversation["messages"][number]>>(null);
  const follow = useRef(true);
  const base = agentBase(target.business);
  const load = useCallback(
    async (signal: AbortSignal) => {
      if (!created.current) {
        await api.request(`${base}/conversation`, NewConversation, {
          method: "POST",
          body: { conversationId: target.id },
          signal,
        });
        created.current = true;
      }
      const [result, work, mode] = await Promise.all([
        api.request(
          `${base}/conversation?conversationId=${target.id}`,
          ConversationResult,
          { signal },
        ),
        api.request(
          `/api/agent/requests?conversationId=${target.id}`,
          ActiveRequest,
          { signal },
        ),
        api.request(
          `/api/agent/conversations/${target.id}/permissions`,
          Permission,
          { signal },
        ),
      ]);
      if (!result.conversation)
        throw Error("This conversation is no longer available.");
      return {
        conversation: result.conversation,
        request: work.request,
        mode: mode.effectiveMode,
      };
    },
    [api, base, target.id],
  );
  const { state, refresh } = useResource(load, active ? 2000 : 0);
  const data = state.kind === "ready" ? state.value : null;
  const working =
    data?.request?.status === "RUNNING" || data?.request?.status === "QUEUED";
  const modelReady =
    selected !== null &&
    models.some((m) => choiceKey(m) === choiceKey(selected));
  const send = async () => {
    if (!data || sending || working || !modelReady || !draft.trim()) return;
    setSending(true);
    setError(null);
    if (!pending.current)
      pending.current = {
        requestId: Crypto.randomUUID(),
        message: draft.trim(),
        conversationId: target.id,
        revision: data.conversation.revision,
        selection: selectionOf(selected),
      };
    drafts.set(target.id,{text:draft,pending:pending.current});
    const body = pending.current;
    try {
      await api.request(`${base}/requests`, Sent, { method: "POST", body });
      pending.current = null;
      drafts.delete(target.id);
      setDraft("");
      follow.current = true;
      refresh();
    } catch (e) {
      setError(
        `${messageOf(e)} The message is kept. Retry sends the same request ID.`,
      );
    } finally {
      setSending(false);
    }
  };
  const cancel = async () => {
    if (!data?.request) return;
    setSending(true);
    setError(null);
    try {
      await api.request(
        `/api/agent/requests/${data.request.request_id}/cancel`,
        Ack,
        { method: "POST", body: {} },
      );
      refresh();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setSending(false);
    }
  };
  const permissions = async () => {
    if (!data || working || sending) return;
    setSending(true);
    setError(null);
    try {
      await api.request(
        `/api/agent/conversations/${target.id}/permissions`,
        Permission,
        {
          method: "PUT",
          body: { mode: data.mode === "READ_ONLY" ? "ASSISTED" : "READ_ONLY" },
        },
      );
      setMore(false);
      refresh();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setSending(false);
    }
  };
  const share = () => {
    if (!target.business) return;
    Alert.alert(
      "Share this conversation?",
      "Anyone with the link can read this chat and future messages for 14 days. Attachment contents, private tool details and reasoning are excluded. You can revoke the link on your Mac.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Create link",
          onPress: () => {
            void (async () => {
              setSending(true);
              setError(null);
              try {
                const result = await api.request(
                  `${base}/conversations/${target.id}/shares`,
                  ShareLink,
                  { method: "POST", body: { days: 14 } },
                );
                await Share.share({
                  message: new URL(
                    result.path,
                    api.credential.server,
                  ).toString(),
                });
              } catch (e) {
                setError(messageOf(e));
              } finally {
                setSending(false);
              }
            })();
          },
        },
      ],
    );
  };
  useEffect(() => { drafts.set(target.id, { text: draft, pending: pending.current }); }, [draft, sending, drafts, target.id]);
  return (
    <KeyboardAvoidingView
      style={styles.grow}
      {...(Platform.OS === "ios"
        ? { behavior: "padding" satisfies "padding" }
        : {})}
    >
      <View
        style={[
          styles.row,
          {
            paddingHorizontal: 16,
            paddingVertical: 10,
            borderBottomWidth: 1,
            borderBottomColor: t.line,
          },
        ]}
      >
        <Button secondary title="Chats" onPress={onBack} />
        <View style={styles.grow}>
          <Txt>{data?.mode === "READ_ONLY" ? "Read only" : "Conversation"}</Txt>
          <Txt muted>
            {working
              ? data?.request?.status === "QUEUED"
                ? "Queued on server"
                : "Agent is working"
              : (selected?.label ?? "Choose a model")}
          </Txt>
        </View>
        <Button secondary title="Options" onPress={() => setMore(true)} />
      </View>
      {state.kind === "loading" ? (
        <ActivityIndicator style={{ margin: 24 }} />
      ) : state.kind === "error" ? (
        <View style={styles.page}>
          <ErrorNote message={state.message} />
          <Button secondary title="Try again" onPress={refresh} />
        </View>
      ) : (
        <FlatList
          ref={list}
          style={styles.grow}
          data={state.value.conversation.messages}
          keyExtractor={(_, index) => String(index)}
          contentContainerStyle={styles.page}
          onScroll={(e) => {
            const p = e.nativeEvent;
            follow.current =
              p.contentSize.height -
                p.layoutMeasurement.height -
                p.contentOffset.y <
              100;
          }}
          scrollEventThrottle={100}
          onContentSizeChange={() => {
            if (follow.current) list.current?.scrollToEnd({ animated: false });
          }}
          ListEmptyComponent={
            <Txt muted>
              Tell the agent what you want to achieve for this business.
            </Txt>
          }
          ListHeaderComponent={<ErrorNote message={state.stale} />}
          ListFooterComponent={
            working ? (
              <Box>
                <Txt>The agent is working on the server.</Txt>
                <Txt muted>{state.value.request?.message}</Txt>
              </Box>
            ) : (
              <></>
            )
          }
          renderItem={({ item }) => <MessageView message={item} />}
        />
      )}
      <View
        style={{
          padding: 12,
          gap: 10,
          borderTopWidth: 1,
          borderTopColor: t.line,
          backgroundColor: t.canvas,
        }}
      >
        <ErrorNote message={error} />
        <Field
          label="Message"
          multiline
          value={draft}
          maxLength={4000}
          editable={!sending && pending.current === null}
          onChangeText={setDraft}
          style={{ maxHeight: 160, minHeight: 70 }}
          placeholder="What should we work on?"
        />
        <View style={styles.row}>
          <View style={styles.grow}>
            <Button
              secondary
              title={selected?.label ?? "Choose model"}
              disabled={working || sending || pending.current !== null}
              onPress={() => setModelPicker(true)}
            />
          </View>
          {working ? (
            <Button
              title="Stop"
              busy={sending}
              onPress={() => {
                void cancel();
              }}
            />
          ) : (
            <Button
              title={pending.current ? "Retry safely" : "Send"}
              busy={sending}
              disabled={!data || !modelReady || !draft.trim()}
              onPress={() => {
                void send();
              }}
            />
          )}
        </View>
        {!modelReady && (
          <Txt muted>
            Choose an available model. Connect subscriptions on your Mac if none
            are listed.
          </Txt>
        )}
      </View>
      <Modal
        visible={modelPicker}
        animationType="none"
        presentationStyle="pageSheet"
        onRequestClose={() => setModelPicker(false)}
      >
        <ScrollView
          contentContainerStyle={styles.page}
          style={{ backgroundColor: t.canvas }}
        >
          <Txt large>Choose model</Txt>
          {models.map((m) => (
            <Button
              key={choiceKey(m)}
              secondary
              title={m.label}
              onPress={() => {
                onModel(m);
                setModelPicker(false);
              }}
            />
          ))}
          <Button title="Close" onPress={() => setModelPicker(false)} />
        </ScrollView>
      </Modal>
      <Modal
        visible={more}
        animationType="none"
        presentationStyle="pageSheet"
        onRequestClose={() => setMore(false)}
      >
        <ScrollView
          contentContainerStyle={styles.page}
          style={{ backgroundColor: t.canvas }}
        >
          <Txt large>Conversation</Txt>
          <Txt muted>
            Read only allows research and saved observations. Assisted also
            allows drafts and proposals. External changes always need approval.
          </Txt>
          <Button
            title={
              data?.mode === "READ_ONLY"
                ? "Switch to Assisted"
                : "Switch to Read only"
            }
            busy={sending}
            disabled={!data || working}
            onPress={() => {
              void permissions();
            }}
          />
          {target.business && (
            <Button
              secondary
              title="Share live conversation"
              disabled={sending}
              onPress={share}
            />
          )}
          <Button secondary title="Close" onPress={() => setMore(false)} />
        </ScrollView>
      </Modal>
    </KeyboardAvoidingView>
  );
}
