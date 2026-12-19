import { Growth } from "@/lib/growth"
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react"
import { useNavigate, useParams } from "react-router"
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  CalendarClockIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CircleDashedIcon,
  FileTextIcon,
  MessageSquareQuoteIcon,
} from "lucide-react"
import { toast } from "sonner"
import { Skeleton } from "@/components/ui/skeleton"
import { useChrome } from "@/components/app-shell"
import { ChatMarkdown } from "@/components/chat-markdown"
import { ProviderLogo, modelBrand, providerBrand } from "@/components/provider-logo"
import { NavInboxIcon } from "@/components/desktop-icons"
import { ApiError, DECISIONS_CHANGED, Decisions, Providers, api, notifyDecisionsChanged } from "@/lib/api"
import { approveCall, blocked, declineCall, doneMessage, feedbackCall, parseDecisions, refusal, workRequest, type Decision, type Section } from "@/lib/decisions"
import { askAgentPath } from "@/lib/nav"
import { errorMessage, relativeTime } from "@/lib/format"
import { useApi } from "@/lib/use-api"
import { useWorkspace } from "@/lib/workspace"
import { cn } from "@/lib/utils"

/** The column's width, as on the desktop. */
const WIDTH = 720

/** One business's decisions. */
export function BusinessInboxPage() {
  const { id = "" } = useParams()
  return <ApprovalsPage key={id} businessId={id} />
}

/**
 * The Inbox: the decision in front as a card on a stack, the ones behind it as
 * rows, and the approved work under way. The same layout and words as the
 * desktop Inbox (`apps/desktop/src/ui/inbox.rs`).
 */
export function ApprovalsPage({ businessId }: { businessId?: string } = {}) {
  const { setWorkspace } = useChrome()
  useEffect(() => { setWorkspace(true); return () => setWorkspace(false) }, [setWorkspace])
  const decisions = useApi("decisions", () => Decisions.list())
  const { reload } = decisions
  useEffect(() => {
    const onChange = () => { void reload() }
    window.addEventListener(DECISIONS_CHANGED, onChange)
    return () => window.removeEventListener(DECISIONS_CHANGED, onChange)
  }, [reload])
  const items = useMemo(
    () => parseDecisions(decisions.data?.items ?? []).filter((d) => !businessId || d.businessId === businessId),
    [decisions.data, businessId],
  )
  const { activeBusiness } = useWorkspace()
  const workBusiness = businessId ?? activeBusiness?.id ?? null

  const [openKey, setOpenKey] = useState<string | null>(null)
  const at = Math.max(0, items.findIndex((d) => d.key === openKey))
  const open = items[at] ?? null

  return (
    <div className="flex h-full min-h-0 w-full flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="flex w-full flex-col items-center px-4 pt-14 pb-12 sm:px-8">
          <div className="flex w-full flex-col" style={{ maxWidth: WIDTH }}>
            {decisions.loading && !decisions.data ? (
              <Skeleton className="h-[480px] w-full rounded-[26px]" />
            ) : decisions.error && !decisions.data ? (
              <div className="flex flex-wrap items-center gap-3 px-1.5">
                <p role="alert" className="text-sm text-wrong">{errorMessage(decisions.error)}</p>
                <Pill onClick={() => void reload()}>Try again</Pill>
              </div>
            ) : open ? (
              <>
                <SectionHead name="Only you can decide" />
                <Stack
                  decision={open}
                  at={at}
                  count={items.length}
                  onLater={() => setOpenKey(items[(at + 1) % items.length]?.key ?? null)}
                  onDecided={() => { setOpenKey(null); notifyDecisionsChanged(); void reload() }}
                />
                {items.length > 1 ? (
                  <>
                    <SectionHead name="Also waiting" top={32} />
                    <div className="flex w-full flex-col gap-2">
                      {items.map((d, i) => (i === at ? null : <WaitingRow key={d.key} decision={d} index={i} onOpen={() => setOpenKey(d.key)} />))}
                    </div>
                  </>
                ) : null}
              </>
            ) : (
              <Clear businessId={workBusiness} />
            )}
            {workBusiness ? <Working businessId={workBusiness} /> : null}
          </div>
        </div>
      </div>
    </div>
  )
}

