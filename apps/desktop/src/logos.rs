//! A business's logo: the icon its own website declares, read from the site
//! itself (never through a third-party icon service), drawn in place of the
//! lettered tile once it has loaded.

use std::time::Duration;

/// Every logo is kept at this many pixels a side: sharp at a 36 pt mark on a
/// Retina screen, and the same for every business so they sit alike.
const SIDE: u32 = 128;
/// An icon file larger than this is not an icon.
const MAX_BYTES: u64 = 1 << 20;

/// Where to look, best first: the icon the homepage declared, then the two
/// places browsers look when a page declares none.
pub fn candidates(website: Option<&str>, icon: Option<&str>) -> Vec<String> {
    let mut out: Vec<String> = icon.filter(|u| u.starts_with("https://") || u.starts_with("http://")).map(str::to_string).into_iter().collect();
    if let Some(origin) = website.and_then(origin) {
        for path in ["/apple-touch-icon.png", "/favicon.ico"] {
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
    let agent = ureq::AgentBuilder::new().timeout(Duration::from_secs(8)).redirects(4).build();
    let mut best: Option<image::RgbaImage> = None;
    for u in urls {
        let Some(img) = (|| {
            let r = agent.get(u).call().ok()?;
            let mut bytes = Vec::new();
            std::io::Read::read_to_end(&mut std::io::Read::take(r.into_reader(), MAX_BYTES), &mut bytes).ok()?;
            decode(&bytes)
        })() else { continue };
        let side = |i: &image::RgbaImage| i.width().min(i.height());
        if best.as_ref().is_none_or(|b| side(&img) > side(b)) {
            best = Some(img);
        }
        if best.as_ref().is_some_and(|b| side(b) >= SIDE) {
            break;
        }
    }
    let logo = finish(&best?);
    Some((logo.width(), logo.height(), logo.into_raw()))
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
/// padding every logo has, at `SIDE` pixels. A small favicon is enlarged in
/// whole steps, pixel for pixel, so it stays crisp rather than blurring.
pub fn finish(img: &image::RgbaImage) -> image::RgbaImage {
    use image::imageops::{FilterType, resize};
    let sq = padded(&squared(img));
    let n = sq.width();
    if n == SIDE {
        return sq;
    }
    if n > SIDE {
        return resize(&sq, SIDE, SIDE, FilterType::Lanczos3);
    }
    let whole = (SIDE / n).max(1);
    let crisp = if whole > 1 { resize(&sq, n * whole, n * whole, FilterType::Nearest) } else { sq };
    if crisp.width() == SIDE { crisp } else { resize(&crisp, SIDE, SIDE, FilterType::CatmullRom) }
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
    let Some(top) = first((0..h / 5).map(|y| (w / 2, y)).collect()) else { return };
    let Some(left) = first((0..w / 5).map(|x| (x, h / 2)).collect()) else { return };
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
            vec!["https://ramp.com/static/icon-192.png", "https://ramp.com/apple-touch-icon.png", "https://ramp.com/favicon.ico"]
        );
        assert_eq!(candidates(Some("https://ramp.com/"), None), vec!["https://ramp.com/apple-touch-icon.png", "https://ramp.com/favicon.ico"]);
        assert!(candidates(None, Some("javascript:alert(1)")).is_empty());
    }
}

