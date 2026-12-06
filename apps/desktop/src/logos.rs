//! A business's logo: the icon its own website declares, drawn in place of the
//! lettered tile once it has loaded. When that site will not return an icon,
//! the icon published for that exact domain is used instead.

use std::io;
use std::net::{IpAddr, SocketAddr, ToSocketAddrs};
use std::time::Duration;

/// Every logo is kept at this many pixels a side: sharp at a 36 pt mark on a
/// Retina screen, and the same for every business so they sit alike.
const SIDE: u32 = 128;
/// An icon file larger than this is not an icon.
const MAX_BYTES: u64 = 1 << 20;
/// A normal browser. A short custom agent is refused by several company sites,
/// so their official icon never arrives and the letter tile stays.
const BROWSER: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/// A logo ready to draw. Decoded through Rune's image cache it carries its
/// mips, so it shrinks to a 16 pt mark as smoothly as it shows at 36 pt:
/// without them a fine line drawing (Mercury's) broke up into stray pixels.
/// Without a cache (tests), the pixels as they are.
#[derive(Clone)]
pub enum Logo {
    Decoded(rune::Image),
    Raw(rune::Pixels),
}

impl std::fmt::Debug for Logo {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self { Logo::Decoded(_) => "Logo::Decoded", Logo::Raw(_) => "Logo::Raw" })
    }
}

impl Logo {
    pub fn new(cache: Option<&rune::ImageCache>, w: u32, h: u32, rgba: Vec<u8>) -> Logo {
        match cache {
            Some(c) => Logo::Decoded(c.rgba(w, h, rgba)),
            None => {
                let px = rune::Pixels::new();
                px.set(w, h, rgba);
                Logo::Raw(px)
            }
        }
    }

    /// The pixels, once they can be drawn.
    pub fn pixels(&self) -> Option<&rune::Pixels> {
        match self {
            Logo::Decoded(i) => (i.is_ready() && i.error().is_none()).then(|| i.pixels()),
            Logo::Raw(p) => Some(p),
        }
    }
}

/// Where to look, best first: the icon the homepage declared, then the
/// places sites keep one when a page declares none (the large touch icons
/// before the small favicon).
pub fn candidates(website: Option<&str>, icon: Option<&str>) -> Vec<String> {
    let mut out: Vec<String> = icon.filter(|u| u.starts_with("https://") || u.starts_with("http://")).map(str::to_string).into_iter().collect();
    if let Some(origin) = website.and_then(origin) {
        for path in ["/apple-touch-icon.png", "/apple-icon.png", "/icon.png", "/favicon.ico"] {
            let u = format!("{origin}{path}");
            if !out.contains(&u) {
                out.push(u);
            }
        }
    }
    out
}

/// "https://www.ramp.com/pricing" as "ramp.com", for a source's site icon.
pub fn host(url: &str) -> Option<String> {
    let rest = url.split_once("://")?.1;
    let host = rest.split(['/', '?', '#']).next()?.rsplit('@').next()?.split(':').next()?.to_ascii_lowercase();
    let host = host.strip_prefix("www.").unwrap_or(&host).to_string();
    (host.contains('.')).then_some(host)
}

/// The key a site's icon is kept under, beside the businesses' logos.
pub fn site_key(host: &str) -> String {
    format!("site:{host}")
}

/// "https://ramp.com/pricing" as "https://ramp.com".
fn origin(url: &str) -> Option<String> {
    let (scheme, rest) = url.split_once("://")?;
    if scheme != "https" && scheme != "http" {
        return None;
    }
    let host = rest.split(['/', '?', '#']).next().filter(|h| !h.is_empty())?;
    Some(format!("{scheme}://{host}"))
}