function SectionHead({ name, right, top = 0 }: { name: string; right?: ReactNode; top?: number }) {
  return (
    <div className="flex w-full items-center gap-3.5 px-1.5 pb-3" style={{ paddingTop: top }}>
      <h2 className="text-sm font-medium text-foreground">{name}</h2>
      <span className="flex-1" />
      {right}
    </div>
  )
}

function Pill({ children, primary, disabled, onClick }: { children: ReactNode; primary?: boolean; disabled?: boolean; onClick?: () => void }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "inline-flex h-[34px] shrink-0 items-center justify-center rounded-full px-[15px] text-[13px] font-medium transition-colors disabled:cursor-default disabled:opacity-50",
        primary
          ? "bg-primary text-primary-foreground shadow-(--primary-shadow) enabled:hover:bg-primary/90"
          : "bg-control text-foreground shadow-(--control-shadow) enabled:hover:bg-control-hover",
      )}
    >
      {children}
    </button>
  )
}

function Quiet({ icon, children, onClick }: { icon: ReactNode; children: ReactNode; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex h-[30px] shrink-0 items-center gap-[7px] rounded-full px-2 text-[13px] text-foreground transition-colors hover:bg-foreground/[0.05] [&_svg]:size-3.5 [&_svg]:text-muted-foreground"
    >
      {icon}
      {children}
    </button>
  )
}

/** The model that sent a decision, as people say it ("claude-sonnet-5-5" as "Claude Sonnet 5.5"). */
function modelName(model: string): string {
  const last = model.split(/[/:]/).pop() ?? model
  return last
    .split(/[-_]/)
    .reduce<string[]>((words, w) => {
      const prev = words[words.length - 1]
      if (/^\d+$/.test(w) && prev && /\d$/.test(prev)) words[words.length - 1] = `${prev}.${w}`
      else words.push(/^\d/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1))
      return words
    }, [])
    .join(" ")
}

function senderOf(d: Decision): { brand: string | null; name: string; about: string } {
  const when = d.createdAt ? relativeTime(d.createdAt) : "recently"
  if (!d.agent || (!d.agent.provider && !d.agent.model)) return { brand: null, name: "OpenRecord", about: `${d.businessName}, ${when}` }
  const provider = d.agent.provider ?? ""
  const brand = modelBrand(d.agent.model ?? "", provider)
  const brandName = providerBrand(brand).label
  const n = d.agent.model ? modelName(d.agent.model) : null
  const name = n ? (!/\d/.test(n) && !n.toLowerCase().includes(brandName.toLowerCase()) ? `${brandName} ${n}` : n) : brandName
  const about = d.agent.session ? `In “${d.agent.session}”, ${when}` : `From a chat, ${when}`
  return { brand, name, about }
}

function SenderLogo({ decision, size }: { decision: Decision; size: number }) {
  const { brand } = senderOf(decision)
  if (!brand) return <span className="flex shrink-0 items-center justify-center text-foreground" style={{ width: size, height: size }}><NavInboxIcon className="size-[18px]" /></span>
  return <ProviderLogo provider={brand} bare className="shrink-0" />
}

/** The open decision over the lower edges of up to two more. */
function Stack({ decision, at, count, onLater, onDecided }: { decision: Decision; at: number; count: number; onLater: () => void; onDecided: () => void }) {
  const behind = Math.min(2, Math.max(0, count - 1))
  const EDGE = 12
  return (
    <div className="relative w-full" style={{ paddingBottom: behind * EDGE }}>
      {Array.from({ length: behind }, (_, i) => behind - i).map((k) => (
        <div
          key={k}
          aria-hidden
          className="pointer-events-none absolute rounded-[24px] border border-border"
          style={{
            left: k * 18,
            right: k * 18,
            top: 60,
            bottom: (behind - k) * EDGE,
            background: `color-mix(in oklab, var(--color-accent) ${100 - 35 * k}%, var(--color-background))`,
          }}
        />
      ))}
      <Front key={decision.key} decision={decision} at={at} count={count} onLater={onLater} onDecided={onDecided} />
    </div>
  )
}

