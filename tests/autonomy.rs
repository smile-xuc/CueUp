//! Exercise the real CLI with a synthetic home, without serving or contacting workers.
use serde_json::{Value, json};
use std::{
    fs,
    io::Write,
    os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt},
    path::PathBuf,
    process::{Command, Stdio},
};
use uuid::Uuid;

struct Home(PathBuf);
impl Home {
    fn new() -> Self {
        let home = Self(std::env::temp_dir().join(Uuid::new_v4().to_string()));
        fs::DirBuilder::new().mode(0o700).create(&home.0).unwrap();
        fs::DirBuilder::new()
            .mode(0o700)
            .recursive(true)
            .create(home.root().join("guide"))
            .unwrap();
        home.inventory("demo-lab");
        home
    }
    fn root(&self) -> PathBuf {
        self.0.join(".local/share/CueUp")
    }
    fn inventory(&self, alias: &str) {
        fs::write(
            self.root().join("devices.json"),
            json!([
                {"id":"desk","name":"Desk","profile":"local"},
                {"id":"lab","name":"Lab","alias":alias,"profile":"hermes","dispatch":true},
                {"id":"qa","name":"QA","profile":"openclaw","alias":"demo-qa"},
                {"id":"portable","name":"Portable","profile":"linux","alias":"demo-portable"}
            ])
            .to_string(),
        )
        .unwrap();
    }
    fn run(&self, args: &[&str], input: Option<Value>) -> Option<Value> {
        // A rejected command can exit before reading stdin. Fill the pipe before
        // spawning so even the negative cases receive the same complete fixture.
        let stdin = if let Some(value) = input {
            let bytes = serde_json::to_vec(&value).unwrap();
            assert!(
                bytes.len() <= 512,
                "fixture must fit in an empty POSIX pipe"
            );
            let (reader, mut writer) = std::io::pipe().unwrap();
            writer.write_all(&bytes).unwrap();
            Stdio::from(reader)
        } else {
            Stdio::null()
        };
        let output = Command::new(env!("CARGO_BIN_EXE_cueup"))
            .env_clear()
            .env("HOME", &self.0)
            .args(args)
            .stdin(stdin)
            .stderr(Stdio::null())
            .output()
            .unwrap();
        output
            .status
            .success()
            .then(|| serde_json::from_slice(&output.stdout).unwrap())
    }
    fn autonomy(&self, args: &[&str]) -> Option<Value> {
        self.run(&[&["autonomy"][..], args].concat(), None)
    }
}
impl Drop for Home {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}
#[test]
fn explicit_enrollment_is_private_revocable_and_bound_to_inventory() {
    let home = Home::new();
    assert_eq!(home.autonomy(&["status"]).unwrap()["enabled"], false);
    for args in [
        &["on", "lab", "portable"][..],
        &["on", "lab", "--confirm"],
        &["on", "lab", "desk", "--confirm"],
        &["on", "lab", "lab", "--confirm"],
        &["on", "lab", "qa", "--confirm"],
    ] {
        assert!(home.autonomy(args).is_none());
    }
    let enabled = home
        .autonomy(&["on", "lab", "portable", "--confirm"])
        .unwrap();
    assert_eq!(enabled["workers"].as_array().unwrap().len(), 2);
    assert_eq!(enabled["requests24h"], 0);
    assert!(enabled.get("limit").is_none() && enabled.get("remaining").is_none());
    assert_eq!(enabled["fault"], false);
    assert_eq!(
        fs::metadata(home.root().join("guide/cooperation.json"))
            .unwrap()
            .mode()
            & 0o777,
        0o600
    );
    let view = home.run(&["board", "list"], None).unwrap();
    assert_eq!(view["autonomy"], enabled);
    assert!(!view.to_string().contains("demo-lab"));
    assert!(view["autonomy"].get("grant").is_none());
    home.inventory("demo-change");
    let changed = home.autonomy(&["status"]).unwrap();
    assert_eq!(changed["fault"], true);
    assert_eq!(changed["workers"].as_array().unwrap().len(), 1);
    assert_eq!(home.autonomy(&["off"]).unwrap()["enabled"], false);
    assert_eq!(home.autonomy(&["status"]).unwrap()["workers"], json!([]));
}

