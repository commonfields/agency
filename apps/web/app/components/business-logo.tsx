import { useState } from "react"
import { initial, markColor } from "@/lib/format"
import { cn } from "@/lib/utils"

export function extractHost(url?: string | null): string | null {
  if (!url) return null
  try {
    const parsed = new URL(url.includes("://") ? url : `https://${url}`)
    const host = parsed.hostname.replace(/^www\./i, "").toLowerCase()
    return host.includes(".") ? host : null
  } catch {
    return null
  }
}

function logoCandidates(websiteUrl?: string | null, iconUrl?: string | null, domain?: string | null): string[] {
  const out: string[] = []
  if (iconUrl && (iconUrl.startsWith("https://") || iconUrl.startsWith("http://"))) {
    out.push(iconUrl)
  }
  const host = extractHost(domain) ?? extractHost(websiteUrl)
  if (host) {
    const favicon = `https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=128`
    if (!out.includes(favicon)) out.push(favicon)
  }
  return out
}

export function BusinessLogo({
  name,
  websiteUrl,
  iconUrl,
  domain,
  size = 24,
  className,
}: {
  name: string | null | undefined
  websiteUrl?: string | null | undefined
  iconUrl?: string | null | undefined
  domain?: string | null | undefined
  size?: number | undefined
  className?: string | undefined
}) {
  const candidates = logoCandidates(websiteUrl, iconUrl, domain)
  const [index, setIndex] = useState(0)
  const src = candidates[index]
  const radius = Math.max(4, Math.round(size * 0.25))

  if (src) {
    return (
      <span
        className={cn(
          "inline-flex shrink-0 items-center justify-center overflow-hidden bg-white shadow-[0_1px_2px_rgba(0,0,0,0.12),0_0_0_1px_rgba(0,0,0,0.08)] dark:shadow-[0_1px_2px_rgba(0,0,0,0.4),0_0_0_1px_rgba(255,255,255,0.12)]",
          className,
        )}
        style={{ width: size, height: size, borderRadius: radius }}
      >
        <img
          src={src}
          alt={name ?? ""}
          width={size}
          height={size}
          loading="lazy"
          referrerPolicy="no-referrer"
          className="size-full object-contain p-[1px]"
          onError={() => setIndex((prev) => prev + 1)}
        />
      </span>
    )
  }

  const color = name ? markColor(name) : { bg: "bg-primary", text: "text-primary-foreground" }
  return (
    <span
      className={cn(
        "mark-shine inline-flex shrink-0 items-center justify-center font-semibold",
        color.bg,
        color.text,
        className,
      )}
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        fontSize: Math.max(9, Math.round(size * 0.44)),
      }}
    >
      {name ? initial(name) : "O"}
    </span>
  )
}
