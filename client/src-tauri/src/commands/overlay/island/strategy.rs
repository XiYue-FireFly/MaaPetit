//! Rank observed combinations only. A pair of independent winners is not a sample.
use serde::Deserialize;

#[derive(Deserialize)]
struct Limits {
    sessions: u32,
    casts: u32,
    seconds: f64,
}

#[derive(Deserialize)]
struct Candidate {
    name: String,
    count: u32,
    attempts: u32,
    seconds: f64,
    score: f64,
}

#[derive(Deserialize)]
struct Strategy {
    minimum: Limits,
    pond: bool,
    rate: bool,
    count: u32,
    average: f64,
    candidates: Vec<Candidate>,
}

pub(super) fn recommend(data: &serde_json::Value) -> Option<[String; 3]> {
    let Strategy {
        minimum: m,
        pond,
        rate,
        count,
        average,
        mut candidates,
    } = Strategy::deserialize(data).ok()?;
    candidates.retain(|r| r.count >= m.sessions && r.attempts >= m.casts && r.seconds >= m.seconds);
    candidates.sort_by(|a, b| b.score.total_cmp(&a.score));
    let unit = if rate { "%" } else { " 条/时" };
    let title = if pond { "搭配推荐" } else { "抛竿推荐" };
    let winner = match candidates.as_slice() {
        [first, second, ..] if first.score > second.score => {
            format!("{}   ·   {:.1}{unit}", first.name, first.score)
        }
        [_, _, ..] => "暂无明确推荐 · 达标策略成绩相同".into(),
        _ => "暂无明确推荐 · 至少需要两组达标策略".into(),
    };
    Some([
        format!("{title}     ·     历史 {count} 场     ·     均值 {average:.1}{unit}"),
        winner,
        format!(
            "{} 组达标     ·     每组至少 {} 场 / {} 竿 / {} 分钟",
            candidates.len(),
            m.sessions,
            m.casts,
            m.seconds / 60.
        ),
    ])
}

#[test]
fn recommendation_requires_two_distinct_eligible_scores() {
    use serde_json::json;
    let row = |name, seconds, score| json!({"name":name,"count":2,"attempts":20,"seconds":seconds,"score":score});
    let mut data = json!({"minimum":{"sessions":2,"casts":20,"seconds":600},"pond":true,"rate":false,
        "count":6,"average":50,"candidates":[row("short",599,110),row("first",600,80)]});
    assert!(recommend(&data).unwrap()[1].contains("至少"));
    data["candidates"]
        .as_array_mut()
        .unwrap()
        .push(row("second", 600, 80));
    assert!(recommend(&data).unwrap()[1].contains("相同"));
    data["candidates"][2] = row("second", 600, 90);
    assert!(recommend(&data).unwrap()[1].starts_with("second"));
}