function useCardHeight() {
  const [h, setH] = useState(() => (typeof window === "undefined" ? 600 : window.innerHeight))
  useEffect(() => {
    const on = () => setH(window.innerHeight)
    window.addEventListener("resize", on)
    return () => window.removeEventListener("resize", on)
  }, [])
  return Math.min(660, Math.max(400, h - 270))
}

function Front({ decision: d, at, count, onLater, onDecided }: { decision: Decision; at: number; count: number; onLater: () => void; onDecided: () => void }) {
  const navigate = useNavigate()
  const height = useCardHeight()
  const [message, setMessage] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [declining, setDeclining] = useState(false)
  const [reason, setReason] = useState("")
  const [model, setModel] = useState<string | null>(null)
  const [models, setModels] = useState<readonly string[] | null>(null)
  useEffect(() => {
    if (d.act.kind !== "Check") return
    let live = true
    void Providers.list().then((r) => { if (live) setModels(r.providers.find((p) => p.id === "9router" && p.enabled)?.models ?? []) }).catch(() => { if (live) setModels([]) })
    return () => { live = false }
  }, [d.act.kind])

  const stop = blocked(d, model)
  const note = stop ?? d.note
  const agentText = d.agent?.text.trim() ? d.agent.text : null
  const sender = senderOf(d)

  const decide = useCallback(async (approved: boolean) => {
    if (approved && d.act.kind === "Connect") {
      navigate(`/businesses/${encodeURIComponent(d.businessId)}/channels`)
      return
    }
    setBusy(true); setError(null)
    const why = reason.trim() || null
    try {
      const [path, body] = approved ? approveCall(d, model) : declineCall(d, why)
      await api(path, { method: "POST", body: JSON.stringify(body) })
      const [fbPath, fbBody] = feedbackCall(d, approved, why)
      void api(fbPath, { method: "POST", body: JSON.stringify(fbBody) }).catch(() => undefined)
      toast.success(doneMessage(d, approved))
      const work = approved ? workRequest(d) : null
      onDecided()
      if (work) navigate(askAgentPath(d.businessId, work))
    } catch (e) {
      setError((e instanceof ApiError ? refusal(e.body) : null) ?? errorMessage(e))
    } finally {
      setBusy(false); setDeclining(false); setReason("")
    }
  }, [d, model, reason, navigate, onDecided])

  return (
    <section
      aria-label={d.title}
      className="relative z-10 flex w-full flex-col rounded-[26px] border border-border bg-accent px-[7px] pb-[7px] shadow-[0_2px_4px_rgba(0,0,0,0.06)]"
      style={{ height }}
    >
      <div className="flex w-full items-center gap-3 px-4 py-4">
        <SenderLogo decision={d} size={22} />
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <h3 title={d.title} className="line-clamp-2 min-w-0 shrink text-[15px] leading-5 font-semibold text-foreground">{d.title}</h3>
          <span className="inline-flex h-5 shrink-0 items-center rounded-full bg-review-soft px-2 text-xs text-review">{d.label}</span>
        </div>
        <span className="shrink-0 text-[13px] text-muted-foreground tabular-nums">{at + 1} of {count}</span>
      </div>

      <div className="flex min-h-0 w-full flex-1 flex-col rounded-[19px] bg-control shadow-(--control-shadow)">
        <div className="flex min-h-[30px] w-full items-center gap-2 px-[18px] pt-3">
          <span className="shrink-0 text-[13px] text-foreground">{sender.name}</span>
          <span className="min-w-0 flex-1 truncate text-[13px] text-muted-foreground">{sender.about}</span>
          {d.conversationId ? (
            <Quiet icon={<MessageSquareQuoteIcon />} onClick={() => navigate(`/businesses/${encodeURIComponent(d.businessId)}/agent?chat=${encodeURIComponent(d.conversationId!)}`)}>
              Open the conversation
            </Quiet>
          ) : null}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto [mask-image:linear-gradient(to_bottom,transparent,black_16px,black_calc(100%-16px),transparent)]">
          <div className="flex w-full flex-col gap-3.5 px-[18px] pt-2.5 pb-4">
            {message && agentText ? (
              <ChatMarkdown text={agentText} />
            ) : (
              <>
                {d.summary ? <p className="text-sm leading-[22px] whitespace-pre-wrap text-foreground select-text">{d.summary}</p> : null}
                <DecisionContextNumbers businessId={d.businessId} />
                {d.sections.map((sec, i) => <Part key={`${sec.label}-${i}`} section={sec} />)}
                {d.body ? <LongText text={d.body} /> : null}
                {d.artifact || d.act.kind === "Publication" ? (
                  <div className="flex w-full flex-wrap gap-2">
                    {d.artifact ? <Pill onClick={() => navigate(`/businesses/${encodeURIComponent(d.businessId)}/agent?artifact=${encodeURIComponent(d.artifact!)}`)}>Review saved artifact</Pill> : null}
                  </div>
                ) : null}
                {d.act.kind === "Check" ? (
                  <div className="flex flex-col gap-2">
                    <span className="text-xs font-medium text-muted-foreground">Measurement model</span>
                    {models === null ? (
                      <Skeleton className="h-8 w-48 rounded-full" />
                    ) : models.length ? (
                      <div className="flex w-full flex-wrap gap-1.5">
                        {models.map((m) => (
                          <button
                            key={m}
                            type="button"
                            onClick={() => setModel(m)}
                            className={cn(
                              "h-7 rounded-full px-3 text-xs transition-colors",
                              model === m ? "bg-primary text-primary-foreground" : "bg-foreground/[0.05] text-foreground hover:bg-foreground/[0.08]",
                            )}
                          >
                            {m}
                          </button>
                        ))}
                      </div>
                    ) : (
                      <p className="text-[13px] text-muted-foreground">No supported measurement model is configured. This re-check can't run here.</p>
                    )}
                  </div>
                ) : null}
              </>
            )}
            {error ? <p role="alert" aria-live="polite" className="text-[13px] text-wrong">{error}</p> : null}
          </div>
        </div>

        <div className="flex w-full flex-col gap-3 px-[18px] pt-3 pb-3.5">
          {declining ? (
            <div className="flex w-full items-center gap-2">
              <input
                autoFocus
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") void decide(false); if (e.key === "Escape") setDeclining(false) }}
                placeholder="Why not? Optional, the agent reads it"
                aria-label="Reason for declining"
                className="h-[34px] min-w-0 flex-1 rounded-full bg-control px-3.5 text-sm text-foreground shadow-(--control-shadow) outline-none placeholder:text-muted-foreground"
              />
              <Pill onClick={() => setDeclining(false)}>Cancel</Pill>
              <Pill primary disabled={busy} onClick={() => void decide(false)}>{busy ? "Declining…" : d.decline}</Pill>
            </div>
          ) : (
            <>
              {note ? <p className="w-full text-xs text-muted-foreground">{note}</p> : null}
              <div className="flex w-full flex-wrap items-center gap-2">
                {count > 1 ? <span className="-ml-2"><Quiet icon={<CalendarClockIcon />} onClick={onLater}>Later</Quiet></span> : null}
                {agentText ? (
                  <Quiet icon={message ? <ArrowLeftIcon /> : <FileTextIcon />} onClick={() => setMessage((m) => !m)}>
                    {message ? "Back to the decision" : "Read the agent's message"}
                  </Quiet>
                ) : null}
                <span className="flex-1" />
                <Pill disabled={busy} onClick={() => setDeclining(true)}>{d.decline}</Pill>
                <Pill primary disabled={busy || stop !== null} onClick={() => void decide(true)}>{busy ? "Working…" : d.approve}</Pill>
              </div>
            </>
          )}
        </div>
      </div>
    </section>
  )
}

