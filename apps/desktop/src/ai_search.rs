//! AI search: how the business shows up when buyers ask AI models about its
//! category, asked on the team's own connected subscriptions
//! (`GET /api/businesses/:id/ai-search`), and asking the tracked questions now
//! (`POST …/ai-search/run`).

use serde::Deserialize;
use serde_json::Value;
use std::collections::BTreeMap;

use crate::api::{ApiResult, Client, enc};

#[derive(Debug, Clone, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct AiSearch {
    pub brand: String,
    pub competitors: Vec<String>,
    pub competitor_domains: BTreeMap<String, String>,
    /// Competitors the answers put forward that the business had not named.
    pub competitors_found: Vec<Found>,
    pub engines: Vec<SearchEngine>,
    pub tracking: Tracking,
    pub days: u32,
    pub report: Option<Report>,
    pub method: String,
}

impl AiSearch {
    pub fn competitor_domain(&self, name: &str) -> Option<&str> {
        self.competitor_domains.iter()
            .find(|(brand, _)| brand.eq_ignore_ascii_case(name))
            .map(|(_, domain)| domain.as_str())
            .or_else(|| self.competitors_found.iter()
                .find(|c| c.name.eq_ignore_ascii_case(name))
                .and_then(|c| c.domain.as_deref()))
            .or_else(|| self.report.as_ref()?.citations.top_domains.iter()
                .find(|d| d.competitor.as_deref().is_some_and(|c| c.eq_ignore_ascii_case(name)))
                .map(|d| d.domain.as_str()))
    }

    /// The company's own site, for its logo: a domain we already store, or a
    /// cited site whose name is the brand ("NerdWallet" and nerdwallet.com).
    pub fn official_host(&self, name: &str) -> Option<String> {
        let known = self.competitor_domain(name).map(|d| host_of(d));
        if known.is_some() {
            return known;
        }
        let slug = slug_of(name);
        if slug.len() < 3 {
            return None;
        }
        self.report.as_ref()?.citations.top_domains.iter().find_map(|d| {
            let host = host_of(&d.domain);
            let label = host.split('.').next().unwrap_or("").replace('-', "");
            (label == slug).then_some(host)
        })
    }
}

fn host_of(domain: &str) -> String {
    crate::logos::host(&format!("https://{}", domain.trim())).unwrap_or_else(|| domain.trim().trim_start_matches("www.").to_ascii_lowercase())
}

fn slug_of(name: &str) -> String {
    name.chars().filter(|c| c.is_ascii_alphanumeric()).flat_map(|c| c.to_lowercase()).collect()
}

#[derive(Debug, Clone, Deserialize, PartialEq, Default)]
#[serde(default)]
pub struct Found {
    pub name: String,
    pub answers: u32,
    pub domain: Option<String>,
}

#[derive(Debug, Clone, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct SearchEngine {
    pub id: String,
    pub label: String,
    pub model: String,
    pub driver: String,
}

#[derive(Debug, Clone, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Tracking {
    pub enabled: bool,
    pub running: bool,
    pub last_run_at: Option<String>,
    pub next_run_at: Option<String>,
    pub prompts: Vec<String>,
    pub prompts_from: String,
    pub daily_limit: u32,
}

/// A count out of a total, with its share in percent.
#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Default)]
#[serde(default)]
pub struct Frac {
    pub n: u32,
    pub d: u32,
    pub share: Option<f64>,
}

#[derive(Debug, Clone, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Report {
    pub answers: u32,
    pub headline: Headline,
    pub engines: Vec<EngineRow>,
    pub share_of_voice: Vec<BrandRow>,
    pub per_question: Vec<QuestionRow>,
    pub citations: Citations,
    pub trend: Vec<Day>,
    pub fan_out: Vec<Searched>,
    pub content_gaps: Vec<Gap>,
}

#[derive(Debug, Clone, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Headline {
    pub visibility_score: Option<f64>,
    pub mentioned: Frac,
    pub average_position: Option<f64>,
    pub answers_citing_own_site: Frac,
    pub negative_mentions: u32,
}

#[derive(Debug, Clone, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct EngineRow {
    pub engine: String,
    pub answers: u32,
    pub visibility_score: Option<f64>,
    pub brand_mentioned: Frac,
    pub average_position: Option<f64>,
}

#[derive(Debug, Clone, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct BrandRow {
    pub brand: String,
    pub is_business: bool,
    pub visibility_score: Option<f64>,
    pub answers: Frac,
    pub share_of_mentions: Frac,
    pub named_first: u32,
    pub average_position: Option<f64>,
}

#[derive(Debug, Clone, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct QuestionRow {
    pub prompt: String,
    pub answers: u32,
    pub visibility_score: Option<f64>,
    pub brand_mentioned: Frac,
    pub average_position: Option<f64>,
    pub competitors: BTreeMap<String, u32>,
    pub cited: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Citations {
    pub total: u32,
    pub own_site: Frac,
    pub competitor_sites: Frac,
    pub by_source_type: BTreeMap<String, u32>,
    pub top_domains: Vec<Domain>,
    pub top_pages: Vec<CitedPage>,
}

#[derive(Debug, Clone, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Domain {
    pub domain: String,
    pub citations: u32,
    pub owner: String,
    pub source_type: String,
    pub competitor: Option<String>,
}

#[derive(Debug, Clone, Deserialize, PartialEq, Default)]
#[serde(default)]
pub struct CitedPage {
    pub url: String,
    pub citations: u32,
}

