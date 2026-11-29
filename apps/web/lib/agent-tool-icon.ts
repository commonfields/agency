// Icons for agent work-log steps: one quiet glyph per tool (or summary hint).
import {
  BriefcaseIcon,
  CalendarClockIcon,
  ChartColumnIcon,
  ChartLineIcon,
  CircleDotIcon,
  FileTextIcon,
  GaugeIcon,
  GitCompareIcon,
  GlobeIcon,
  ListChecksIcon,
  MessageCircleQuestionIcon,
  NetworkIcon,
  PenLineIcon,
  RadarIcon,
  SearchIcon,
  SparklesIcon,
  TargetIcon,
  TelescopeIcon,
  UsersIcon,
  type LucideIcon,
} from "lucide-react"

const webPage = /^(read|assess)_web_page|read_web_pages|map_website|audit_website|measure_web_performance$/
const research = /^research_|^run_research$|^web_research$|^ask_ai_assistants$|^cross_source_marketing_investigation$/
const investigation = /investigation/
const session = /^(delegate_task|message_session|read_task|cancel_task|list_sessions|read_session|list_models)$/
const campaign = /^read_marketing_|^record_campaign_|^propose_campaign_|^bind_campaign_|^prepare_campaign_/
const acquisition = /^read_acquisition_|^read_competitors$|^analyse_prompts$|^compare_acquisition_|^discover_buyer_|^propose_acquisition_|^propose_question_set$|^read_ai_referral_|^read_buyer_question_/
const propose = /^(propose_|draft_|prepare_)/
const chartRead = /^read_(search_performance|revenue|ad_performance|results|local_profile|record_outcomes)$/
const recordRead = /^read_(business_truth|representations|discovery_scopes|observation|proposals|decision_feedback|artifact|wordpress_content|webflow_content|connected_execution|app_settings)$/
const growth = /^read_growth_|^diagnose_marketing|^read_marketing_strategy$|^propose_marketing_strategy$|^propose_growth_/
const account = /^read_(reviews|ad_campaigns|linkedin_posts)$|^prepare_account_action$/
const memory = /^remember$|^forget_memory$|^record_outcome_note$|^record_investigation_note$/
const capability = /^find_(research_)?capabilities$|^tool_feedback$|^tool_details$/
const issue = /^read_(open_)?issues?$|^wait_for_decision$|^leave_blank$|^update_plan$/

/** Pick an icon from the tool name and, when needed, the step summary line. */
export function toolIcon(tool: string, summary = ""): LucideIcon {
  const t = tool.trim().toLowerCase()
  const s = summary.toLowerCase()

  if (t === "search_web") return SearchIcon
  if (webPage.test(t)) return t === "map_website" ? NetworkIcon : t === "audit_website" || t === "measure_web_performance" ? GaugeIcon : GlobeIcon
  if (t === "find_research_capabilities" || capability.test(t)) return RadarIcon
  if (research.test(t) || t === "read_research_evidence" || t === "read_research_credit" || t === "research_timeline") return TelescopeIcon
  if (investigation.test(t)) return TelescopeIcon
  if (session.test(t)) return UsersIcon
  if (t === "read_content_calendar") return CalendarClockIcon
  if (account.test(t)) return BriefcaseIcon
  if (t === "prepare_page_change" || t.startsWith("prepare_wordpress") || t.startsWith("prepare_webflow") || t.startsWith("read_connected_execution")) return GitCompareIcon
  if (t === "create_artifact") return PenLineIcon
  if (campaign.test(t)) return TargetIcon
  if (growth.test(t)) return TargetIcon
  if (acquisition.test(t)) return ChartLineIcon
  if (chartRead.test(t)) return ChartColumnIcon
  if (recordRead.test(t) || memory.test(t)) return FileTextIcon
  if (issue.test(t)) return ListChecksIcon
  if (propose.test(t)) return PenLineIcon
  if (/question/.test(t)) return MessageCircleQuestionIcon

  if (t) {
    if (/acquisition|referral|search_performance|competitor|observation|outcomes/.test(t)) return ChartLineIcon
    if (/goal|opportunit|diagnose|strategy|campaign/.test(t)) return TargetIcon
    if (/truth|representation|scope|record|proposal|fact|memory/.test(t)) return FileTextIcon
    if (/wordpress|webflow|execution|page_change/.test(t)) return GitCompareIcon
    if (/session|task|delegate|helper|model/.test(t)) return UsersIcon
    if (/research|investigation/.test(t)) return TelescopeIcon
    if (/issue|decision|plan|blank/.test(t)) return ListChecksIcon
    if (/capabilit|feedback/.test(t)) return SparklesIcon
  }

  if (/\bhelper\b/.test(s)) return UsersIcon
  if (/\binvestigation\b/.test(s)) return TelescopeIcon
  if (/\b(research|researched|capabilities)\b/.test(s)) return TelescopeIcon
  if (/\bcompetitor|acquisition|measurement|referral\b/.test(s)) return ChartLineIcon
  if (/\b(facts?|proposal|decision|ideas?)\b/.test(s)) return FileTextIcon
  if (/\bread\b.*\.(com|io|net|org|app)\b/.test(s) || /\bread \d+ of \d+ pages\b/.test(s)) return GlobeIcon
  if (/\bgoal\b|positioning\b/.test(s)) return TargetIcon
  if (/\bsearch(ing)?\b/.test(s)) return SearchIcon

  return CircleDotIcon
}