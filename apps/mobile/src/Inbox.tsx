import { useCallback } from "react";
import { ActivityIndicator, ScrollView } from "react-native";
import { Schema } from "effect";
import { Api } from "./api";
import { Business } from "./contracts";
import { useResource } from "./resource";
import { Box, Button, ErrorNote, Txt, styles } from "./ui";
const Item = Schema.Struct({
  type: Schema.String,
  business: Business,
  createdAt: Schema.String,
  conversationId: Schema.optional(Schema.UUID),
  agent: Schema.optional(
    Schema.Struct({
      text: Schema.String,
      session: Schema.NullOr(Schema.String),
    }),
  ),
});
const Inbox = Schema.Struct({ items: Schema.Array(Item) });
export function InboxScreen({
  api,
  business,
  active,
  onOpen,
}: {
  api: Api;
  business: string | null;
  active: boolean;
  onOpen: (id: string, business: string) => void;
}) {
  const load = useCallback(
    (signal: AbortSignal) => api.request("/api/decisions", Inbox, { signal }),
    [api],
  );
  const { state, refresh } = useResource(load, active ? 10000 : 0);
  return (
    <ScrollView contentContainerStyle={styles.page}>
      <Txt large>Needs you</Txt>
      <Txt muted>
        Review the agent’s request in its conversation. Publishing and other
        external approvals are reviewed on your Mac, where their full evidence
        and exact changes are shown.
      </Txt>
      {state.kind === "loading" ? (
        <ActivityIndicator />
      ) : state.kind === "error" ? (
        <ErrorNote message={state.message} />
      ) : (
        <>
          <ErrorNote message={state.stale} />
          {state.value.items
            .filter((i) => business === null || i.business.id === business)
            .map((item, index) => (
              <Box key={`${item.type}-${index}`}>
                <Txt>
                  {item.agent?.session ??
                    item.type.toLowerCase().replaceAll("_", " ")}
                </Txt>
                <Txt muted>
                  {item.business.name} ·{" "}
                  {new Date(item.createdAt).toLocaleDateString()}
                </Txt>
                {item.agent && <Txt>{item.agent.text.slice(0, 1200)}</Txt>}
                {item.conversationId && (
                  <Button
                    secondary
                    title="Open conversation"
                    onPress={() => {
                      if (item.conversationId)
                        onOpen(item.conversationId, item.business.id);
                    }}
                  />
                )}
              </Box>
            ))}
          {!state.value.items.some(
            (i) => business === null || i.business.id === business,
          ) && (
            <Box>
              <Txt>Nothing is waiting for review.</Txt>
            </Box>
          )}
        </>
      )}
      <Button secondary title="Refresh inbox" onPress={refresh} />
    </ScrollView>
  );
}