/** Port of desktop's `ui/inbox.rs` live business numbers strip inside the decision card. */
function DecisionContextNumbers({ businessId }: { businessId: string }) {
  const rev = useApi(`inbox-rev:${businessId}`, () => api<{ performance?: { current?: { totals?: { byCurrency?: Array<{ currency: string; net: number; orders: number }> } } } | null }>(`/api/businesses/${encodeURIComponent(businessId)}/revenue?days=30`).catch(() => null))
  const ledger = useApi(`inbox-ledger:${businessId}`, () => api<{ summary?: { totalDecided: number; kept: number; winRate: number | null } } | null>(`/api/businesses/${encodeURIComponent(businessId)}/experiment-ledger`).catch(() => null))
  const cur = rev.data?.performance?.current?.totals?.byCurrency?.[0]
  const sum = ledger.data?.summary
  if (!cur && (!sum || sum.totalDecided === 0)) return null
  return (
    <div className="flex flex-wrap gap-2 rounded-xl bg-foreground/[0.03] px-3.5 py-2.5 text-xs">
      {cur ? (
        <div className="flex items-baseline gap-1.5 pr-3">
          <span className="text-muted-foreground">30d Stripe:</span>
          <span className="font-medium tabular-nums text-foreground">
            {cur.currency.toUpperCase()} {(cur.net / 100).toLocaleString(undefined, { maximumFractionDigits: 0 })}
          </span>
          <span className="text-muted-foreground">({cur.orders} orders)</span>
        </div>
      ) : null}
      {sum && sum.totalDecided > 0 ? (
        <div className="flex items-baseline gap-1.5">
          <span className="text-muted-foreground">Ledger:</span>
          <span className="font-medium tabular-nums text-foreground">
            {sum.kept}/{sum.totalDecided} kept
          </span>
          {sum.winRate !== null ? <span className="text-muted-foreground">({Math.round(sum.winRate * 100)}%)</span> : null}
        </div>
      ) : null}
    </div>
  )
}

