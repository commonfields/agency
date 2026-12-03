import { Schema } from "effect"
const text = (max: number) => Schema.String.pipe(Schema.minLength(1), Schema.maxLength(max))
export const Email = Schema.String.pipe(Schema.maxLength(254), Schema.pattern(/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,63}$/))
export const BrowseProspects = Schema.Struct({ listId: Schema.optional(Schema.UUID), offset: Schema.optional(Schema.Int.pipe(Schema.between(0,100000))) })
export const CreateList = Schema.Struct({ name: text(120) })
export const ImportProspects = Schema.Struct({ listId: Schema.UUID, observationId: Schema.UUID })
export const CreateMonitor = Schema.Struct({ listId: Schema.UUID, query: text(300) })
export const Contact = Schema.Struct({ prospectId: Schema.UUID, email: Email, state: Schema.Literal("RESEARCH_ONLY", "OPTED_IN", "SUPPRESSED"), note: text(1000), revision: Schema.Int.pipe(Schema.positive()) })
export const ProspectStage = Schema.Struct({ prospectId: Schema.UUID, revision: Schema.Int.pipe(Schema.positive()), stage: Schema.Literal("NEW", "RESEARCHING", "READY", "CONTACTED", "REPLIED", "WON", "LOST"), notes: Schema.String.pipe(Schema.maxLength(4000)) })
export const Sender = Schema.Struct({ sender: Email, postalAddress: text(1000) })
export const DraftEmail = Schema.Struct({ prospectId: Schema.UUID, subject: text(200).pipe(Schema.filter(s => !/[\r\n]/.test(s))), body: text(8000) })
export const Id = Schema.Struct({ id: Schema.UUID })
export const ToggleMonitor = Schema.Struct({ id: Schema.UUID, enabled: Schema.Boolean })
export const Place = Schema.Struct({ title: text(300), placeId: Schema.optional(Schema.String), cid: Schema.optional(Schema.Union(Schema.String, Schema.Number)),
 website: Schema.optional(Schema.String), phoneNumber: Schema.optional(Schema.String), address: Schema.optional(Schema.String),
 rating: Schema.optional(Schema.Number.pipe(Schema.finite(), Schema.between(0, 5))), ratingCount: Schema.optional(Schema.Int.pipe(Schema.nonNegative())) })
export const PlaceObservation = Schema.Struct({ operation: Schema.Literal("search"), answer: Schema.Struct({ places: Schema.Array(Schema.Unknown) }) })
