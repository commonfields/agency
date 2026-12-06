//! Images and PDFs attached to a message. Each file is prepared here (photos
//! made a sensible size, HEIC converted with macOS's own `sips`), uploaded
//! before the message is sent, and then referenced by its upload ID. The
//! server reads a PDF's text and gives models that read images and PDFs the
//! original.
use std::path::Path;

/// What a model reads well: about 2,000 pixels on the long side.
const MAX_SIDE: u32 = 2048;
/// Claude refuses images over 5 MB; staying under it works for every model.
const MAX_IMAGE_BYTES: usize = 5 * 1024 * 1024;
pub const MAX_PDF_BYTES: usize = 20 * 1024 * 1024;
const MAX_SOURCE_BYTES: u64 = 40 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq)]
pub struct Prepared {
    pub name: String,
    pub mime: &'static str,
    pub bytes: Vec<u8>,
    /// A small JPEG for the composer's preview, never sent.
    pub thumb: Option<Vec<u8>>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Kind {
    Text,
    Image,
    Pdf,
}

/// What kind of file a path is, from its extension; the server checks the bytes again.
pub fn kind_of(path: &Path) -> Kind {
    match path.extension().map(|e| e.to_string_lossy().to_lowercase()).as_deref() {
        Some("pdf") => Kind::Pdf,
        Some("png" | "jpg" | "jpeg" | "webp" | "gif" | "heic" | "heif" | "bmp" | "tif" | "tiff") => Kind::Image,
        _ => Kind::Text,
    }
}

/// Reads and prepares an image or PDF for upload.
pub fn prepare_file(path: &Path) -> Result<Prepared, String> {
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "file".into());
    let size = std::fs::metadata(path).map_err(|_| format!("{name} could not be read."))?.len();
    if size > MAX_SOURCE_BYTES {
        return Err(format!("{name} is too large. Images and PDFs can be up to 20 MB."));
    }
    match kind_of(path) {
        Kind::Pdf => {
            let bytes = std::fs::read(path).map_err(|_| format!("{name} could not be read."))?;
            if !bytes.starts_with(b"%PDF-") {
                return Err(format!("{name} isn't a PDF."));
            }
            if bytes.len() > MAX_PDF_BYTES {
                return Err(format!("{name} is too large. PDFs can be up to 20 MB."));
            }
            Ok(Prepared { name, mime: "application/pdf", bytes, thumb: None })
        }
        Kind::Image => {
            let ext = path.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
            let bytes = if ext == "heic" || ext == "heif" { heic_to_jpeg(path, &name)? } else { std::fs::read(path).map_err(|_| format!("{name} could not be read."))? };
            prepare_image(&name, &bytes)
        }
        Kind::Text => Err(format!("{name} isn't an image or PDF.")),
    }
}

/// Decodes, shrinks to at most 2,048 pixels and re-encodes an image. Screenshots
/// (PNG) stay PNG so text stays sharp unless that is too large; photos become JPEG.
pub fn prepare_image(name: &str, bytes: &[u8]) -> Result<Prepared, String> {
    let mut reader = image::ImageReader::new(std::io::Cursor::new(bytes)).with_guessed_format().map_err(|_| format!("{name} isn't an image OpenRecord can read."))?;
    let png = reader.format() == Some(image::ImageFormat::Png);
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(16384);
    limits.max_image_height = Some(16384);
    limits.max_alloc = Some(512_000_000);
    reader.limits(limits);
    let decoded = reader.decode().map_err(|_| format!("{name} couldn't be opened. Try a JPEG, PNG or PDF."))?;
    let fitted = if decoded.width().max(decoded.height()) > MAX_SIDE { decoded.resize(MAX_SIDE, MAX_SIDE, image::imageops::FilterType::Lanczos3) } else { decoded };
    let stem = Path::new(name).file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "image".into());
    let thumb = jpeg(&fitted.thumbnail(480, 480), 70).ok();
    if png {
        let mut out = Vec::new();
        fitted.write_to(&mut std::io::Cursor::new(&mut out), image::ImageFormat::Png).map_err(|_| format!("{name} couldn't be prepared."))?;
        if out.len() <= MAX_IMAGE_BYTES {
            return Ok(Prepared { name: format!("{stem}.png"), mime: "image/png", bytes: out, thumb });
        }
    }
    for quality in [85, 75, 60] {
        let out = jpeg(&fitted, quality)?;
        if out.len() <= MAX_IMAGE_BYTES {
            return Ok(Prepared { name: format!("{stem}.jpg"), mime: "image/jpeg", bytes: out, thumb });
        }
    }
    Err(format!("{name} is too detailed to send. Try a smaller image."))
}

fn jpeg(image: &image::DynamicImage, quality: u8) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, quality).encode_image(&image.to_rgb8()).map_err(|_| "The image couldn't be prepared.".to_string())?;
    Ok(out)
}

/// HEIC photos from an iPhone: macOS converts them; no other decoder is shipped.
fn heic_to_jpeg(path: &Path, name: &str) -> Result<Vec<u8>, String> {
    #[cfg(target_os = "macos")]
    {
        let out = std::env::temp_dir().join(format!("openrecord-heic-{}.jpg", crate::api::uuid()));
        let ok = std::process::Command::new("/usr/bin/sips").args(["-s", "format", "jpeg"]).arg(path).arg("--out").arg(&out).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).status().is_ok_and(|s| s.success());
        let bytes = if ok { std::fs::read(&out).ok() } else { None };
        let _ = std::fs::remove_file(&out);
        bytes.ok_or_else(|| format!("{name} couldn't be converted from HEIC."))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = path;
        Err(format!("{name} is a HEIC photo; export it as JPEG first."))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn png(w: u32, h: u32) -> Vec<u8> {
        let img = image::DynamicImage::ImageRgb8(image::RgbImage::from_fn(w, h, |x, y| image::Rgb([(x % 255) as u8, (y % 255) as u8, 90])));
        let mut out = Vec::new();
        img.write_to(&mut std::io::Cursor::new(&mut out), image::ImageFormat::Png).unwrap();
        out
    }

    #[test]
    fn a_large_screenshot_is_shrunk_and_stays_a_png() {
        let p = prepare_image("Screen Shot.png", &png(4000, 1000)).unwrap();
        assert_eq!(p.mime, "image/png");
        assert_eq!(p.name, "Screen Shot.png");
        let back = image::load_from_memory(&p.bytes).unwrap();
        assert_eq!((back.width(), back.height()), (2048, 512));
        assert!(p.thumb.is_some());
    }

    #[test]
    fn files_are_sorted_by_kind_and_non_images_refused() {
        assert_eq!(kind_of(Path::new("report.PDF")), Kind::Pdf);
        assert_eq!(kind_of(Path::new("IMG_1.HEIC")), Kind::Image);
        assert_eq!(kind_of(Path::new("notes.md")), Kind::Text);
        assert!(prepare_image("x.png", b"not an image").is_err());
    }
}
