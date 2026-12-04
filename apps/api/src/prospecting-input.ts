import { Schema } from "effect"
const text = (max: number) => Schema.String.pipe(Schema.minLength(1), Schema.maxLength(max))
export const EmailPattern = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,63}$/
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
export const FindProspects = Schema.Struct({ listId: Schema.UUID, category: text(60), city: text(80), country: Schema.optional(Schema.String.pipe(Schema.pattern(/^[A-Za-z]{2}$/))) })
export const CheckWebsites = Schema.Struct({ listId: Schema.UUID, limit: Schema.optional(Schema.Int.pipe(Schema.between(1, 40))) })
export const MapPlace = Schema.Struct({ osmId: text(60), name: text(300), kind: Schema.NullOr(Schema.String), address: Schema.NullOr(Schema.String), city: Schema.NullOr(Schema.String),
 phone: Schema.NullOr(Schema.String), website: Schema.NullOr(Schema.String), email: Schema.NullOr(Schema.String), socials: Schema.Array(Schema.Struct({ network: Schema.String, url: Schema.NullOr(Schema.String) })) })
export const MapObservation = Schema.Struct({ operation: Schema.Literal("places_search"), category: Schema.String, area: Schema.String, places: Schema.Array(Schema.Unknown) })