#[derive(Debug, Clone, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Day {
    pub day: String,
    pub answers: u32,
    pub brand_mentioned: u32,
    pub visibility_score: Option<f64>,
}

#[derive(Debug, Clone, Deserialize, PartialEq, Default)]
#[serde(default)]
pub struct Searched {
    pub query: String,
    pub answers: u32,
}

#[derive(Debug, Clone, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Gap {
    pub prompt: String,
    pub competitors_named: Vec<String>,
    pub sources_cited: Vec<String>,
    pub closest_own_page: Option<String>,
}

/// A source type as a person reads it.
pub fn source_kind(kind: &str) -> &'static str {
    match kind {
        "OWNED_SITE" => "Your site",
        "REVIEW_SITE" => "Review site",
        "FORUM" => "Forum",
        "VIDEO" => "Video",
        "SOCIAL" => "Social",
        "WIKI" => "Wiki",
        "DIRECTORY" => "Directory",
        "NEWS" => "News",
        "GOVERNMENT" => "Government",
        "EDUCATION" => "Education",
        "DOCUMENTATION" => "Docs",
        "BLOG" => "Blog",
        "COMPARISON" => "Comparison",
        _ => "Website",
    }
}

impl Client {
    pub fn ai_search(&self, business: &str, days: u32) -> ApiResult<AiSearch> {
        self.get(&format!("/api/businesses/{}/ai-search?days={days}", enc(business)))
    }

    pub fn ai_search_run(&self, business: &str) -> ApiResult<()> {
        self.post::<Value>(&format!("/api/businesses/{}/ai-search/run", enc(business)), serde_json::json!({})).map(|_| ())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_page_and_an_empty_one() {
        let page: AiSearch = serde_json::from_value(serde_json::json!({
            "brand": "Mercury", "competitors": ["Brex"], "competitorDomains": { "Brex": "brex.com" }, "competitorsFound": [{ "name": "Rho", "answers": 8, "domain": "rho.co" }], "days": 28,
            "engines": [{ "id": "6f1c2a40-5e0b-4c8e-9a51-0b7e1a6c0001", "label": "Codex (gpt-5.5)", "model": "gpt-5.5", "driver": "codex" }],
            "tracking": { "enabled": true, "running": false, "lastRunAt": null, "prompts": ["What is the best bank?"], "promptsFrom": "question set", "dailyLimit": 120 },
            "report": { "answers": 2, "headline": { "visibilityScore": 45, "mentioned": { "n": 1, "d": 2, "share": 50.0 }, "averagePosition": 2.0, "answersCitingOwnSite": { "n": 0, "d": 2, "share": 0.0 }, "negativeMentions": 0 },
                "engines": [], "shareOfVoice": [{ "brand": "Brex", "isBusiness": false, "visibilityScore": 90, "answers": { "n": 2, "d": 2, "share": 100.0 }, "shareOfMentions": { "n": 2, "d": 3, "share": 66.7 }, "namedFirst": 2, "negativeCues": 0 }],
                "perQuestion": [{ "prompt": "What is the best bank?", "answers": 2, "visibilityScore": 45, "brandMentioned": { "n": 1, "d": 2, "share": 50.0 }, "averagePosition": 2.0, "competitors": { "Brex": 2 }, "engines": ["x"], "cited": ["nerdwallet.com"] }],
                "citations": { "total": 3, "ownSite": { "n": 0, "d": 3, "share": 0.0 }, "competitorSites": { "n": 1, "d": 3, "share": 33.3 }, "bySourceType": { "REVIEW_SITE": 2 }, "topDomains": [{ "domain": "nerdwallet.com", "citations": 2, "owner": "OTHER", "sourceType": "REVIEW_SITE", "competitor": null }], "topPages": [] },
                "trend": [{ "day": "2026-12-01", "answers": 2, "brandMentioned": 1, "visibilityScore": 45 }], "fanOut": [{ "query": "best startup bank", "answers": 2 }],
                "contentGaps": [{ "prompt": "Best alternatives to Brex?", "competitorsNamed": ["Ramp"], "sourcesCited": ["forbes.com"], "closestOwnPage": null, "ownPagesChecked": 0 }] },
            "method": "…"
        }))
        .expect("page");
        assert_eq!(page.competitors_found[0].domain.as_deref(), Some("rho.co"));
        assert_eq!(page.competitor_domain("BREX"), Some("brex.com"));
        assert_eq!(page.competitor_domain("Rho"), Some("rho.co"));
        assert_eq!(page.competitor_domain("NerdWallet"), None);
        assert_eq!(page.official_host("BREX").as_deref(), Some("brex.com"));
        assert_eq!(page.official_host("NerdWallet").as_deref(), Some("nerdwallet.com"));
        assert_eq!(page.official_host("Rho").as_deref(), Some("rho.co"));
        let r = page.report.expect("report");
        assert_eq!(r.headline.visibility_score, Some(45.0));
        assert_eq!(r.per_question[0].competitors.get("Brex"), Some(&2));
        assert_eq!(source_kind(&r.citations.top_domains[0].source_type), "Review site");
        let empty: AiSearch = serde_json::from_value(serde_json::json!({ "brand": "X", "tracking": { "enabled": false }, "report": null })).expect("empty");
        assert!(empty.report.is_none() && !empty.tracking.enabled);
        assert!(empty.competitor_domains.is_empty());
    }
}