/// The sharpest of the candidates that read as an image (the largest one),
/// as a square `SIDE` pixels a side.
pub fn fetch(urls: &[String]) -> Option<(u32, u32, Vec<u8>)> {
    let agent = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(8))
        .redirects(4)
        .try_proxy_from_env(false)
        .resolver(public_addresses)
        .build();
    // The icons the home page declares come first, as a browser reads them: many sites keep
    // none at the usual paths, or a different image there.
    let usual = ["/apple-touch-icon.png", "/apple-icon.png", "/icon.png", "/favicon.ico"];
    let is_usual = |u: &str| usual.iter().any(|p| u.ends_with(p));
    // An icon the business set stays first.
    let mut all: Vec<String> = urls.iter().filter(|u| !is_usual(u)).cloned().collect();
    if let Some(o) = urls.iter().find(|u| is_usual(u)).and_then(|u| origin(u)) {
        for d in declared(&agent, &o) {
            if !all.contains(&d) {
                all.push(d);
            }
        }
    }
    for u in urls {
        if !all.contains(u) {
            all.push(u.clone());
        }
    }
    let mut best: Option<image::RgbaImage> = None;
    for u in &all {
        let Some(img) = read_icon(&agent, u, true) else { continue };
        let side = |i: &image::RgbaImage| i.width().min(i.height());
        if best.as_ref().is_none_or(|b| side(&img) > side(b)) {
            best = Some(img);
        }
        if best.as_ref().is_some_and(|b| side(b) >= SIDE) {
            break;
        }
    }
    // The site handed over an icon. Otherwise use the icon published for that
    // domain: the homepage often answers "Access Denied" and leaves the letter tile.
    let best = best.or_else(|| urls.iter().find_map(|u| host(u)).and_then(|h| published(&agent, &h)));
    let logo = finish(&best?);
    Some((logo.width(), logo.height(), logo.into_raw()))
}

/// The icon a browser shows for `host`, from the copy published for that domain.
fn published(agent: &ureq::Agent, host: &str) -> Option<image::RgbaImage> {
    if host.is_empty() || host.contains(['/', '?', ' ']) {
        return None;
    }
    let url = format!("https://www.google.com/s2/favicons?domain={host}&sz={SIDE}");
    read_icon(agent, &url, false)
}

fn read_icon(agent: &ureq::Agent, url: &str, own_site: bool) -> Option<image::RgbaImage> {
    let r = agent.get(url).set("User-Agent", BROWSER).call().ok()?;
    let landed = r.get_url().to_string();
    // A path redirected off the site is someone else's image: github.com/icon.png
    // lands on a user's avatar. The published-icon host is the one exception.
    if own_site && !same_site(url, &landed) {
        return None;
    }
    if !own_site && !landed.contains("google.com/") && !landed.contains("gstatic.com/") {
        return None;
    }
    let mut bytes = Vec::new();
    std::io::Read::read_to_end(&mut std::io::Read::take(r.into_reader(), MAX_BYTES), &mut bytes).ok()?;
    decode(&bytes)
}

// Check the addresses used for the connection, including redirects and icon links.
pub(crate) fn public_addresses(host: &str) -> io::Result<Vec<SocketAddr>> {
    let addresses: Vec<_> = host
        .to_socket_addrs()?
        .filter(|addr| public_ip(addr.ip()))
        .collect();
    if addresses.is_empty() {
        return Err(io::Error::new(io::ErrorKind::PermissionDenied, "Logo host has no public address"));
    }
    Ok(addresses)
}

fn public_ip(addr: IpAddr) -> bool {
    match addr {
        IpAddr::V4(addr) => !matches!(addr.octets(),
            [0 | 10 | 127 | 224..=255, ..]
            | [100, 64..=127, ..]
            | [169, 254, ..]
            | [172, 16..=31, ..]
            | [192, 0, 0 | 2, _]
            | [192, 88, 99, _]
            | [192, 168, ..]
            | [198, 18 | 19, ..]
            | [198, 51, 100, _]
            | [203, 0, 113, _]),
        IpAddr::V6(addr) => {
            if let Some(mapped) = addr.to_ipv4_mapped() {
                return public_ip(IpAddr::V4(mapped));
            }
            matches!(addr.segments(), [0x2000..=0x3fff, ..])
                && !matches!(addr.segments(),
                    [0x2001, 0..=0x1ff | 0x0db8, ..] | [0x2002, ..] | [0x3fff, ..])
        }
    }
}

#[test]
fn logo_resolution_allows_only_public_addresses() {
    for host in ["127.0.0.1:80", "100.64.0.1:80", "169.254.169.254:80", "192.168.1.1:80",
        "[::1]:80", "[::ffff:127.0.0.1]:80", "[fd00::1]:80", "[fe80::1]:80"] {
        assert_eq!(public_addresses(host).unwrap_err().kind(), io::ErrorKind::PermissionDenied, "{host}");
    }
    for host in ["8.8.8.8:443", "[2606:4700:4700::1111]:443"] {
        assert_eq!(public_addresses(host).unwrap(), vec![host.parse::<SocketAddr>().unwrap()]);
    }
}

