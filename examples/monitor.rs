// Register one trusted local metrics source. Only matching inventory entries participate.
use cueup::projects::{Project, Reader};
static PROJECTS: [Project; 1] = [Project {
    id: "feed",
    project: "资料同步",
    title: "订阅源同步",
    device: "research",
    evidence: Some("输入为上游更新时间，结束为解析程序返回时间。"),
    reader: Reader::LocalJson("feed.json"),
}];

fn main() -> std::process::ExitCode {
    cueup::main_with_projects(&PROJECTS)
}
