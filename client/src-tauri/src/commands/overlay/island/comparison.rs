//! Session drawer. Keep the same rounding and minimum bar size as fishingComparison.ts.
use serde::Deserialize;

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Session {
    catches: f64,
    casts: f64,
    failures: f64,
    duration_secs: f64,
    estimated_revenue: f64,
    // The shared stats page uses JS toFixed(1) for this rate, not Math.round.
    cph: f64,
}

fn tenth(value: f64) -> f64 {
    // JS Math.round rounds ties toward positive infinity, including negative deltas.
    let scaled = value * 10.;
    let floor = scaled.floor();
    (if scaled - floor >= 0.5 {
        floor + 1.
    } else {
        floor
    }) / 10.
}

impl Session {
    fn metrics(&self) -> [f64; 6] {
        let rate = |n| {
            if self.casts > 0. {
                tenth(n / self.casts * 100.).min(100.)
            } else {
                0.
            }
        };
        let revenue = if self.duration_secs >= 30. && self.estimated_revenue > 0. {
            (self.estimated_revenue / (self.duration_secs / 3600.)).round()
        } else {
            0.
        };
        [
            self.cph,
            rate(self.catches),
            rate(self.failures),
            revenue,
            self.catches,
            tenth(self.duration_secs / 60.),
        ]
    }
}

use super::super::fishing::native::Metric;
type Comparison = Vec<Metric>;

// One numeric pair per open drawer. Telemetry refreshes do not change the pair.
#[derive(Default)]
pub(super) struct Cache(Option<([Session; 2], Comparison)>);

impl Cache {
    pub(super) fn project(&mut self, value: &serde_json::Value) -> Option<Comparison> {
        let Ok(pair) = <[Session; 2]>::deserialize(value) else {
            self.0 = None;
            return None;
        };
        if let Some((previous, result)) = &self.0 {
            if previous == &pair {
                return Some(result.clone());
            }
        }
        let result = compare(&pair);
        self.0 = Some((pair, result.clone()));
        Some(result)
    }
}

fn compare([a, b]: &[Session; 2]) -> Comparison {
    let labels = ["效率", "上鱼率", "失败率", "时均收益", "上鱼数", "耗时"];
    labels
        .into_iter()
        .zip(a.metrics())
        .zip(b.metrics())
        .enumerate()
        .map(|(i, ((label, a), b))| {
            let rate = matches!(i, 1 | 2);
            let change = if rate {
                tenth(a - b)
            } else if b > 0. {
                tenth((a - b) / b * 100.)
            } else {
                0.
            };
            let delta = if !rate && b == 0. {
                "—".into()
            } else {
                let unit = if rate { "pt" } else { "%" };
                let sign = if change > 0. { "+" } else { "" };
                format!("{sign}{change:.1}{unit}")
            };
            let peak = a.max(b).max(0.0001);
            let bars = [a, b].map(|n| {
                if n > 0. {
                    (n / peak * 100.).round().max(8.) as f32
                } else {
                    0.
                }
            });
            let values = [a, b].map(|v| match i {
                0 => format!("{v:.1}/时"),
                1 | 2 => format!("{v:.1}%"),
                3 if v > 0. => format!("≈{v:.0}"),
                3 => "—".to_owned(),
                4 => format!("{v:.0}条"),
                _ => format!("{v:.1}分"),
            });
            Metric {
                label,
                values,
                bars,
                delta,
                improvement: if i == 2 { -change } else { change },
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn pair_uses_points_for_rates_and_relative_percent_elsewhere() {
        let sample = |catches, casts, failures, duration, revenue, cph| {
            json!({
                "catches":catches,"casts":casts,"failures":failures,"durationSecs":duration,
                "estimatedRevenue":revenue,"cph":cph
            })
        };
        let a = sample(8, 10, 2, 300, 1, 96);
        let b = sample(10, 20, 0, 300, 100, 120);
        let mut cache = Cache::default();
        let rows = cache.project(&json!([a, b])).unwrap();
        assert_eq!(cache.project(&json!([a, b])), Some(rows.clone()));
        assert_eq!(rows.len(), 6);
        assert!(rows[0].delta.ends_with("-20.0%"));
        assert!(rows[1].delta.ends_with("30.0pt"));
        assert!(rows[2].delta.ends_with("20.0pt"));
        assert_eq!(rows[3].bars, [8., 100.]);
        assert_eq!(rows[4].bars, [80., 100.]);
        assert!(rows[5].delta.ends_with("0.0%"));
        let rows = cache
            .project(&json!([a, sample(0, 0, 0, 29, 100, 0)]))
            .unwrap();
        assert!(rows[3].delta.ends_with('—'));
        assert_eq!(rows[3].bars, [100., 0.]);
        assert_eq!(tenth(-1.25), -1.2);
        assert!(cache.project(&json!([a])).is_none());
        assert!(cache.0.is_none());
    }
}
