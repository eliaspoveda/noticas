use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use image::metadata::Orientation;
use image::{DynamicImage, ImageDecoder, ImageFormat, ImageReader, Rgb, RgbImage};
use std::fs;
use std::io::Cursor;
use std::path::Path;

pub const IMAGE_EDGE: u32 = 1600;
pub const MAX_IMAGE_BYTES: usize = 1_000_000;
const QUALITIES: [u8; 3] = [85, 70, 50];
const MAX_SCALE_PASSES: usize = 6;
const MAX_RAW_IMAGE_BYTES: u64 = 64 * 1024 * 1024;

pub struct NormalizedImage {
    pub bytes: Vec<u8>,
    pub width: u32,
    pub height: u32,
}

pub fn normalize_image_file(path: &Path) -> Result<NormalizedImage, String> {
    let meta = fs::metadata(path)
        .map_err(|_| format!("There is no file at {}.", path.display()))?;
    if !meta.is_file() {
        return Err(format!("{} is not a file.", path.display()));
    }
    if meta.len() > MAX_RAW_IMAGE_BYTES {
        return Err("Image file is too large (maximum 64 MB).".to_string());
    }
    let raw = fs::read(path)
        .map_err(|e| format!("Could not read {}: {e}", path.display()))?;
    normalize_image_bytes(&raw)
}

pub fn normalize_image_bytes(raw: &[u8]) -> Result<NormalizedImage, String> {
    if raw.is_empty() {
        return Err("The image file is empty.".to_string());
    }
    let reader = ImageReader::new(Cursor::new(raw))
        .with_guessed_format()
        .map_err(|_| "Could not read image file.".to_string())?;
    match reader.format() {
        Some(ImageFormat::Jpeg | ImageFormat::Png | ImageFormat::WebP) => {}
        _ => {
            return Err(
                "Unsupported image format. Use a JPEG, PNG, or WebP file.".to_string(),
            );
        }
    }
    let mut decoder = reader
        .into_decoder()
        .map_err(|_| "Could not decode image file. It may be corrupt or unsupported.".to_string())?;
    let orientation = decoder.orientation().unwrap_or(Orientation::NoTransforms);
    let mut img = DynamicImage::from_decoder(decoder)
        .map_err(|_| "Could not decode image file. It may be corrupt or unsupported.".to_string())?;
    img.apply_orientation(orientation);

    if img.width() == 0 || img.height() == 0 {
        return Err("Unsupported image dimensions.".to_string());
    }

    let rgb = flatten_to_rgb8(img);
    let (src_w, src_h) = rgb.dimensions();
    let max_dim = src_w.max(src_h);
    let mut scale = 1.0_f64.min(IMAGE_EDGE as f64 / max_dim as f64);

    for _ in 0..MAX_SCALE_PASSES {
        let nw = ((src_w as f64 * scale).round() as u32).max(1);
        let nh = ((src_h as f64 * scale).round() as u32).max(1);
        let resized;
        let candidate: &RgbImage = if nw == src_w && nh == src_h {
            &rgb
        } else {
            resized = image::imageops::resize(&rgb, nw, nh, FilterType::CatmullRom);
            &resized
        };
        for quality in QUALITIES {
            let mut buf = Vec::new();
            let mut encoder = JpegEncoder::new_with_quality(&mut buf, quality);
            encoder
                .encode_image(candidate)
                .map_err(|e| format!("Could not encode JPEG image: {e}"))?;
            if buf.len() <= MAX_IMAGE_BYTES {
                return Ok(NormalizedImage {
                    bytes: buf,
                    width: nw,
                    height: nh,
                });
            }
        }
        scale *= 0.7;
    }

    Err("Image could not be shrunk under 1 MB.".to_string())
}

