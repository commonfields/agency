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

/// Which part of the library the UGC page shows, as the reference's sidebar lists them.
#[derive(Clone, Copy, Default, PartialEq, Eq, Debug)]
pub enum Section {
    #[default]
    Posts,
    Brands,
    Creators,
    Working,
    Saved,
}

#[derive(Clone, Copy, Default, PartialEq, Eq, Debug)]
pub enum Sort {
    #[default]
    Newest,
    Views,
    Reach,
}

impl Sort {
    pub const ALL: [Sort; 3] = [Sort::Newest, Sort::Views, Sort::Reach];
    pub fn title(self) -> &'static str {
        match self { Sort::Newest => "Newest", Sort::Views => "Most viewed", Sort::Reach => "Best reach" }
    }
    fn param(self) -> &'static str {
        match self { Sort::Newest => "newest", Sort::Views => "views", Sort::Reach => "reach" }
    }
}

/// One filter of the post library. Each maps to the library's own parameter.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Facet {
    /// Videos or carousels (`type`).
    PostType,
    /// Apps or physical products (`kind`).
    BrandType,
    Platform,
    Industry,
    Hook,
    Style,
    /// Creator size (`creator`), for example "Nano (<10K)".
    CreatorSize,
    /// One brand, by its exact name (`category`).
    Brand,
}

impl Facet {
    fn param(self) -> &'static str {
        match self {
            Facet::PostType => "type", Facet::BrandType => "kind", Facet::Platform => "platform", Facet::Industry => "industry",
            Facet::Hook => "hookType", Facet::Style => "style", Facet::CreatorSize => "creator", Facet::Brand => "category",
        }
    }
    /// The name shown for a value: the library's own, except the two fixed pairs.
    pub fn value_title(self, value: &str) -> String {
        match (self, value) {
            (Facet::PostType, "video") => "Videos".into(),
            (Facet::PostType, "carousel") => "Carousels".into(),
            (Facet::BrandType, "app") => "Apps".into(),
            (Facet::BrandType, "product") => "Physical products".into(),
            _ => value.to_string(),
        }
    }
}

#[derive(Clone, Default, PartialEq, Eq, Debug)]
pub struct CatalogQuery {
    pub text: String,
    /// At most one value per filter, as the library takes them.
    pub filters: Vec<(Facet, String)>,
    pub sort: Sort,
}

impl CatalogQuery {
    pub fn get(&self, facet: Facet) -> Option<&str> {
        self.filters.iter().find(|(f, _)| *f == facet).map(|(_, v)| v.as_str())
    }
    /// Picks a value, or clears it when it is already picked.
    pub fn toggle(&mut self, facet: Facet, value: &str) {
        let same = self.get(facet) == Some(value);
        self.filters.retain(|(f, _)| *f != facet);
        if !same {
            self.filters.push((facet, value.to_string()));
        }
    }
    pub fn clear(&mut self, facet: Facet) {
        self.filters.retain(|(f, _)| *f != facet);
    }
    pub fn is_filtered(&self) -> bool {
        !self.filters.is_empty() || !self.text.is_empty()
    }
    pub fn path(&self, business: &str, refresh: bool) -> String {
        let mut path = format!("/api/businesses/{}/ugc/catalog?sort={}", enc(business), self.sort.param());
        if !self.text.is_empty() {
            path.push_str(&format!("&q={}", enc(&self.text)));
        }
        for (facet, value) in &self.filters {
            path.push_str(&format!("&{}={}", facet.param(), enc(value)));
        }
        if refresh {
            path.push_str("&refresh=1");
        }
        path
    }
}

pub struct CatalogView {
    pub section: Section,
    pub query: CatalogQuery,
    pub input: rune::TextEdit,
    pub page: crate::state::Load<CatalogPage>,
    /// The last page shown, kept while a new one loads so the grid never empties.
    pub shown: Option<CatalogPage>,
    pub generation: u64,
    /// Filter groups opened past their first few values.
    pub expanded: BTreeSet<&'static str>,
    pub brands: crate::state::Load<BrandPage>,
    pub brands_generation: u64,
    pub brand_input: rune::TextEdit,
    pub creators: crate::state::Load<CreatorPage>,
    pub creators_generation: u64,
    pub creator_input: rune::TextEdit,
    pub creator_offsets: Vec<usize>,
    pub selected: Option<CatalogPost>,
    pub detail: crate::state::Load<PostDetail>,
    pub detail_generation: u64,
    /// Slugs saved as research from this page, and the one being saved.
    pub saved_posts: BTreeSet<String>,
    pub saving: Option<String>,
    pub working: crate::state::Load<Working>,
    pub working_generation: u64,
    pub watch_input: rune::TextEdit,
    /// Index into [`WATCH_KINDS`].
    pub watch_kind: usize,
    pub watch_busy: bool,
    /// Pictures by address, kept across searches so a filter never fetches the same picture twice.
    pub covers: std::collections::BTreeMap<String, Option<crate::logos::Logo>>,
    pub covers_failed: BTreeSet<String>,
}

