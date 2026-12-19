import "./globals.css"
import { EvidenceRoutePatterns } from "./lib/route-patterns"
import { lazy, StrictMode, Suspense } from "react"
import { createRoot } from "react-dom/client"
import { BrowserRouter, Navigate, Route, Routes } from "react-router"
import { Toaster } from "@/components/ui/sonner"
import { TooltipProvider } from "@/components/ui/tooltip"
import { AppShell } from "@/components/app-shell"
import { AgentChat } from "@/components/agent-chat"
import { SettingsProvider } from "@/components/settings-dialog"
import { PreferencesProvider } from "@/lib/preferences"
import { RequireAuth } from "@/lib/session"
import { WorkspaceProvider } from "@/lib/workspace"
import { SignIn, SignUp } from "./routes/auth"
import { Home } from "./routes/home"
import { BusinessHomePage } from "./routes/business-home"
import { AgentPage, BusinessLayout, Overview, ResultsPage } from "./routes/business"
import { ChannelsPage } from "./routes/channels"
import { RootRedirect, StartPage } from "./routes/start"
import { CampaignsPage } from "./routes/campaign-progress"
import { ApprovalsPage, BusinessInboxPage } from "./routes/approvals"
import { MotionConfig } from "motion/react"
import { ErrorBoundary } from "@/components/error-boundary"

// Lazy-load secondary, legacy, and public routes to keep the initial v1 bundle lean.
const PromptLinkPage = lazy(() => import("./routes/prompt-link").then((m) => ({ default: m.PromptLinkPage })))
const PairDevicePage = lazy(() => import("./routes/pair-device").then((m) => ({ default: m.PairDevicePage })))
const PublicRecordPage = lazy(() => import("./routes/public-record").then((m) => ({ default: m.PublicRecordPage })))
const SharedChatPage = lazy(() => import("./routes/shared-chat").then((m) => ({ default: m.SharedChatPage })))
const PublicGrowthReportPage = lazy(() => import("./routes/public-growth-report").then((m) => ({ default: m.PublicGrowthReportPage })))
const UsagePage = lazy(() => import("./routes/usage").then((m) => ({ default: m.UsagePage })))
const WorkPage = lazy(() => import("./routes/work").then((m) => ({ default: m.WorkPage })))
const LibraryPage = lazy(() => import("./routes/library").then((m) => ({ default: m.LibraryPage })))
const ProspectsPage = lazy(() => import("./routes/prospects").then((m) => ({ default: m.ProspectsPage })))
const UgcPage = lazy(() => import("./routes/ugc").then((m) => ({ default: m.UgcPage })))
const AiSearchPage = lazy(() => import("./routes/ai-search").then((m) => ({ default: m.AiSearchPage })))
const WorkflowsPage = lazy(() => import("./routes/workflows").then((m) => ({ default: m.WorkflowsPage })))
const AssayPage = lazy(() => import("./routes/assay").then((m) => ({ default: m.AssayPage })))
const ChecksPage = lazy(() => import("./routes/checks").then((m) => ({ default: m.ChecksPage })))
const DiscoveryPage = lazy(() => import("./routes/discovery").then((m) => ({ default: m.DiscoveryPage })))
const IssueDetailPage = lazy(() => import("./routes/issue").then((m) => ({ default: m.IssueDetailPage })))
const IssuesPage = lazy(() => import("./routes/issues").then((m) => ({ default: m.IssuesPage })))
const ObservationPage = lazy(() => import("./routes/observation").then((m) => ({ default: m.ObservationPage })))
const RepresentationDetailPage = lazy(() => import("./routes/representation").then((m) => ({ default: m.RepresentationDetailPage })))
const RepresentationsPage = lazy(() => import("./routes/representations").then((m) => ({ default: m.RepresentationsPage })))
const SearchOverviewPage = lazy(() => import("./routes/search").then((m) => ({ default: m.SearchOverviewPage })))
const SiteFindingPage = lazy(() => import("./routes/site-finding").then((m) => ({ default: m.SiteFindingPage })))
const SiteRunPage = lazy(() => import("./routes/site-run").then((m) => ({ default: m.SiteRunPage })))
const TruthPage = lazy(() => import("./routes/truth").then((m) => ({ default: m.TruthPage })))
const ClientGrowthPage = lazy(() => import("./routes/client-growth").then((m) => ({ default: m.ClientGrowthPage })))
const ClientsPage = lazy(() => import("./routes/clients").then((m) => ({ default: m.ClientsPage })))
const ClientGrowthMeasurementPage = lazy(() => import("./routes/client-growth-measurement"))
const ClientRecordPage = lazy(() => import("./routes/client").then((m) => ({ default: m.ClientRecordPage })))
const ClientDiscoveryPage = lazy(() => import("./routes/client-discovery").then((m) => ({ default: m.ClientDiscoveryPage })))
const AiDiscoveryPage = lazy(() => import("./routes/ai-discovery-page").then((m) => ({ default: m.AiDiscoveryPage })))
const ClientDiscoveryReportPage = lazy(() => import("./routes/client-discovery-report").then((m) => ({ default: m.ClientDiscoveryReportPage })))

