import type { SVGProps } from "react"

type IconProps = SVGProps<SVGSVGElement>

/** Exact 1:1 SVG copies of `apps/desktop/src/icons.rs` (`NAV_*`). */
export function NavHomeIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden {...props}>
      <path d="M4.5 10.5 12 4.5l7.5 6V19a1 1 0 0 1-1 1h-13a1 1 0 0 1-1-1z" />
    </svg>
  )
}

export function NavInboxIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden {...props}>
      <rect x="4" y="4.5" width="16" height="15" rx="3" />
      <path d="M4 13h4.5l1.5 2h4l1.5-2H20" />
    </svg>
  )
}

export function NavAnalyticsIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden {...props}>
      <path d="M6 19v-5M12 19V6M18 19v-9" />
    </svg>
  )
}

export function NavCampaignsIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden {...props}>
      <circle cx="12" cy="12" r="7.5" />
      <circle cx="12" cy="12" r="2.5" />
    </svg>
  )
}

export function NavAnswersIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden {...props}>
      <path d="M5 6.5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H10l-5 3.5z" />
    </svg>
  )
}

export function NavAiIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden {...props}>
      <circle cx="12" cy="12" r="1.65" fill="currentColor" />
      <circle cx="21.18" cy="6.70" r="1.5" fill="currentColor" />
      <circle cx="2.82" cy="17.30" r="1.5" fill="currentColor" />
      <g fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        <path d="M19.43 15.47L18.61 16.85L17.54 18.05L16.25 19.01L14.80 19.71L13.25 20.10L11.64 20.19L10.05 19.97L8.53 19.43" />
        <path d="M4.57 8.53L5.39 7.15L6.46 5.95L7.75 4.99L9.20 4.29L10.75 3.90L12.36 3.81L13.95 4.03L15.47 4.57" />
      </g>
    </svg>
  )
}

export function NavChannelsIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden {...props}>
      <path d="M9 4.5v4M15 4.5v4" />
      <path d="M6.5 8.5h11v2.5a5.5 5.5 0 0 1-11 0z" />
      <path d="M12 16.5v3" />
    </svg>
  )
}

export function NavUgcIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden {...props}>
      <rect x="5" y="3.5" width="14" height="17" rx="3" />
      <path d="m10 9 5 3-5 3z" />
    </svg>
  )
}