/** One part of the decision: its name and text, or what changes into what. */
function Part({ section }: { section: Section }) {
  return (
    <div className="flex w-full flex-col gap-[5px]">
      <span className="text-xs font-medium text-muted-foreground">{section.label}</span>
      {section.before === null ? (
        <p className="text-sm leading-[22px] whitespace-pre-wrap text-foreground select-text">{section.text}</p>
      ) : (
        <div className="flex w-full flex-wrap items-stretch gap-2">
          <div className="flex min-w-[200px] flex-1 flex-col gap-1 rounded-[14px] bg-foreground/[0.05] px-3.5 py-[11px]">
            <span className="text-[11px] text-muted-foreground">Now</span>
            <span className="text-[13px] whitespace-pre-wrap text-muted-foreground">{section.before || "(empty)"}</span>
          </div>
          <div className="flex min-w-[200px] flex-1 flex-col gap-1 rounded-[14px] bg-supported-soft px-3.5 py-[11px]">
            <span className="text-[11px] text-muted-foreground">After you approve</span>
            <span className="text-[13px] whitespace-pre-wrap text-foreground">{section.text}</span>
          </div>
        </div>
      )}
    </div>
  )
}

/** A draft's or plan's text: paragraphs, and a tagged list under its tags as headings. */
function LongText({ text }: { text: string }) {
  const out: ReactNode[] = []
  let under: string | null = null
  text.split("\n").map((l) => l.trim()).filter(Boolean).forEach((line, i) => {
    const m = /^(\d+)\. \[([^\]]+)\] (.*)$/.exec(line)
    if (!m) {
      under = null
      out.push(<p key={i} className="text-sm leading-[22px] text-foreground select-text">{line}</p>)
      return
    }
    const [, n, tag, words] = m
    if (under !== tag) {
      out.push(<span key={`h${i}`} className="pt-1.5 text-xs font-medium text-muted-foreground">{tag!.charAt(0).toUpperCase() + tag!.slice(1)}</span>)
      under = tag!
    }
    out.push(
      <div key={i} className="flex w-full items-start gap-2.5">
        <span className="w-5 shrink-0 text-sm leading-5 text-muted-foreground tabular-nums">{n}</span>
        <span className="min-w-0 flex-1 text-sm text-foreground select-text">{words}</span>
      </div>,
    )
  })
  return <div className="flex w-full flex-col gap-2.5">{out}</div>
}