/// Composites transparent pixels onto solid white (`#ffffff`), matching Web and Android.
fn flatten_to_rgb8(img: DynamicImage) -> RgbImage {
    if !img.color().has_alpha() {
        return img.to_rgb8();
    }
    let rgba = img.to_rgba8();
    let (w, h) = rgba.dimensions();
    let mut rgb = RgbImage::new(w, h);
    for (dst, src) in rgb.pixels_mut().zip(rgba.pixels()) {
        let a = u16::from(src[3]);
        let inv = 255 - a;
        let r = ((u16::from(src[0]) * a + 255 * inv + 127) / 255) as u8;
        let g = ((u16::from(src[1]) * a + 255 * inv + 127) / 255) as u8;
        let b = ((u16::from(src[2]) * a + 255 * inv + 127) / 255) as u8;
        *dst = Rgb([r, g, b]);
    }
    rgb
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::codecs::png::PngEncoder;
    use image::codecs::webp::WebPEncoder;
    use image::{ExtendedColorType, ImageEncoder, Rgba, RgbaImage};

    fn make_jpeg(w: u32, h: u32, color: [u8; 3]) -> Vec<u8> {
        let img = RgbImage::from_pixel(w, h, Rgb(color));
        let mut buf = Vec::new();
        JpegEncoder::new_with_quality(&mut buf, 90)
            .encode_image(&img)
            .unwrap();
        buf
    }

    fn make_rgba_png(w: u32, h: u32, pixel: [u8; 4]) -> Vec<u8> {
        let img = RgbaImage::from_pixel(w, h, Rgba(pixel));
        let mut buf = Vec::new();
        PngEncoder::new(&mut buf)
            .write_image(img.as_raw(), w, h, ExtendedColorType::Rgba8)
            .unwrap();
        buf
    }

    fn make_webp(w: u32, h: u32, color: [u8; 3]) -> Vec<u8> {
        let img = RgbImage::from_pixel(w, h, Rgb(color));
        let mut buf = Vec::new();
        WebPEncoder::new_lossless(&mut buf)
            .encode(img.as_raw(), w, h, ExtendedColorType::Rgb8)
            .unwrap();
        buf
    }

    #[test]
    fn normalizes_jpeg_within_edge() {
        let raw = make_jpeg(320, 240, [40, 120, 200]);
        let out = normalize_image_bytes(&raw).unwrap();
        assert_eq!(out.width, 320);
        assert_eq!(out.height, 240);
        assert!(out.bytes.len() <= MAX_IMAGE_BYTES);
        assert_eq!(&out.bytes[0..2], &[0xff, 0xd8]);
    }

    #[test]
    fn normalizes_png_with_alpha_onto_white() {
        // Fully transparent black pixel should become white (#ffffff) after compositing.
        let raw = make_rgba_png(16, 16, [0, 0, 0, 0]);
        let out = normalize_image_bytes(&raw).unwrap();
        assert_eq!(out.width, 16);
        assert_eq!(out.height, 16);
        assert_eq!(&out.bytes[0..2], &[0xff, 0xd8]);

        let decoded = image::load_from_memory_with_format(&out.bytes, ImageFormat::Jpeg)
            .unwrap()
            .to_rgb8();
        let px = decoded.get_pixel(8, 8);
        assert!(
            px[0] >= 250 && px[1] >= 250 && px[2] >= 250,
            "expected white background after alpha composite, got {px:?}"
        );
    }

    #[test]
    fn normalizes_webp() {
        let raw = make_webp(200, 100, [10, 180, 90]);
        let out = normalize_image_bytes(&raw).unwrap();
        assert_eq!(out.width, 200);
        assert_eq!(out.height, 100);
        assert!(out.bytes.len() <= MAX_IMAGE_BYTES);
        assert_eq!(&out.bytes[0..2], &[0xff, 0xd8]);
    }

    #[test]
    fn resizes_oversized_image_to_image_edge() {
        let raw = make_jpeg(3200, 1600, [90, 90, 90]);
        let out = normalize_image_bytes(&raw).unwrap();
        assert_eq!(out.width, IMAGE_EDGE);
        assert_eq!(out.height, IMAGE_EDGE / 2);
        assert!(out.bytes.len() <= MAX_IMAGE_BYTES);

        let decoded = image::load_from_memory_with_format(&out.bytes, ImageFormat::Jpeg).unwrap();
        assert_eq!(decoded.width(), IMAGE_EDGE);
        assert_eq!(decoded.height(), IMAGE_EDGE / 2);
    }

    #[test]
    fn rejects_invalid_or_empty_image() {
        assert!(normalize_image_bytes(b"").is_err());
        assert!(normalize_image_bytes(b"not an image at all").is_err());
        // Truncated JPEG header
        assert!(normalize_image_bytes(&[0xff, 0xd8, 0xff, 0xe0, 0x00]).is_err());
    }
}
