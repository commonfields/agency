import { Schema } from "effect";
import { AgentImage, HarnessSelection } from "@openrecord/contracts";
export const Credential = Schema.Struct({
  deviceId: Schema.optional(Schema.UUID),
  server: Schema.String,
  token: Schema.String.pipe(Schema.pattern(/^[A-Za-z0-9_-]{20,200}$/)),
});
export type Credential = typeof Credential.Type;
export const Business = Schema.Struct({ id: Schema.UUID, name: Schema.String });
export type Business = typeof Business.Type;
export const Businesses = Schema.Struct({ businesses: Schema.Array(Business) });
export const Chat = Schema.Struct({
  id: Schema.UUID,
  businessId: Schema.NullOr(Schema.UUID),
  title: Schema.NullOr(Schema.String),
});
export type Chat = typeof Chat.Type;
export const Chats = Schema.Struct({ conversations: Schema.Array(Chat) });
const Citation = Schema.Struct({
  kind: Schema.String,
  id: Schema.String,
  text: Schema.String,
});
const Attachment = Schema.Struct({
  name: Schema.String,
  type: Schema.String,
  text: Schema.String,
  image: Schema.optional(AgentImage),
});
export const Message = Schema.Struct({
  role: Schema.Literal("user", "agent"),
  text: Schema.String,
  citations: Schema.optional(Schema.Array(Citation)),
  attachments: Schema.optional(Schema.Array(Attachment)),
  decisions: Schema.optional(
    Schema.Array(Schema.Struct({ type: Schema.String, id: Schema.UUID })),
  ),
  inference: Schema.optional(
    Schema.Struct({
      provider: Schema.String,
      requestedModel: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
});
export type Message = typeof Message.Type;
export const Conversation = Schema.Struct({
  id: Schema.UUID,
  revision: Schema.NonNegativeInt,
  messages: Schema.Array(Message),
});
export type Conversation = typeof Conversation.Type;
export const ConversationResult = Schema.Struct({
  conversation: Schema.NullOr(Conversation),
});
export const RequestJob = Schema.Struct({
  request_id: Schema.UUID,
  conversation_id: Schema.UUID,
  status: Schema.Literal(
    "QUEUED",
    "RUNNING",
    "COMPLETED",
    "FAILED",
    "CANCELLED",
    "INTERRUPTED",
  ),
  failure_reason: Schema.NullOr(Schema.String),
});
export type RequestJob = typeof RequestJob.Type;
export const Permission = Schema.Struct({
  mode: Schema.Literal("READ_ONLY", "ASSISTED"),
  effectiveMode: Schema.Literal("READ_ONLY", "ASSISTED"),
});
export const Queue = Schema.Struct({
  held: Schema.Boolean,
  items: Schema.Array(Schema.Struct({ id: Schema.UUID, text: Schema.String })),
});
export type Queue = typeof Queue.Type;
export const Task = Schema.Struct({
  id: Schema.UUID,
  title: Schema.String,
  prompt: Schema.String,
  enabled: Schema.Boolean,
  remainingRuns: Schema.Int,
  nextRunAt: Schema.String,
  mode: Schema.Literal("READ_ONLY", "ASSISTED"),
  schedule: Schema.Unknown,
  runs: Schema.NullOr(Schema.Array(Schema.Unknown)),
});
export type Task = typeof Task.Type;
export const Tasks = Schema.Struct({ tasks: Schema.Array(Task) });
export const NativeSession = Schema.Struct({
  connected: Schema.Literal(true),
  token: Schema.String.pipe(Schema.pattern(/^[A-Za-z0-9_-]{20,200}$/)),
  deviceId: Schema.UUID,
});
export const Invitation = Schema.Struct({
  accountName: Schema.String,
  expiresAt: Schema.String,
});
export const Device = Schema.Struct({
  id: Schema.UUID,
  label: Schema.String,
  active: Schema.Boolean,
});
export const Devices = Schema.Struct({ devices: Schema.Array(Device) });
export const Selection = HarnessSelection;
export type Selection = typeof Selection.Type;
/** Parse once at the API boundary; unrecognized server fields are ignored. */
export const parse = <A, I>(schema: Schema.Schema<A, I>, value: unknown): A =>
  Schema.decodeUnknownSync(schema)(value);

export const ActiveRequest = Schema.Struct({
  request: Schema.NullOr(
    Schema.Struct({
      request_id: Schema.UUID,
      status: Schema.String,
      message: Schema.String,
    }),
  ),
});
export const Catalog = Schema.Struct({
  hosted: Schema.NullOr(
    Schema.Struct({ provider: Schema.String, model: Schema.String }),
  ),
  instances: Schema.Array(
    Schema.Struct({
      id: Schema.UUID,
      name: Schema.String,
      enabled: Schema.Boolean,
      installed: Schema.Boolean,
      auth: Schema.String,
      state: Schema.String,
      models: Schema.Array(
        Schema.Struct({ id: Schema.String, name: Schema.String }),
      ),
      disabledModels: Schema.optional(Schema.Array(Schema.String)),
    }),
  ),
});
export const Usage = Schema.Struct({
  days: Schema.Number,
  note: Schema.String,
  agent: Schema.Struct({
    turns: Schema.Number,
    totalTokens: Schema.NullOr(Schema.Number),
    estimatedUsd: Schema.NullOr(Schema.Number),
    unpricedTurns: Schema.Number,
  }),
  research: Schema.Struct({ calls: Schema.Number, chargedUsd: Schema.Number }),
  byModel: Schema.Array(
    Schema.Struct({
      provider: Schema.String,
      model: Schema.String,
      turns: Schema.Number,
      estimatedUsd: Schema.NullOr(Schema.Number),
      priced: Schema.Boolean,
    }),
  ),
});
export const McpConnections = Schema.Struct({
  connections: Schema.Array(
    Schema.Struct({
      id: Schema.UUID,
      label: Schema.String,
      url: Schema.String,
      active: Schema.Boolean,
    }),
  ),
});

export const McpConnected = Schema.Struct({
  id: Schema.UUID,
  tools: Schema.NonNegativeInt,
  readOnlyTools: Schema.NonNegativeInt,
  catalogTruncated: Schema.Boolean,
});
