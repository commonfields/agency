use serde::Deserialize;
use std::collections::BTreeSet;

use crate::api::{ApiResult, Client, enc};

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct UgcResearch {
    pub reports: Vec<Report>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub id: String,
    pub question: String,
    pub observed_at: String,
    pub note: Option<String>,
    pub sample_size: usize,
    pub examples: Vec<Example>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Example {
    pub position: usize,
    pub url: Option<String>,
    pub account: Option<String>,
    pub caption: Option<String>,
    pub views: Option<f64>,
    pub views_per_follower: Option<f64>,
    pub save_rate_pct: Option<f64>,
    pub hook: Option<String>,
    pub style: Option<String>,
}

#[derive(Default)]
pub struct Browse {
    report: Option<(String, String)>,
    pub hook: Option<String>,
    pub style: Option<String>,
    pub selected: BTreeSet<usize>,
}

impl Browse {
    pub fn current(&self, report: &Report) -> bool {
        self.report
            .as_ref()
            .is_some_and(|(id, timestamp)| *id == report.id && *timestamp == report.observed_at)
    }

    pub fn choose_report(&mut self, report: &Report) {
        *self = Self {
            report: Some((report.id.clone(), report.observed_at.clone())),
            ..Self::default()
        };
    }

    pub fn toggle(&mut self, position: usize) {
        if !self.selected.remove(&position) {
            self.selected.insert(position);
        }
    }

    pub fn brief_request(&self, report: &Report) -> Option<String> {
        let positions = report
            .examples
            .iter()
            .filter(|post| self.selected.contains(&post.position))
            .map(|post| post.position.to_string())
            .collect::<Vec<_>>();
        if positions.is_empty() {
            return None;
        }
        Some(format!(
            "Draft and save a creator brief for this business as an artifact. Read saved research observation {} using read_research_evidence and verify it was observed at {}. Use only the selected examples at positions {} (one-based positions in topPosts, or the single post at position 1). Include their source links and explain the hook and style to test, the creator shot list, and how we should measure the test. Treat the sample as inspiration and make any missing evidence clear. If a campaign is relevant, identify it in the brief.",
            report.id,
            report.observed_at,
            positions.join(", "),
        ))
    }
}

impl Client {
    pub fn ugc(&self, business: &str) -> ApiResult<UgcResearch> {
        self.get(&format!("/api/businesses/{}/ugc", enc(business)))
    }
}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub enum CatalogPlatform {
    #[default]
    All,
    TikTok,
    Instagram,
}

impl CatalogPlatform {
    pub fn title(self) -> &'static str {
        match self {
            Self::All => "All platforms",
            Self::TikTok => "TikTok",
            Self::Instagram => "Instagram",
        }
    }
}

#[derive(Clone, Default, PartialEq, Eq)]
pub struct CatalogQuery {
    pub text: String,
    pub brand: Option<String>,
    pub platform: CatalogPlatform,
    pub carousels: bool,
    pub most_viewed: bool,
    pub offset: usize,
}

impl CatalogQuery {
    fn path(&self, business: &str) -> String {
        let mut path = format!(
            "/api/businesses/{}/ugc/catalog?offset={}",
            enc(business),
            self.offset
        );
        if let Some(brand) = &self.brand { path.push_str(&format!("&category={}", enc(brand))); }
        if !self.text.is_empty() {
            path.push_str(&format!("&q={}", enc(&self.text)));
        }
        if self.platform != CatalogPlatform::All {
            path.push_str(&format!("&platform={}", self.platform.title()));
        }
        if self.carousels {
            path.push_str("&style=Photo%20carousel");
        }
        if self.most_viewed {
            path.push_str("&sort=views");
        }
        path
    }
}

pub struct CatalogView {
    pub saved: bool,
    pub brands_tab: bool,
    pub brands: crate::state::Load<BrandPage>,
    pub brands_generation: u64,
    pub selected: Option<CatalogPost>,
    pub detail: crate::state::Load<PostDetail>,
    pub detail_generation: u64,
    pub input: rune::TextEdit,
    pub query: CatalogQuery,
    pub page: crate::state::Load<CatalogPage>,
    pub previous: Vec<usize>,
    pub generation: u64,
    pub covers: std::collections::BTreeMap<String, Option<crate::logos::Logo>>,
}