function Disc({ className, children }: { className: string; children: ReactNode }) {
  return <span className={cn("flex size-[26px] shrink-0 items-center justify-center rounded-full [&_svg]:size-3.5", className)}>{children}</span>
}

/** A decision behind the one in front; pressing it brings it forward. */
function WaitingRow({ decision: d, index, onOpen }: { decision: Decision; index: number; onOpen: () => void }) {
  const stuck = blocked(d, "") !== null
  return (
    <button
      type="button"
      aria-label={d.title}
      onClick={onOpen}
      className="flex h-[58px] w-full items-center gap-3.5 rounded-[24px] bg-accent px-5 text-left transition-colors hover:bg-[color-mix(in_oklab,var(--color-accent),var(--color-foreground)_4%)]"
    >
      {stuck ? (
        <Disc className="bg-partial text-control"><AlertTriangleIcon /></Disc>
      ) : (
        <span className="flex size-[26px] shrink-0 items-center justify-center"><SenderLogo decision={d} size={26} /></span>
      )}
      <span className="min-w-0 flex-1 truncate text-sm leading-5 font-semibold text-foreground">{d.title}</span>
      <span className="shrink-0 text-[13px] text-muted-foreground">{stuck ? "Blocked" : d.label}</span>
      <span className="shrink-0 text-[13px] text-muted-foreground/70 tabular-nums">{index + 1}</span>
      <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
    </button>
  )
}

function Clear({ businessId }: { businessId: string | null }) {
  const navigate = useNavigate()
  return (
    <div className="w-full px-1.5 pt-5">
      <button
        type="button"
        onClick={() => navigate(businessId ? askAgentPath(businessId, "What should we work on next? Check our results and channels and propose the most useful next step for me to approve.") : "/businesses")}
        className="inline-flex h-8 items-center rounded-lg border border-border bg-background px-3 text-sm text-foreground shadow-xs transition-colors hover:bg-accent"
      >
        Ask the agent what to do next
      </button>
    </div>
  )
}

type Initiative = { title: string; status: string; progress: string }

/** How far along an approved piece of work is: the steps done, of four. */
const stepsDone = (x: Initiative) => (x.status === "REVIEWED" ? 4 : x.progress === "EXECUTED" ? 3 : 2)
const stepOf = (k: number, done: number) => (k < done ? "done" : k === done ? "now" : "next")

/** The approved work, each a row that folds open to its four steps. */
function Working({ businessId }: { businessId: string }) {
  const list = useApi(`initiatives:${businessId}`, () =>
    Growth.list(businessId),
  )
  const [open, setOpen] = useState<string | null>(null)
  const rows: Initiative[] = (list.data?.opportunities ?? [])
    .map((x) => ({ title: String(x["title"] ?? ""), status: String(x["status"] ?? ""), progress: String(x["progress"] ?? "") }))
    .filter((x) => x.status === "APPROVED" || x.status === "REVIEWED")
    .slice(0, 8)
  if (list.error) return <p role="alert" className="pt-6 text-sm text-wrong">Work status could not load.</p>
  if (!rows.length) return null
  return (
    <div className="flex w-full flex-col">
      <SectionHead name="Working on it" top={32} right={<span className="text-xs text-muted-foreground">What you approved</span>} />
      <div className="flex w-full flex-col gap-2">
        {rows.map((x, k) => <WorkRow key={`${x.title}-${k}`} item={x} open={open === x.title} onToggle={() => setOpen((o) => (o === x.title ? null : x.title))} />)}
      </div>
      <p className="px-1.5 pt-3 text-xs text-muted-foreground">Each piece of work takes the same steps: proposed, approved, done, then reviewed.</p>
    </div>
  )
}