/// The icons a site's home page declares in its `<link rel="…icon…">` tags, the
/// apple-touch icons (the large ones) first, as absolute URLs. SVG is left out: it is not
/// decoded here.
fn declared(agent: &ureq::Agent, origin: &str) -> Vec<String> {
    let Ok(r) = agent.get(&format!("{origin}/")).set("User-Agent", BROWSER).set("Accept", "text/html").call() else { return Vec::new() };
    let mut html = String::new();
    if std::io::Read::read_to_string(&mut std::io::Read::take(r.into_reader(), 512 * 1024), &mut html).is_err() {
        return Vec::new();
    }
    icon_links(&html, origin)
}

/// The icon links in `html`, resolved against `origin`, apple-touch icons first.
pub(crate) fn icon_links(html: &str, origin: &str) -> Vec<String> {
    let lower = html.to_ascii_lowercase();
    let attr = |tag: &str, tag_lower: &str, name: &str| -> Option<String> {
        let at = tag_lower.find(&format!("{name}="))? + name.len() + 1;
        let rest = &tag[at..];
        let (quote, rest) = match rest.chars().next()? {
            q @ ('"' | '\'') => (q, &rest[1..]),
            _ => (' ', rest),
        };
        let end = rest.find(|c: char| c == quote || (quote == ' ' && c == '>')).unwrap_or(rest.len());
        Some(rest[..end].trim().replace("&amp;", "&"))
    };
    let (mut touch, mut plain) = (Vec::new(), Vec::new());
    let mut from = 0;
    while let Some(i) = lower[from..].find("<link") {
        let start = from + i;
        let end = lower[start..].find('>').map(|e| start + e).unwrap_or(lower.len());
        let (tag, tag_lower) = (&html[start..end], &lower[start..end]);
        from = end;
        let Some(rel) = attr(tag, tag_lower, "rel") else { continue };
        let rel = rel.to_ascii_lowercase();
        if !rel.split_whitespace().any(|w| w.contains("icon")) || rel.contains("mask-icon") {
            continue;
        }
        let Some(href) = attr(tag, tag_lower, "href") else { continue };
        if href.is_empty() || href.starts_with("data:") || href.to_ascii_lowercase().split('?').next().is_some_and(|p| p.ends_with(".svg")) {
            continue;
        }
        let url = if href.starts_with("https://") || href.starts_with("http://") {
            href
        } else if let Some(rest) = href.strip_prefix("//") {
            format!("https://{rest}")
        } else if href.starts_with('/') {
            format!("{origin}{href}")
        } else {
            format!("{origin}/{href}")
        };
        let list = if rel.contains("apple-touch-icon") { &mut touch } else { &mut plain };
        if !list.contains(&url) {
            list.push(url);
        }
    }
    touch.extend(plain);
    touch
}

/// The site a URL belongs to: its host's last two labels ("www.github.com" as "github.com").
fn site(url: &str) -> Option<String> {
    let h = host(url)?;
    let labels: Vec<&str> = h.split('.').collect();
    Some(labels[labels.len().saturating_sub(2)..].join("."))
}

/// Whether `to` (where a request ended up) is still the site `from` asked.
fn same_site(from: &str, to: &str) -> bool {
    match (site(from), site(to)) {
        (Some(a), Some(b)) => a == b,
        _ => false,
    }
}

fn decode(bytes: &[u8]) -> Option<image::RgbaImage> {
    let img = image::load_from_memory(bytes).ok()?;
    // A 1-pixel placeholder or a tracking image is not a logo.
    if img.width() < 16 || img.height() < 16 {
        return None;
    }
    Some(img.into_rgba8())
}

/// The icon as a logo: a full square, its empty margin trimmed to the same
/// padding every logo has, at `SIDE` pixels. Only a tiny favicon (24 pixels
/// or less, drawn pixel by pixel) is enlarged in whole steps to keep it crisp;
/// anything larger is resampled smoothly, as stepping it made it blocky.
pub fn finish(img: &image::RgbaImage) -> image::RgbaImage {
    use image::imageops::{FilterType, resize};
    let backed = on_dark_if_light(img);
    let sq = padded(&squared(&backed));
    let n = sq.width();
    if n == SIDE {
        return sq;
    }
    if n > SIDE {
        return resize(&sq, SIDE, SIDE, FilterType::Lanczos3);
    }
    if n > 24 {
        return resize(&sq, SIDE, SIDE, FilterType::Lanczos3);
    }
    let whole = (SIDE / n).max(1);
    let crisp = if whole > 1 { resize(&sq, n * whole, n * whole, FilterType::Nearest) } else { sq };
    if crisp.width() == SIDE { crisp } else { resize(&crisp, SIDE, SIDE, FilterType::CatmullRom) }
}

