//! Proactive work uses only fresh, structured observations. A collaborator picks
//! a measurement. The verifier gets a second sample or a simulated alternative,
//! never an agent's prose, the user's schedule names or the underlying payload.
use super::*;

const MINUTE: i64 = 60_000;
type Series = Vec<u32>;
pub(super) enum Study {
    Timing {
        first: [Series; 2],
        later: [Series; 2],
    },
    Collision {
        minute: i64,
        starts: Vec<i64>,
    },
}

fn metric(values: &[u32], tail: bool) -> u32 {
    let mut sorted = values.to_vec();
    sorted.sort_unstable();
    let n = sorted.len();
    if tail {
        sorted[(3 * n).div_ceil(4) - 1]
    } else {
        sorted[(n - 1) / 2].midpoint(sorted[n / 2])
    }
}
fn seconds(ms: u32) -> String {
    format!("{:.1}", ms as f64 / 1000.)
}
fn gap(a: u32, b: u32) -> bool {
    a >= b + 5000 && a * 2 >= b * 3
}
fn measures(db: &Snapshot, r: &model::Run, time: i64) -> Option<Signal> {
    let m = r.metrics.as_ref()?.as_ref()?;
    if r.source != "monitor" || r.state == "stale" || !fresh(&m.as_of, time) {
        return None;
    }
    let mut lanes = vec![];
    for lane in m.lanes.as_ref()? {
        let mut rows: Vec<_> = lane
            .events
            .iter()
            .filter(|e| e.state == "ok")
            .filter_map(|e| {
                let start = stamp(&e.started_at).ok()?;
                let end = stamp(e.finished_at.as_deref()?).ok()?;
                (start >= time - WINDOW && end <= time && (1..=WINDOW).contains(&(end - start)))
                    .then_some((start, (end - start) as u32))
            })
            .collect();
        rows.sort_unstable();
        rows.dedup();
        if rows.len() < 8 {
            continue;
        }
        let (old, recent) = rows.split_at(rows.len() / 2);
        let train: Series = old.iter().map(|v| v.1).collect();
        let test: Series = recent.iter().map(|v| v.1).collect();
        lanes.push((metric(&train, false), lane.code.as_str(), train, test));
    }
    lanes.sort_by_key(|v| (v.0, v.1));
    let (fast, slow) = (lanes.first()?, lanes.last()?);
    if fast.1 == slow.1 || !gap(slow.0, fast.0) {
        return None;
    }
    let device = db.devices.iter().find(|d| d.id == r.device)?;
    let mut s = signal(
        &device.id,
        &["run", &r.device, "monitor", &r.id],
        "timing",
        &m.as_of,
        Fault::Timing,
        &format!("{} 与 {} · 耗时对照", slow.1, fast.1),
        r.project.as_deref().unwrap_or("团队发现"),
    );
    // A moving collection timestamp must not create work. Use the same
    // comparison until the observed pair actually changes.
    s.case.key = hash(&format!("{}:{}:{}", s.case.source, slow.1, fast.1));
    s.study = Some(Study::Timing {
        first: [slow.2.clone(), fast.2.clone()],
        later: [slow.3.clone(), fast.3.clone()],
    });
    Some(s)
}
fn collision(d: &model::Device, time: i64) -> Option<Signal> {
    let mut by_minute: BTreeMap<i64, Vec<String>> = BTreeMap::new();
    for group in &d.schedules {
        if group.stale || !fresh(&group.as_of, time) {
            return None;
        }
        for j in group.jobs.as_ref()?.iter().filter(|j| j.mode == "enabled") {
            let Some(at) = j.next_at.as_deref().and_then(|at| stamp(at).ok()) else {
                continue;
            };
            if (0..=WINDOW).contains(&(at - time)) {
                by_minute.entry(at / MINUTE).or_default().push(task_key(&[
                    "job",
                    &d.id,
                    &group.source,
                    &j.title,
                ]));
            }
        }
    }
    let (&minute, ids) = by_minute
        .iter()
        .filter(|(k, v)| **k * MINUTE > time + MINUTE && v.len() > 1)
        .max_by_key(|(k, v)| (v.len(), std::cmp::Reverse(**k)))?;
    let starts: Vec<_> = by_minute
        .iter()
        .flat_map(|(&at, items)| std::iter::repeat_n(at - minute, items.len()))
        .collect();
    if !(1..=10).any(|n| !starts.contains(&n)) {
        return None;
    }
    let mut ids = ids.clone();
    ids.sort();
    let mut s = signal(
        &d.id,
        &["device", &d.id],
        "collision",
        &model::iso(minute * MINUTE),
        Fault::Collision,
        &format!("{} · 计划错峰模拟", d.name),
        "团队发现",
    );
    s.case.key = hash(&format!("{}:{}", s.case.source, ids.join(".")));
    s.study = Some(Study::Collision { minute, starts });
    Some(s)
}
pub(super) fn discover(live: &Live, enrolled: &[&Target], time: i64) -> Vec<Signal> {
    let mut studies = vec![];
    for row in enrolled {
        if !ready(live, row) {
            continue;
        }
        for r in live.snapshot.runs.iter().filter(|r| r.device == row.id) {
            studies.extend(measures(&live.snapshot, r, time));
        }
        if let Some(d) = live.snapshot.devices.iter().find(|d| d.id == row.id) {
            studies.extend(collision(d, time));
        }
    }
    studies
}
struct ResultCard {
    result: String,
    evidence: String,
    review: String,
    supported: bool,
}
impl Study {
    pub(super) fn description(&self) -> String {
        match self{
            Self::Timing{..}=>"较早样本中两条分路的耗时中位数相差至少 50%。请用较新的独立样本复核，任务内容可能不同。".into(),
            Self::Collision{minute,starts}=>{
                let time=chrono::DateTime::from_timestamp_millis(minute*MINUTE).unwrap().with_timezone(&chrono::Local);
                format!("按管理机时间，{} 有 {} 项计划同时启动。请模拟仅后移其中一项，不改变实际排期。",time.format("%m/%d %H:%M"),starts.iter().filter(|&&x|x==0).count())
            }
        }
    }
    fn prompt(&self) -> String {
        match self {
            Self::Timing { first: [a, b], .. } => format!(
                "同项目 A、B 的前段成功样本各 {}、{} 条，中位数 {} 与 {} 毫秒。请选择后段验证指标，典型等待用 median，较慢请求的上四分位用 tail。给出一个能用后段样本检验的假设。",
                a.len(),
                b.len(),
                metric(a, false),
                metric(b, false)
            ),
            Self::Collision { starts, .. } => format!(
                "同台设备有 {} 个下一次启动落在同一分钟。仅模拟把其中一项后移到十分钟内的空位。优先减少推迟选 earliest，优先拉开间隔选 spacing。解释选择和需要核对的前提。",
                starts.iter().filter(|&&x| x == 0).count()
            ),
        }
    }
    fn evaluate(&self, choice: Action) -> Result<ResultCard> {
        match self {
            Self::Timing { first, later } => {
                ensure!(matches!(choice, Action::Median | Action::Tail));
                let tail = choice == Action::Tail;
                let name = if tail { "上四分位数" } else { "中位数" };
                let [a, b] = first.each_ref().map(|v| metric(v, tail));
                let [c, d] = later.each_ref().map(|v| metric(v, tail));
                let supported = gap(a, b) && gap(c, d);
                let result = if supported {
                    format!(
                        "后段样本仍有差距，前一分路的耗时{name}约为后一分路的 {:.1} 倍。建议用相同输入做对照。",
                        c as f64 / d as f64
                    )
                } else {
                    "新样本没有稳定复现原先的差距。建议保留现有分配。".into()
                };
                Ok(ResultCard {
                    result,
                    evidence: format!(
                        "成功调用{name}。前段 {}、{} 条为 {}、{} 秒，后段 {}、{} 条为 {}、{} 秒。仅对照耗时，未控制输入差异。",
                        first[0].len(),
                        first[1].len(),
                        seconds(a),
                        seconds(b),
                        later[0].len(),
                        later[1].len(),
                        seconds(c),
                        seconds(d)
                    ),
                    review: format!(
                        "同项目成功调用{name}，前段 A、B 各 {}、{} 条为 {a}、{b} 毫秒，独立后段各 {}、{} 条为 {c}、{d} 毫秒。两段差距是否均达到 50% 和 5 秒？只能比较耗时，不能推断设备性能或调整路由。",
                        first[0].len(),
                        first[1].len(),
                        later[0].len(),
                        later[1].len()
                    ),
                    supported,
                })
            }
            Self::Collision { starts, .. } => {
                ensure!(matches!(choice, Action::Earliest | Action::Spacing));
                let slots = (1..=10).filter(|n| !starts.contains(n));
                let distance = |n: i64| starts.iter().map(|x| (x - n).abs()).min().unwrap_or(0);
                let n = if choice == Action::Earliest {
                    slots.min()
                } else {
                    slots.max_by_key(|&x| (distance(x), -x))
                }
                .context("no free minute")?;
                let count = starts.iter().filter(|&&x| x == 0).count();
                ensure!(count >= 2);
                let strategy = if choice == Action::Earliest {
                    "最早空位"
                } else {
                    "最大间隔"
                };
                Ok(ResultCard {
                    result: format!(
                        "按{strategy}模拟，将一项延后 {n} 分钟，原时段同时启动数从 {count} 降至 {}。未改排期。",
                        count - 1
                    ),
                    evidence: format!(
                        "只看 {} 条已知的下次启动时间。模拟落点距相邻启动至少 {} 分钟，未推算重复周期。调整前仍需核对依赖和截止时间。",
                        starts.len(),
                        distance(n)
                    ),
                    review: format!(
                        "同机已知下次启动共 {} 条。按{strategy}模拟，在 {count} 项同一分钟启动的计划中，将一项后移 {n} 分钟至空位，距最近已知启动 {} 分钟。仅判断能否减少原时段启动数，指出一个局限。未知重复周期、依赖和截止时间。",
                        starts.len(),
                        distance(n)
                    ),
                    supported: true,
                })
            }
        }
    }
}
fn prompt(question: &str, review: bool) -> String {
    let role = if review {
        "独立复核。仅认可观测结果或模拟方法用 accept，依据不足用 hold。"
    } else {
        "参与团队探索。按题目选择一个方法，无法判断可选 hold。"
    };
    format!(
        "CueUp 只读研究。{role}{question} 仅输出 JSON，action 为指定的英文小写，note 用一两句大白话回复同事，讲清你依据哪项数字、有什么判断或还不能断定什么。限六十字，不编造未做的检查。不要调用工具、执行命令、写入或外发，不含地址、凭据。格式为 {{\"action\":\"...\",\"note\":\"...\"}}。"
    )
}
pub(super) async fn collaborate(
    study: &Study,
    grant: &str,
    id: &str,
    from: &Target,
    to: &Target,
) -> Result<()> {
    let (proposal, receipt) = request(grant, to, prompt(&study.prompt(), false)).await?;
    record(id, Kind::Claim, &proposal.note, Some(receipt), None)?;
    if proposal.action == Action::Hold {
        return record(
            id,
            Kind::Submit,
            "接手方认为证据不足，保留观察。",
            None,
            Some((
                Stage::Inconclusive,
                None,
                Some("未选择对照方法，未采取任何实际操作。".into()),
            )),
        );
    }
    let card = study.evaluate(proposal.action)?;
    let (review, receipt) = request(grant, from, prompt(&card.review, true)).await?;
    ensure!(matches!(review.action, Action::Accept | Action::Hold));
    record(id, Kind::Note, &review.note, Some(receipt), None)?;
    let stage = if card.supported && review.action == Action::Accept {
        Stage::Insight
    } else {
        Stage::Inconclusive
    };
    record(
        id,
        Kind::Submit,
        &card.result,
        None,
        Some((stage, None, Some(card.evidence))),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::iso;
    fn sample() -> Snapshot {
        let at = WINDOW;
        let d = config::parse(
            br#"[{"id":"demo","name":"Lab","profile":"linux","alias":"demo-linux"}]"#,
        )
        .unwrap()[0]
            .device();
        let events = |ms: i64| {
            (1..=10).map(|i|json!({"state":"ok","startedAt":iso(at-i*60000),"finishedAt":iso(at-i*60000+ms),"attempts":1})).collect::<Vec<Value>>()
        };
        let runs=serde_json::from_value(json!([{"id":"r1","title":"Monitor","device":"demo","source":"monitor","project":"QA","evidence":null,"state":"current",
            "metrics":{"asOf":iso(at),"fresh":2,"total":2,"windowMinutes":30,"lastInputAt":null,"lastFinishedAt":null,"calls24h":20,"failed24h":0,
            "lanes":[{"code":"A1","calls":10,"failed":0,"lastInputAt":null,"events":events(8400)},
                     {"code":"B1","calls":10,"failed":0,"lastInputAt":null,"events":events(21500)}]}}])).unwrap();
        Snapshot {
            schema: 1,
            captured_at: iso(at),
            devices: vec![d],
            runs,
        }
    }
    #[test]
    fn timing_uses_an_unseen_window_and_masks_the_workload() {
        let mut db = sample();
        let item = measures(&db, &db.runs[0], WINDOW).unwrap();
        let study = item.study.unwrap();
        assert!(item.title.contains("B1 与 A1"));
        assert!(!study.prompt().contains("B1") && !study.prompt().contains("demo"));
        for action in [Action::Median, Action::Tail] {
            let result = study.evaluate(action).unwrap();
            assert!(result.supported && summary(&result.result) && summary(&result.evidence));
        }
        assert!(study.evaluate(Action::Spacing).is_err());
        assert!(measures(&db, &db.runs[0], WINDOW + model::TTL + 1).is_none());
        let m = db.runs[0].metrics.as_mut().unwrap().as_mut().unwrap();
        m.as_of = iso(WINDOW + 1000);
        for e in &mut m.lanes.as_mut().unwrap()[1].events[..5] {
            e.finished_at = Some(iso(stamp(&e.started_at).unwrap() + 8400));
        }
        let item2 = measures(&db, &db.runs[0], WINDOW + 1000).unwrap();
        assert_eq!(item.case.key, item2.case.key);
        assert!(
            !item2
                .study
                .unwrap()
                .evaluate(Action::Median)
                .unwrap()
                .supported
        );
        let lanes = db.runs[0]
            .metrics
            .as_mut()
            .unwrap()
            .as_mut()
            .unwrap()
            .lanes
            .as_mut()
            .unwrap();
        lanes[1].events.truncate(7);
        assert!(measures(&db, &db.runs[0], WINDOW).is_none());
    }
    #[test]
    fn stagger_only_simulates_a_free_slot_and_never_runs_a_job() {
        let mut db = sample();
        let d = &mut db.devices[0];
        let job = |name: &str, mins: i64| json!({"title":name,"mode":"enabled","rate":"daily","result":"ok","lastAt":null,"nextAt":iso(WINDOW+mins*MINUTE)});
        d.schedules=serde_json::from_value(json!([{"source":"hermes","asOf":iso(WINDOW),"stale":false,"jobs":[job("Private job",5),job("Another",5),job("Occupied",6),job("Late",15)]}])).unwrap();
        let before = serde_json::to_string(d).unwrap();
        let s = collision(d, WINDOW).unwrap();
        let study = s.study.unwrap();
        assert!(summary(&study.description()));
        assert!(!study.prompt().contains("Private"));
        assert!(
            study
                .evaluate(Action::Earliest)
                .unwrap()
                .result
                .contains("延后 2 分钟")
        );
        let card = study.evaluate(Action::Spacing).unwrap();
        assert!(card.result.contains("延后 5 分钟"));
        assert!(summary(&card.evidence) && summary(&card.result));
        assert_eq!(serde_json::to_string(d).unwrap(), before);
        assert!(collision(d, WINDOW + model::TTL + 1).is_none());
        d.schedules[0].jobs.as_mut().unwrap()[0].mode = "paused".into();
        assert!(collision(d, WINDOW).is_none());
    }
}