function Ring({ size }: { size: number }) {
  const r = size / 2 - 1.5
  const c = size / 2
  const circ = 2 * Math.PI * r
  return (
    <svg aria-hidden width={size} height={size} className="shrink-0">
      <circle cx={c} cy={c} r={r} fill="none" strokeWidth={2} className="stroke-foreground/15" />
      <circle cx={c} cy={c} r={r} fill="none" strokeWidth={2.25} strokeLinecap="round" className="stroke-foreground" strokeDasharray={`${circ * 0.3} ${circ}`} transform={`rotate(90 ${c} ${c})`} />
    </svg>
  )
}

function WorkRow({ item, open, onToggle }: { item: Initiative; open: boolean; onToggle: () => void }) {
  const done = stepsDone(item)
  const [icon, text] =
    done === 4 ? [<Disc key="d" className="bg-supported text-control"><CheckIcon /></Disc>, "Reviewed"]
    : done === 3 ? [<Ring key="r" size={26} />, "Done, measuring"]
    : [<Disc key="t" className="bg-partial text-control"><CircleDashedIcon /></Disc>, "To do"]
  const words: Array<[string, string]> = [
    ["The agent proposed it", "Propose"],
    ["You approved it", "Approve"],
    [done > 2 ? "The work is done" : "The work is still to do", "Do"],
    [done > 3 ? "The result was reviewed" : done === 3 ? "Measuring what changed" : "Review the result once it is done", "Review"],
  ]
  return (
    <div className={cn("w-full rounded-[26px] bg-accent", open && "border border-border px-[7px] pb-[7px]")}>
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className={cn("flex h-[58px] w-full items-center gap-3.5 rounded-[24px] text-left transition-colors", open ? "px-[13px]" : "px-5 hover:bg-foreground/[0.04]")}
      >
        {icon}
        <span className="min-w-0 flex-1 truncate text-sm leading-5 font-semibold text-foreground">{item.title}</span>
        <span aria-hidden className="flex items-center gap-1">
          {[0, 1, 2, 3].map((j) => (
            <span key={j} className={cn("h-[5px] w-[13px] rounded-full", { done: "bg-supported", now: "bg-foreground", next: "bg-foreground/12" }[stepOf(j, done)])} />
          ))}
        </span>
        <span className="shrink-0 text-[13px] text-muted-foreground">{text}</span>
        {open ? <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" /> : <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />}
      </button>
      {open ? (
        <div className="w-full rounded-[19px] bg-control px-[18px] py-2 shadow-(--control-shadow)">
          {words.map(([what, name], j) => {
            const st = stepOf(j, done)
            return (
              <div key={name}>
                <div className="flex h-10 w-full items-center gap-3.5">
                  {st === "done" ? (
                    <span className="flex size-[22px] shrink-0 items-center justify-center rounded-full bg-supported-soft text-supported"><CheckIcon className="size-3" /></span>
                  ) : st === "now" ? (
                    <Ring size={22} />
                  ) : (
                    <span className="size-[22px] shrink-0 rounded-full border-[1.5px] border-dashed border-muted-foreground/45" />
                  )}
                  <span className={cn("min-w-0 flex-1 truncate text-sm", st === "next" ? "text-muted-foreground" : "text-foreground")}>{what}</span>
                  <span className={cn("text-[13px] text-muted-foreground", st === "next" && "opacity-65")}>{name}</span>
                </div>
                {j < 3 ? (
                  <div className="pl-[10.25px]">
                    <div className={cn("h-2 w-[1.5px]", st === "done" && stepOf(j + 1, done) !== "next" ? "bg-supported/60" : "bg-foreground/12")} />
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
      ) : null}
    </div>
  )
}