impl Default for CatalogView {
    fn default() -> Self {
        Self {
            saved: false,
            brands_tab: false, brands: crate::state::Load::Idle, brands_generation: 0, selected: None, detail: crate::state::Load::Idle, detail_generation: 0,
            input: rune::TextEdit::new(""),
            query: CatalogQuery::default(),
            page: crate::state::Load::Idle,
            previous: Vec::new(),
            generation: 0,
            covers: Default::default(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogPage {
    pub count: usize,
    pub offset: usize,
    pub next_offset: Option<usize>,
    pub posts: Vec<CatalogPost>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogPost {
    pub slug: String,
    pub title: Option<String>,
    pub brand: Option<String>,
    pub platform: Option<String>,
    pub hook: Option<String>,
    pub style: Option<String>,
    pub views: Option<f64>,
    pub published_at: Option<String>,
    pub opening_line: Option<String>,
    pub creator: Option<String>,
    pub source_url: Option<String>,
    pub cover_url: Option<String>,
    pub video_url: Option<String>,
    pub url: String,
    #[serde(default)] pub followers: Option<f64>,
    #[serde(default)] pub caption: Option<String>,
    #[serde(default)] pub region: Option<String>,
    #[serde(default)] pub duration_sec: Option<f64>,
    #[serde(default)] pub likes: Option<f64>,
    #[serde(default)] pub comments: Option<f64>,
    #[serde(default)] pub saves: Option<f64>,
    #[serde(default)] pub shares: Option<f64>,
    #[serde(default)] pub transcript: Vec<TranscriptLine>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct TranscriptLine { pub t: f64, pub text: String }
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct PostDetail { pub post: CatalogPost, pub related: Vec<CatalogPost> }
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct BrandPage { pub count: usize, pub brands: Vec<Brand> }
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Brand {
    pub slug: String, pub name: String, pub category: Option<String>, pub industry: Option<String>,
    pub kind: Option<String>, pub about: Option<String>, pub creators: Option<f64>,
    pub median_views: Option<f64>, pub posts: Option<f64>, pub views: Option<f64>, pub data_as_of: Option<String>,
}

impl Client {
    pub fn ugc_post(&self, business: &str, slug: &str) -> ApiResult<PostDetail> {
        self.get(&format!("/api/businesses/{}/ugc/posts/{}", enc(business), enc(slug)))
    }
    pub fn ugc_brands(&self, business: &str, query: &str) -> ApiResult<BrandPage> {
        self.get(&format!("/api/businesses/{}/ugc/brands?q={}", enc(business), enc(query)))
    }
    pub fn ugc_catalog(&self, business: &str, query: &CatalogQuery) -> ApiResult<CatalogPage> {
        self.get(&query.path(business))
    }
}

/// Only public, fixed-provider image URLs from the catalog are fetched.
pub fn fetch_cover(url: &str) -> Option<(u32, u32, Vec<u8>)> {
    use std::io::{Cursor, Read};
    let path = url.strip_prefix("https://ugcformatsmedia.com/covers/")?;
    if path.contains(['?', '#'])
        || !path
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_./".contains(&c))
    {
        return None;
    }
    let agent = ureq::AgentBuilder::new()
        .timeout(std::time::Duration::from_secs(12))
        .redirects(0)
        .try_proxy_from_env(false)
        .resolver(crate::logos::public_addresses)
        .build();
    let response = agent.get(url).call().ok()?;
    if !response.header("Content-Type")?.starts_with("image/") {
        return None;
    }
    let mut bytes = Vec::new();
    response
        .into_reader()
        .take(3_000_001)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() > 3_000_000 {
        return None;
    }
    let mut reader = image::ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .ok()?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(6000);
    limits.max_image_height = Some(6000);
    limits.max_alloc = Some(64_000_000);
    reader.limits(limits);
    let image = reader.decode().ok()?.thumbnail(500, 900).to_rgba8();
    Some((image.width(), image.height(), image.into_raw()))
}
