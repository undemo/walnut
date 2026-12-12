//! Bidirectional page transform from typesetter points to displayed PDF points.
use leaf_core::geometry::Rect;
#[derive(Clone, Copy)]
pub struct Transform([f64; 6]);
impl Transform {
    /// Construct from the PDF media box and `MuPDF`'s PDF-to-display matrix.
    #[must_use]
    pub fn from_pdf(media: [f64; 4], pdf: [f64; 6]) -> Option<Self> {
        let [xx, yx, xy, yy, dx, dy] = pdf;
        let [x, _, _, y] = media;
        let m = [xx, yx, -xy, -yy, xx * x + xy * y + dx, yx * x + yy * y + dy];
        (m.iter().all(|v| v.is_finite()) && (xx * yy - yx * xy).abs() > f64::EPSILON)
            .then_some(Self(m))
    }
    #[must_use]
    pub fn identity(self) -> bool {
        self.0
            .iter()
            .zip([1., 0., 0., 1., 0., 0.])
            .all(|(a, b)| (a - b).abs() < 0.02)
    }
    pub(crate) fn inverse(self, x: f64, y: f64) -> (f64, f64) {
        let [xx, yx, xy, yy, dx, dy] = self.0;
        let det = xx * yy - yx * xy;
        (
            (yy * (x - dx) - xy * (y - dy)) / det,
            (-yx * (x - dx) + xx * (y - dy)) / det,
        )
    }
    pub(crate) fn rect(self, r: Rect) -> Rect {
        let [xx, yx, xy, yy, dx, dy] = self.0;
        let x = xx * r.x + xy * r.y + dx;
        let y = yx * r.x + yy * r.y + dy;
        Rect {
            x: x + (xx * r.width).min(0.) + (xy * r.height).min(0.),
            y: y + (yx * r.width).min(0.) + (yy * r.height).min(0.),
            width: xx.abs() * r.width + xy.abs() * r.height,
            height: yx.abs() * r.width + yy.abs() * r.height,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn offset_and_rotation_are_invertible() {
        let Some(t) = Transform::from_pdf([0., 0., 600., 800.], [0., 1., 1., 0., -50., -10.])
        else {
            unreachable!()
        };
        let r = t.rect(Rect {
            x: 20.,
            y: 100.,
            width: 8.,
            height: 4.,
        });
        assert_eq!(
            r,
            Rect {
                x: 646.,
                y: 10.,
                width: 4.,
                height: 8.
            }
        );
        assert_eq!(t.inverse(648., 14.), (24., 102.));
    }
}