function App() {
  return (
    <BrowserRouter>
      <MotionConfig reducedMotion="user">
      <PreferencesProvider>
      <TooltipProvider>
        <Suspense fallback={null}>
        <Routes>
          <Route path="/signin" element={<SignIn />} />
          <Route path="/signup" element={<SignUp />} />
          {/* Public, read-only routes outside the workspace shell. */}
          <Route path="/open/:publicId" element={<PublicRecordPage />} />
          <Route path="/new" element={<PromptLinkPage />} />
          <Route path="/pair" element={<PairDevicePage />} />
          <Route path="/shared/:token" element={<SharedChatPage />} />
          <Route path="/reports/:publicId" element={<PublicGrowthReportPage />} />
          <Route
            element={
              <RequireAuth>
                <WorkspaceProvider>
                  <SettingsProvider>
                    <AppShell />
                  </SettingsProvider>
                </WorkspaceProvider>
              </RequireAuth>
            }
          >
            <Route path="/" element={<RootRedirect />} />
            <Route path="/start" element={<StartPage />} />
            <Route path="/approvals" element={<ApprovalsPage />} />
            <Route path="/usage" element={<UsagePage />} />
            <Route path="/agent" element={<AgentChat businessId={null} businessName="General chat" />} />
            <Route path="/products/new" element={<Navigate to="/start?ownership=own" replace />} />
            <Route path="/clients/:id/growth" element={<ClientGrowthPage />} />
            <Route path="/clients/:id/growth-measurement" element={<ClientGrowthMeasurementPage />} />
            <Route path="/clients" element={<ClientsPage />} />
            <Route path="/clients/:id" element={<ClientRecordPage />} />
            <Route path="/clients/:id/discovery" element={<AiDiscoveryPage />} />
            <Route path="/clients/:id/discovery/manual" element={<ClientDiscoveryPage />} />
            <Route path="/clients/:id/discovery/report" element={<ClientDiscoveryReportPage />} />
            <Route path="/businesses" element={<Home />} />
            <Route path="/businesses/:id" element={<BusinessLayout />}>
              <Route index element={<Navigate to="home" replace />} />
              <Route path="home" element={<BusinessHomePage />} />
              <Route path="agent" element={<AgentPage />} />
              <Route path="channels" element={<ChannelsPage />} />
              <Route path="inbox" element={<BusinessInboxPage />} />
              <Route path="work" element={<WorkPage />} />
              <Route path="campaigns" element={<CampaignsPage />} />
              <Route path="library" element={<LibraryPage />} />
              <Route path="prospects" element={<ProspectsPage />} />
              <Route path="ugc" element={<UgcPage />} />
              <Route path="ai-search" element={<AiSearchPage />} />
              <Route path="workflows" element={<WorkflowsPage />} />
              <Route path="results" element={<ResultsPage />} />
              <Route path="results/:section" element={<ResultsPage />} />
              <Route path="overview" element={<Overview />} />
              <Route path="truth" element={<TruthPage />} />
              <Route path="facts" element={<Navigate to="../truth" replace />} />
              <Route path="assay" element={<AssayPage />} />
              <Route path="checks" element={<ChecksPage />} />
              <Route path="search" element={<SearchOverviewPage />} />
              <Route path="search/sites/:siteId/runs/:runId" element={<SiteRunPage />} />
              <Route path="search/sites/:siteId/findings/:findingId" element={<SiteFindingPage />} />
              <Route path="issues" element={<IssuesPage />} />
              <Route path="issues/:claimId" element={<IssueDetailPage />} />
              <Route path="representations" element={<RepresentationsPage />} />
              <Route path={EvidenceRoutePatterns.sourceDiscovery} element={<DiscoveryPage />} />
              <Route path="representations/:bindingId" element={<RepresentationDetailPage />} />
            </Route>
            <Route path={EvidenceRoutePatterns.observation} element={<ObservationPage />} />
          </Route>
        </Routes>
        </Suspense>
        <Toaster position="bottom-right" />
      </TooltipProvider>
      </PreferencesProvider>
      </MotionConfig>
    </BrowserRouter>
  )
}

const el = document.getElementById("root")
if (el) {
  createRoot(el).render(
    <StrictMode>
      <ErrorBoundary fullscreen>
        <App />
      </ErrorBoundary>
    </StrictMode>,
  )
}

if ("serviceWorker" in navigator && location.protocol === "https:") {
  void navigator.serviceWorker.register("/service-worker.js",{scope:"/",updateViaCache:"none"}).catch(()=>undefined)
}