impl Default for CatalogView {
    fn default() -> Self {
        Self {
            section: Section::Posts,
            query: CatalogQuery::default(),
            input: rune::TextEdit::new(""),
            page: crate::state::Load::Idle,
            shown: None,
            generation: 0,
            expanded: BTreeSet::new(),
            brands: crate::state::Load::Idle,
            brands_generation: 0,
            brand_input: rune::TextEdit::new(""),
            creators: crate::state::Load::Idle,
            creators_generation: 0,
            creator_input: rune::TextEdit::new(""),
            creator_offsets: Vec::new(),
            selected: None,
            detail: crate::state::Load::Idle,
            detail_generation: 0,
            saved_posts: BTreeSet::new(),
            saving: None,
            working: crate::state::Load::Idle,
            working_generation: 0,
            watch_input: rune::TextEdit::new(""),
            watch_kind: 2,
            watch_busy: false,
            covers: Default::default(),
            covers_failed: BTreeSet::new(),
        }
    }
}

impl CatalogView {
    pub fn cover(&self, url: Option<&String>) -> Option<&rune::Pixels> {
        url.and_then(|u| self.covers.get(u)).and_then(|c| c.as_ref()).and_then(|c| c.pixels())
    }
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct FacetCount {
    pub value: String,
    pub count: f64,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Facets {
    pub category: Vec<FacetCount>,
    pub topic: Vec<FacetCount>,
    pub industry: Vec<FacetCount>,
    pub platform: Vec<FacetCount>,
    pub hook_type: Vec<FacetCount>,
    pub style: Vec<FacetCount>,
    pub creator: Vec<FacetCount>,
}

impl Facets {
    pub fn of(&self, facet: Facet) -> &[FacetCount] {
        match facet {
            Facet::Platform => &self.platform,
            Facet::Industry => &self.industry,
            Facet::Hook => &self.hook_type,
            Facet::Style => &self.style,
            Facet::CreatorSize => &self.creator,
            Facet::Brand => &self.category,
            Facet::PostType | Facet::BrandType => &[],
        }
    }
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogPage {
    pub count: f64,
    pub posts: Vec<CatalogPost>,
    #[serde(default)]
    pub facets: Facets,
    #[serde(default)]
    pub limited: bool,
    #[serde(default)]
    pub cached_at: Option<String>,
    #[serde(default)]
    pub stale: bool,
    /// The library is still answering for the first time; ask again shortly.
    #[serde(default)]
    pub pending: bool,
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
    #[serde(default)] pub topic: Option<String>,
    #[serde(default)] pub industry: Option<String>,
    #[serde(default)] pub creator_size: Option<String>,
    #[serde(default)] pub sound: Option<String>,
    #[serde(default)] pub hashtags: Vec<String>,
    #[serde(default)] pub engagement_rate_pct: Option<f64>,
    #[serde(default)] pub save_rate_pct: Option<f64>,
    #[serde(default)] pub views_per_follower: Option<f64>,
    #[serde(default)] pub view_multiple: Option<f64>,
}

impl CatalogPost {
    pub fn is_carousel(&self) -> bool {
        self.style.as_deref() == Some("Photo carousel")
    }
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct TranscriptLine { pub t: f64, pub text: String }
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct PostDetail { pub post: CatalogPost, #[serde(default)] pub related: Vec<CatalogPost> }
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct BrandPage { pub count: f64, pub brands: Vec<Brand>, #[serde(default)] pub stale: bool }
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Brand {
    pub slug: String, pub name: String, pub category: Option<String>, pub industry: Option<String>,
    pub kind: Option<String>, pub about: Option<String>, pub creators: Option<f64>,
    pub median_views: Option<f64>, pub posts: Option<f64>, pub views: Option<f64>, pub data_as_of: Option<String>,
    #[serde(default)] pub logo_url: Option<String>,
    #[serde(default)] pub median_save_rate_pct: Option<f64>,
}
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatorPage { pub count: f64, pub offset: usize, pub next_offset: Option<usize>, pub creators: Vec<Creator>, #[serde(default)] pub stale: bool }
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Creator {
    pub handle: String, pub platform: Option<String>, pub profile_url: Option<String>, pub followers: Option<f64>, pub size: Option<String>,
    pub category: Option<String>, pub region: Option<String>, pub bio: Option<String>, pub photo_url: Option<String>,
    pub posts: Option<f64>, pub views: Option<f64>, pub views_per_post: Option<f64>,
}
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Saved { pub observation_id: String }

pub const WATCH_KINDS: [&str; 5] = ["tiktok_account", "instagram_account", "tiktok_search", "meta_page", "google_domain"];
pub fn watch_kind_title(kind: &str) -> &'static str {
    match kind {
        "tiktok_account" => "TikTok account",
        "instagram_account" => "Instagram account",
        "tiktok_search" => "TikTok search",
        "meta_page" => "Meta ad page",
        "google_domain" => "Google ads domain",
        _ => "Watch",
    }
}
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Watch {
    pub id: String, pub kind: String, pub target: String, pub enabled: bool,
    pub last_status: Option<String>, pub last_error: Option<String>,
}
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FormatStage {
    pub hook: String, pub accounts: f64, pub posts: f64, pub median_multiple: Option<f64>, pub stage: String,
}
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LongAd {
    pub id: String, pub network: String, pub advertiser: Option<String>, pub url: Option<String>,
    pub text: Option<String>, pub creator: Option<String>, pub days: f64, pub running: bool,
}
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Working {
    pub watches: Vec<Watch>,
    pub outliers: Vec<CatalogPost>,
    pub stages: Vec<FormatStage>,
    pub ads: Vec<LongAd>,
}

impl Client {
    pub fn ugc_post(&self, business: &str, slug: &str) -> ApiResult<PostDetail> {
        self.get(&format!("/api/businesses/{}/ugc/posts/{}", enc(business), enc(slug)))
    }
    pub fn ugc_save(&self, business: &str, slug: &str) -> ApiResult<Saved> {
        self.post(&format!("/api/businesses/{}/ugc/posts/{}/save", enc(business), enc(slug)), serde_json::json!({}))
    }
    pub fn ugc_brands(&self, business: &str, query: &str) -> ApiResult<BrandPage> {
        self.get(&format!("/api/businesses/{}/ugc/brands?q={}", enc(business), enc(query)))
    }
    pub fn ugc_creators(&self, business: &str, query: &str, offset: usize) -> ApiResult<CreatorPage> {
        self.get(&format!("/api/businesses/{}/ugc/creators?q={}&offset={offset}", enc(business), enc(query)))
    }
    pub fn ugc_catalog(&self, business: &str, query: &CatalogQuery, refresh: bool) -> ApiResult<CatalogPage> {
        self.get(&query.path(business, refresh))
    }
    pub fn ugc_working(&self, business: &str) -> ApiResult<Working> {
        self.get(&format!("/api/businesses/{}/ugc/working", enc(business)))
    }
    pub fn ugc_watch(&self, business: &str, path: &str, body: serde_json::Value) -> ApiResult<Working> {
        self.post(&format!("/api/businesses/{}/ugc/{path}", enc(business)), body)
    }
}

/// Compact counts as the library shows them: 26.6K, 3.7M.
pub fn compact(n: f64) -> String {
    let (v, unit) = if n >= 1e9 { (n / 1e9, "B") } else if n >= 1e6 { (n / 1e6, "M") } else if n >= 1e3 { (n / 1e3, "K") } else { return format!("{n:.0}") };
    let s = if v >= 100.0 { format!("{v:.0}") } else { format!("{v:.1}") };
    format!("{}{unit}", s.trim_end_matches(".0"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_filter_is_one_value_per_group_and_a_second_press_clears_it() {
        let mut q = CatalogQuery::default();
        q.toggle(Facet::Hook, "Tutorial");
        q.toggle(Facet::Hook, "Listicle");
        q.toggle(Facet::PostType, "carousel");
        assert_eq!(q.get(Facet::Hook), Some("Listicle"));
        q.toggle(Facet::PostType, "carousel");
        assert_eq!(q.get(Facet::PostType), None);
        q.text = "skin & care".into();
        q.sort = Sort::Reach;
        assert_eq!(q.path("b", true), "/api/businesses/b/ugc/catalog?sort=reach&q=skin%20%26%20care&hookType=Listicle&refresh=1");
    }

    #[test]
    fn counts_read_as_the_library_writes_them() {
        assert_eq!(compact(950.0), "950");
        assert_eq!(compact(26_600.0), "26.6K");
        assert_eq!(compact(3_000_000.0), "3M");
        assert_eq!(compact(541_100.0), "541K");
    }
}

/// Covers stay on the platform post. The desktop does not fetch remote images.
pub fn fetch_cover(_url: &str) -> Option<(u32, u32, Vec<u8>)> {
    None
}