#[test]
fn one_physical_host_cannot_verify_itself() {
    let home = Home::new();
    let mut policy = fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(0o600)
        .open(home.root().join("guide/policy.json"))
        .unwrap();
    policy
        .write_all(br#"{"workers":{"portable":{"host":"lab"}}}"#)
        .unwrap();
    assert!(
        home.autonomy(&["on", "lab", "portable", "--confirm"])
            .is_none()
    );
    assert_eq!(home.autonomy(&["status"]).unwrap()["enabled"], false);
}

#[test]
fn a_manual_message_cannot_create_or_retest_an_automatic_case() {
    let home = Home::new();
    home.autonomy(&["on", "lab", "portable", "--confirm"])
        .unwrap();
    let args = ["board", "ask", "lab:main", "portable:main"];
    let mut question = json!({"title":"Check","project":"Demo","text":"Inspect status"});
    let receipt = home.run(&args, Some(question.clone())).unwrap();
    question["automation"] = json!({"stage":"working"});
    assert!(home.run(&args, Some(question)).is_none());
    let id = receipt["id"].as_str().unwrap();
    assert!(home.autonomy(&["retest", id, "1", "--confirm"]).is_none());
    let view = home.run(&["board", "list"], None).unwrap();
    assert_eq!(view["threads"].as_array().unwrap().len(), 1);
    assert!(view["threads"][0].get("automation").is_none());
    assert_eq!(view["autonomy"]["requests24h"], 0);
}

#[test]
fn previous_consent_is_not_silently_widened_and_usage_survives_renewal() {
    let home = Home::new();
    let grant = ["on", "lab", "portable", "--confirm"];
    home.autonomy(&grant).unwrap();
    let path = home.root().join("guide/cooperation.json");
    let mut old: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    old.as_object_mut().unwrap().remove("unmetered");
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64;
    old["turns"] = json!(vec![now; 12]);
    fs::write(&path, old.to_string()).unwrap();
    let status = home.autonomy(&["status"]).unwrap();
    assert_eq!(status["enabled"], false);
    assert_eq!(status["renewalRequired"], true);
    let new = home.autonomy(&grant).unwrap();
    assert_eq!(new["enabled"], true);
    assert_eq!(new["requests24h"], 12);
    assert_eq!(new["renewalRequired"], false);
    assert!(new.get("remaining").is_none());
}

#[test]
fn daily_research_is_separately_enrolled_and_never_exports_private_index() {
    let home = Home::new();
    let file = home.root().join("devices.json");
    let mut devices: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
    devices[2]["dispatch"] = json!(true);
    fs::write(file, devices.to_string()).unwrap();
    let path = home.0.join("README.md");
    fs::write(&path, "视觉与记忆，隐藏的个人记录").unwrap();
    let ctx = Some(json!({"index":path,"skip":["已读概念"]}));
    let args = [
        "research",
        "on",
        "08:30",
        "lab",
        "qa",
        "portable",
        "--confirm",
    ];
    assert!(home.run(&args, ctx.clone()).is_none());
    home.autonomy(&["on", "lab", "qa", "portable", "--confirm"])
        .unwrap();
    assert!(home.run(&args[..6], ctx.clone()).is_none());
    assert!(
        home.run(
            &["research", "on", "08:30", "lab", "qa", "lab", "--confirm"],
            ctx.clone()
        )
        .is_none()
    );
    assert_eq!(home.run(&args, ctx).unwrap()["enabled"], true);
    let view = home.run(&["board", "list"], None).unwrap();
    assert_eq!(view["research"]["clock"], "08:30");
    for private in ["已读概念", "README.md", "个人记录", "enrollment", "grant"] {
        assert!(!view.to_string().contains(private));
    }
    home.autonomy(&["off"]).unwrap();
    assert_eq!(
        home.run(&["research", "status"], None).unwrap()["enabled"],
        false
    );
    assert_eq!(
        home.run(&["research", "off"], None).unwrap()["enabled"],
        false
    );
}

#[test]
fn repair_is_bound_to_current_enrollment_and_independently_revocable() {
    let h = Home::new();
    let start = ["repair", "on", "--confirm"];
    assert!(h.autonomy(&start).is_none());
    let enroll = ["on", "lab", "portable", "--confirm"];
    assert_eq!(h.autonomy(&enroll).unwrap()["repairEnabled"], false);
    assert!(h.autonomy(&["repair", "on"]).is_none());
    assert_eq!(h.autonomy(&start).unwrap()["repairEnabled"], true);
    assert_eq!(
        h.autonomy(&["repair", "off"]).unwrap()["repairEnabled"],
        false
    );
    assert_eq!(h.autonomy(&start).unwrap()["repairEnabled"], true);
    h.inventory("demo-replaced");
    assert!(h.autonomy(&start).is_none());
    assert_eq!(h.autonomy(&enroll).unwrap()["repairEnabled"], false);
    assert_eq!(h.autonomy(&start).unwrap()["repairEnabled"], true);
    assert_eq!(h.autonomy(&["off"]).unwrap()["repairEnabled"], false);
    assert_eq!(h.autonomy(&enroll).unwrap()["repairEnabled"], false);
}
