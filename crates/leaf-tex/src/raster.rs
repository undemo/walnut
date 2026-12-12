use crate::{TexError, engine::PageRef};
use image::{
    DynamicImage, ExtendedColorType, ImageEncoder,
    codecs::png::{CompressionType, FilterType as PngFilter, PngEncoder},
    imageops::FilterType,
};
use std::path::Path;

pub(crate) fn png(
    source: &Path,
    page: &PageRef,
    dpi: u16,
    scale: f64,
) -> Result<Vec<u8>, TexError> {
    let width = (page.width * scale).ceil();
    let height = (page.height * scale).ceil();
    if !scale.is_finite()
        || scale <= 0.0
        || scale > f64::from(dpi) / 72.0
        || width * height > 32_000_000.0
    {
        return Err(TexError::InvalidScale);
    }
    let image = image::ImageReader::open(source)?
        .with_guessed_format()?
        .decode()
        .map_err(|e| TexError::Render(e.to_string()))?;
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let (w, h) = (width as u32, height as u32);
    let sized: DynamicImage = if (scale - f64::from(dpi) / 72.0).abs() < f64::EPSILON
        || (image.width() == w && image.height() == h)
    {
        image
    } else {
        image.resize_exact(w, h, FilterType::Triangle)
    };
    encode(&sized).map_err(|e| TexError::Render(e.to_string()))
}

pub(crate) fn encode(image: &DynamicImage) -> image::ImageResult<Vec<u8>> {
    let mut bytes = Vec::new();
    if let Some(rgb) = image.as_rgb8()
        && rgb.pixels().all(|p| p[0] == p[1] && p[0] == p[2])
    {
        let gray: Vec<_> = rgb.pixels().map(|p| p[0]).collect();
        // Consecutive text scanlines share most of their white background.
        let encoder =
            PngEncoder::new_with_quality(&mut bytes, CompressionType::Fast, PngFilter::Up);
        encoder.write_image(&gray, rgb.width(), rgb.height(), ExtendedColorType::L8)?;
    } else {
        image.write_with_encoder(PngEncoder::new(&mut bytes))?;
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_monochrome_and_color_pixels() -> image::ImageResult<()> {
        for (rgb, expected) in [
            ([3, 3, 3], image::ColorType::L8),
            ([3, 3, 4], image::ColorType::Rgb8),
        ] {
            let pixels = image::RgbImage::from_pixel(2, 2, image::Rgb(rgb));
            let bytes = encode(&DynamicImage::ImageRgb8(pixels.clone()))?;
            let decoded = image::load_from_memory(&bytes)?;
            assert_eq!(decoded.color(), expected);
            assert_eq!(decoded.to_rgb8(), pixels);
        }
        Ok(())
    }
}
