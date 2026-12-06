import { HarnessSelection } from "@openrecord/contracts"
import { Schema } from "effect"
import { TaskSchedule } from "./agent-schedules.js"

const text = (max: number) => Schema.Trim.pipe(Schema.minLength(1), Schema.maxLength(max))
export const WorkflowStep = Schema.Union(
  Schema.Struct({ kind: Schema.Literal("AGENT"), title: text(80), prompt: text(3000) }),
  Schema.Struct({ kind: Schema.Literal("APPROVAL"), title: text(80), message: text(1000) }),
)
export const WorkflowTrigger = Schema.Union(
  Schema.Struct({ kind: Schema.Literal("MANUAL", "WEBHOOK") }),
  Schema.Struct({ kind: Schema.Literal("SCHEDULE"), schedule: TaskSchedule }),
)
export const WorkflowDefinition = Schema.Struct({
  id: Schema.UUID, title: text(100),
  steps: Schema.Array(WorkflowStep).pipe(Schema.minItems(1), Schema.maxItems(12)),
  trigger: WorkflowTrigger,
  mode: Schema.Literal("READ_ONLY", "ASSISTED"),
  runs: Schema.Int.pipe(Schema.between(1, 100)),
  selection: Schema.optional(HarnessSelection),
})
export const WorkflowCommand = Schema.Union(
  Schema.Struct({ action: Schema.Literal("ENABLE"), enabled: Schema.Boolean }),
  Schema.Struct({ action: Schema.Literal("REMOVE", "ROTATE_HOOK") }),
  Schema.Struct({ action: Schema.Literal("START"), key: Schema.UUID }),
)
export const WorkflowRunCommand = Schema.Struct({
  action: Schema.Literal("APPROVE", "REJECT", "PAUSE", "RESUME", "CANCEL"),
  version: Schema.Int.pipe(Schema.positive()),
})
export interface WorkflowScope { readonly accountId: string; readonly userId: string; readonly businessId: string }