/// A white mark on a clear background (made for dark pages) would vanish on the white
/// tile every logo sits on, so it gets a near-black background of its own.
fn on_dark_if_light(img: &image::RgbaImage) -> image::RgbaImage {
    let total = (img.width() * img.height()).max(1) as f64;
    let (mut clear, mut ink, mut lum) = (0f64, 0f64, 0f64);
    for p in img.pixels() {
        if p[3] < 32 {
            clear += 1.0;
        } else {
            ink += 1.0;
            lum += (0.2126 * p[0] as f64 + 0.7152 * p[1] as f64 + 0.0722 * p[2] as f64) / 255.0;
        }
    }
    if ink == 0.0 || clear / total < 0.25 || lum / ink < 0.88 {
        return img.clone();
    }
    let mut out = img.clone();
    for p in out.pixels_mut() {
        let a = p[3] as f32 / 255.0;
        for c in 0..3 {
            p[c] = (p[c] as f32 * a + 17.0 * (1.0 - a)).round() as u8;
        }
        p[3] = 255;
    }
    out
}

/// A mark floating in a wide plain margin is trimmed to it, then given the
/// padding every logo has (a sixth of a side), on the same background. A
/// shape that fills its square, or a tile with its own padding, is kept.
fn padded(img: &image::RgbaImage) -> image::RgbaImage {
    let (w, h) = img.dimensions();
    let bg = rgb(img, 0, 0);
    let (mut x0, mut y0, mut x1, mut y1) = (w, h, 0, 0);
    for (x, y, p) in img.enumerate_pixels() {
        if !near([p[0], p[1], p[2]], bg, 24) {
            x0 = x0.min(x);
            y0 = y0.min(y);
            x1 = x1.max(x);
            y1 = y1.max(y);
        }
    }
    if x1 < x0 || y1 < y0 {
        return img.clone();
    }
    let (cw, ch) = (x1 - x0 + 1, y1 - y0 + 1);
    // Trimmed only when at least a fifth of the side is empty on every edge.
    let margin = x0.min(y0).min(w - 1 - x1).min(h - 1 - y1);
    if margin * 5 < w.min(h) {
        return img.clone();
    }
    let inner = cw.max(ch);
    // A sixth of the mark on each side, rounded up so a tiny mark is still centred.
    let side = inner + 2 * inner.div_ceil(6);
    let mut out = image::RgbaImage::from_pixel(side, side, image::Rgba([bg[0], bg[1], bg[2], 255]));
    let (ox, oy) = ((side - cw) / 2, (side - ch) / 2);
    for y in 0..ch {
        for x in 0..cw {
            out.put_pixel(ox + x, oy + y, *img.get_pixel(x0 + x, y0 + y));
        }
    }
    out
}

/// The icon as a full square tile, as every business mark is drawn: clear
/// parts on white, and a round or rounded icon's corners in the colour of its
/// shape (Ramp's yellow disc becomes a yellow square).
pub fn squared(src: &image::RgbaImage) -> image::RgbaImage {
    let (w, h) = src.dimensions();
    let side = w.max(h);
    let mut out = image::RgbaImage::from_pixel(side, side, image::Rgba([255, 255, 255, 255]));
    let (ox, oy) = ((side - w) / 2, (side - h) / 2);
    for (x, y, p) in src.enumerate_pixels() {
        let a = p[3] as u32;
        let o = out.get_pixel_mut(x + ox, y + oy);
        for c in 0..3 {
            o[c] = ((p[c] as u32 * a + o[c] as u32 * (255 - a)) / 255) as u8;
        }
    }
    fill_corners(&mut out);
    out
}

fn near(a: [u8; 3], b: [u8; 3], tol: u8) -> bool {
    a.iter().zip(b.iter()).all(|(x, y)| x.abs_diff(*y) <= tol)
}

fn rgb(img: &image::RgbaImage, x: u32, y: u32) -> [u8; 3] {
    let p = img.get_pixel(x, y);
    [p[0], p[1], p[2]]
}

