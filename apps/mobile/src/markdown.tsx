import { Fragment, useState } from "react";
import { Alert, Linking, ScrollView, Text, View } from "react-native";
import { Txt, usePalette, Button } from "./ui";
import type { Message } from "./contracts";
/** Native text rendering; HTML and remote images are never evaluated or fetched. */
function Inline({ text }: { text: string }) {
  const t = usePalette();
  const pieces = text.split(
    /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\(https:\/\/[^\s)]+\))/g,
  );
  return (
    <Text selectable style={{ color: t.ink, fontSize: 16, lineHeight: 25 }}>
      {pieces.map((piece, i) => {
        const link = /^\[([^\]]+)\]\((https:\/\/[^\s)]+)\)$/.exec(piece);
        if (link) {
          const url = link[2]!;
          let destination: URL;
          try {
            destination = new URL(url);
            if (
              destination.protocol !== "https:" ||
              destination.username ||
              destination.password
            )
              return <Fragment key={i}>{piece}</Fragment>;
          } catch {
            return <Fragment key={i}>{piece}</Fragment>;
          }
          return (
            <Text
              key={i}
              accessibilityRole="link"
              style={{ textDecorationLine: "underline" }}
              onPress={() =>
                Alert.alert("Open source", destination.hostname, [
                  { text: "Cancel", style: "cancel" },
                  {
                    text: "Open",
                    onPress: () => {
                      void Linking.openURL(url).catch(() => undefined);
                    },
                  },
                ])
              }
            >
              {link[1]}
            </Text>
          );
        }
        if (piece.startsWith("**") && piece.endsWith("**"))
          return (
            <Text key={i} style={{ fontWeight: "600" }}>
              {piece.slice(2, -2)}
            </Text>
          );
        if (piece.startsWith("`") && piece.endsWith("`"))
          return (
            <Text
              key={i}
              style={{
                fontFamily: "monospace",
                fontSize: 14,
                backgroundColor: t.soft,
              }}
            >
              {piece.slice(1, -1)}
            </Text>
          );
        return <Fragment key={i}>{piece}</Fragment>;
      })}
    </Text>
  );
}
export function Markdown({ text }: { text: string }) {
  const t = usePalette();
  const sections = text.split(/(```[\s\S]*?(?:```|$))/g);
  return (
    <View style={{ gap: 11 }}>
      {sections.map((part, index) =>
        part.startsWith("```") ? (
          <ScrollView
            key={index}
            horizontal
            style={{ backgroundColor: t.soft, borderRadius: 8, padding: 12 }}
          >
            <Text
              selectable
              style={{
                fontFamily: "monospace",
                fontSize: 13,
                lineHeight: 20,
                color: t.ink,
              }}
            >
              {part.replace(/^```[^\n]*\n?/, "").replace(/```$/, "")}
            </Text>
          </ScrollView>
        ) : (
          <View key={index} style={{ gap: 8 }}>
            {part
              .split(/\n\s*\n/)
              .filter(Boolean)
              .map((paragraph, i) => {
                const heading = /^#{1,4}\s+(.+)/.exec(paragraph);
                return heading ? (
                  <Text
                    key={i}
                    accessibilityRole="header"
                    style={{
                      fontSize: 20,
                      lineHeight: 27,
                      fontWeight: "600",
                      color: t.ink,
                    }}
                  >
                    {heading[1]}
                  </Text>
                ) : (
                  <Inline key={i} text={paragraph.replace(/^[-*] /gm, "• ")} />
                );
              })}
          </View>
        ),
      )}
    </View>
  );
}
export function MessageView({ message }: { message: Message }) {
  const [sources, setSources] = useState(false);
  const t = usePalette();
  return (
    <View
      style={{
        gap: 10,
        padding: message.role === "user" ? 14 : 0,
        borderRadius: 12,
        backgroundColor: message.role === "user" ? t.soft : "transparent",
        marginBottom: 24,
      }}
    >
      <Txt muted>
        {message.role === "user" ? "You" : "OpenRecord"}
        {message.inference?.requestedModel
          ? ` · ${message.inference.requestedModel}`
          : ""}
      </Txt>
      <Markdown text={message.text} />
      {!!message.attachments?.length && (
        <Txt muted>{message.attachments.map((f) => f.name).join(", ")}</Txt>
      )}
      {!!message.citations?.length && (
        <>
          <Button
            secondary
            title={`Resources (${message.citations.length})`}
            onPress={() => setSources(!sources)}
          />
          {sources &&
            message.citations.map((c, i) => (
              <Txt key={i} muted>
                {c.text}
              </Txt>
            ))}
        </>
      )}
    </View>
  );
}