/// A shape on a plain background that spans the icon (a disc, a rounded
/// square): the background around it, reached from the corners, takes the
/// shape's colour. A glyph on a plain background is left as it is.
fn fill_corners(img: &mut image::RgbaImage) {
    let (w, h) = img.dimensions();
    let bg = rgb(img, 0, 0);
    if ![(w - 1, 0), (0, h - 1), (w - 1, h - 1)].iter().all(|&(x, y)| near(rgb(img, x, y), bg, 12)) {
        return;
    }
    // Coming in from the top and from the left, the shape starts early and
    // in one colour, and is still that colour a quarter of the way in.
    // The shape's own colour: past its soft rim, where three pixels in a row agree.
    let first = |pts: Vec<(u32, u32)>| {
        let cs: Vec<[u8; 3]> = pts.into_iter().map(|(x, y)| rgb(img, x, y)).collect();
        cs.windows(3).find(|w| !near(w[0], bg, 40) && near(w[0], w[1], 10) && near(w[1], w[2], 10)).map(|w| w[1])
    };
    // A shape that spans the icon reaches within a tenth of its edges; a mark that starts
    // further in (a white glyph on a black tile) is a glyph, and its tile stays.
    let Some(top) = first((0..h / 10).map(|y| (w / 2, y)).collect()) else { return };
    let Some(left) = first((0..w / 10).map(|x| (x, h / 2)).collect()) else { return };
    if !near(top, left, 24) || !near(rgb(img, w / 2, h / 5), top, 24) || !near(rgb(img, w / 5, h / 2), top, 24) {
        return;
    }
    // Flood the background from the corners; the soft edge blends into the shape.
    let mut seen = vec![false; (w * h) as usize];
    let mut stack = vec![(0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1)];
    while let Some((x, y)) = stack.pop() {
        let i = (y * w + x) as usize;
        if seen[i] {
            continue;
        }
        seen[i] = true;
        let c = rgb(img, x, y);
        if near(c, top, 24) {
            continue;
        }
        // How far this pixel is from the background towards the shape.
        let far = c.iter().zip(bg.iter()).zip(top.iter()).map(|((c, b), t)| if t == b { 0.0 } else { (*c as f32 - *b as f32) / (*t as f32 - *b as f32) }).fold(0.0f32, f32::max).clamp(0.0, 1.0);
        // Only the shape itself stops the fill: its soft rim, part background, joins the square.
        if far > 0.92 {
            continue;
        }
        img.put_pixel(x, y, image::Rgba([top[0], top[1], top[2], 255]));
        if x > 0 { stack.push((x - 1, y)); }
        if y > 0 { stack.push((x, y - 1)); }
        if x + 1 < w { stack.push((x + 1, y)); }
        if y + 1 < h { stack.push((x, y + 1)); }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_icons_a_page_declares_are_read_large_first() {
        let html = r#"<head><link rel="icon" href="/media/a.png" media="(prefers-color-scheme: light)"/>
            <link rel="icon" href="https://static.x.com/light.svg" type="image/svg+xml"/>
            <LINK REL="apple-touch-icon" HREF="//cdn.x.com/touch.png?v=1&amp;b=2"><link rel="stylesheet" href="/a.css"></head>"#;
        assert_eq!(super::icon_links(html, "https://x.com"), vec!["https://cdn.x.com/touch.png?v=1&b=2".to_string(), "https://x.com/media/a.png".to_string()]);
    }

    #[test]
    fn a_white_mark_on_clear_gets_a_dark_tile() {
        let mut img = image::RgbaImage::from_pixel(32, 32, image::Rgba([0, 0, 0, 0]));
        for y in 8..24 {
            for x in 8..24 {
                img.put_pixel(x, y, image::Rgba([255, 255, 255, 255]));
            }
        }
        let out = super::on_dark_if_light(&img);
        assert_eq!(out.get_pixel(0, 0).0, [17, 17, 17, 255]);
        assert_eq!(out.get_pixel(16, 16).0, [255, 255, 255, 255]);
        let dark = image::RgbaImage::from_pixel(32, 32, image::Rgba([20, 20, 20, 255]));
        assert_eq!(super::on_dark_if_light(&dark), dark);
    }

    #[test]
    fn an_icon_redirected_off_the_site_is_refused() {
        assert!(super::same_site("https://github.com/icon.png", "https://github.com/apple-touch-icon.png"));
        assert!(super::same_site("https://ramp.com/icon.png", "https://www.ramp.com/icon.png"));
        assert!(!super::same_site("https://github.com/icon.png", "https://avatars.githubusercontent.com/u/345069?v=4"));
    }

    use super::*;

    #[test]
    fn a_round_icon_becomes_a_square_of_its_own_colour() {
        // A yellow disc on a clear background, as Ramp's icon is.
        let mut disc = image::RgbaImage::new(64, 64);
        for (x, y, p) in disc.enumerate_pixels_mut() {
            let (dx, dy) = (x as f32 - 31.5, y as f32 - 31.5);
            if dx * dx + dy * dy <= 32.0 * 32.0 {
                *p = image::Rgba([240, 220, 40, 255]);
            }
        }
        let sq = squared(&disc);
        assert_eq!(sq.get_pixel(0, 0).0, [240, 220, 40, 255]);
        // The same disc drawn on opaque white.
        let mut white = image::RgbaImage::from_pixel(64, 64, image::Rgba([255, 255, 255, 255]));
        for (x, y, p) in disc.enumerate_pixels() {
            if p[3] > 0 {
                white.put_pixel(x, y, *p);
            }
        }
        assert_eq!(squared(&white).get_pixel(0, 0).0, [240, 220, 40, 255]);
        // A glyph that does not reach the edges sits on white.
        let mut glyph = image::RgbaImage::new(32, 32);
        glyph.put_pixel(16, 16, image::Rgba([0, 0, 0, 255]));
        assert_eq!(squared(&glyph).get_pixel(0, 0).0, [255, 255, 255, 255]);
    }

    #[test]
    fn every_logo_comes_out_the_same_size_with_the_same_padding() {
        // A small favicon: a 4-pixel mark in the middle of 32 plain pixels.
        let mut small = image::RgbaImage::from_pixel(32, 32, image::Rgba([255, 255, 255, 255]));
        for x in 14..18 {
            for y in 14..18 {
                small.put_pixel(x, y, image::Rgba([10, 10, 10, 255]));
            }
        }
        let logo = finish(&small);
        assert_eq!(logo.dimensions(), (SIDE, SIDE));
        // The mark is enlarged to fill most of the tile, a sixth of padding round it.
        assert_eq!(logo.get_pixel(SIDE / 2, SIDE / 2).0, [10, 10, 10, 255]);
        assert_eq!(logo.get_pixel(SIDE / 7, SIDE / 2).0, [255, 255, 255, 255]);
        assert_eq!(logo.get_pixel(SIDE / 4, SIDE / 2).0, [10, 10, 10, 255]);
        // A large icon is brought down to the same size.
        assert_eq!(finish(&image::RgbaImage::from_pixel(512, 512, image::Rgba([0, 90, 255, 255]))).dimensions(), (SIDE, SIDE));
    }

    #[test]
    fn looks_at_the_declared_icon_then_the_usual_places() {
        assert_eq!(
            candidates(Some("https://ramp.com/pricing"), Some("https://ramp.com/static/icon-192.png")),
            vec!["https://ramp.com/static/icon-192.png", "https://ramp.com/apple-touch-icon.png", "https://ramp.com/apple-icon.png", "https://ramp.com/icon.png", "https://ramp.com/favicon.ico"]
        );
        assert_eq!(candidates(Some("https://ramp.com/"), None), vec!["https://ramp.com/apple-touch-icon.png", "https://ramp.com/apple-icon.png", "https://ramp.com/icon.png", "https://ramp.com/favicon.ico"]);
        assert!(candidates(None, Some("javascript:alert(1)")).is_empty());
    }
}



#[cfg(test)]
mod live {
    /// Fetches real sites' logos into `OPENRECORD_LOGO_DIR` to look at: `cargo test -- --ignored live`.
    #[test]
    #[ignore]
    fn live_logos() {
        let dir = std::env::var("OPENRECORD_LOGO_DIR").unwrap_or_else(|_| "/tmp".into());
        for d in ["github.com", "algolia.com", "g2.com", "reddit.com", "zapier.com", "tryprofound.com", "peec.ai", "semrush.com", "therankmasters.com"] {
            let urls = super::candidates(Some(&format!("https://{d}/")), None);
            match super::fetch(&urls) {
                Some((w, h, rgba)) => {
                    image::RgbaImage::from_raw(w, h, rgba).unwrap().save(format!("{dir}/{d}.png")).unwrap();
                    println!("{d}: ok");
                }
                None => println!("{d}: none"),
            }
        }
    }
}
