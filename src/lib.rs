mod brief;
mod collect;
mod config;
mod dispatch;
mod home_assistant;
mod http;
mod journal;
mod local;
mod model;
mod process;
pub mod projects;
mod refresh;
mod report;
mod routing;
mod sessions;
mod spaces;
pub use config::Profile;

use anyhow::{Result, bail, ensure};
use projects::Project;
use std::{io::Read, process::ExitCode};
use tokio::net::TcpListener;

fn input(limit: u64) -> Result<Vec<u8>> {
    let mut data = Vec::new();
    std::io::stdin().take(limit + 1).read_to_end(&mut data)?;
    ensure!(data.len() as u64 <= limit);
    Ok(data)
}
const USAGE: &str = "cueup serve | brief | route [--compute lan|cloud] [--runtime hermes|openclaw] | plugin daily-summary | status | refresh | check <id> | plan <id> [--bot <id>] [--project <name>] | send <id> [--bot <id>] [--project <name>] --confirm < task.txt | run <device:bot>... [--project <name>] [--for <task>] [--detach] [--confirm] | resume|branch <receipt> [--detach] [--confirm] | follow <batch> | space <key> <terminal|browser|files|outputs|list|init> | report [--stdin] | build";
async fn run(args: &[&str], projects: &'static [Project]) -> Result<()> {
    let result = match args {
        ["serve"] => {
            let scans = refresh::Refresh::new(config::load()?, projects)?;
            let listener = TcpListener::bind(http::ADDRESS).await?;
            return http::serve(listener, scans).await;
        }
        ["route", opts @ ..] => {
            routing::preview(&http::fetch("status").await?, &config::load()?, opts)?
        }
        ["plugin", "daily-summary"] => routing::daily_summary(
            &http::fetch("status").await?,
            &config::load()?,
            model::now(),
        )?,
        ["brief"] => brief::overview(&http::fetch("status").await?, model::now()),
        [action @ ("refresh" | "status")] => serde_json::to_value(http::fetch(action).await?)?,
        ["check", id] => dispatch::check(id).await?,
        ["space", key, action] => spaces::execute(key, action)?,
        ["run" | "resume" | "branch" | "follow", ..] => sessions::execute(args).await?,
        ["plan" | "send", ..] => dispatch::execute(args).await?,
        ["report"] | ["report", "--stdin"] => {
            let data = if args.len() == 2 {
                Some(input(524288)?)
            } else {
                None
            };
            print!("{}", report::offline(data.as_deref())?);
            return Ok(());
        }
        ["build"] => {
            std::fs::create_dir_all("dist")?;
            std::fs::write("dist/index.html", report::offline(None)?)?;
            println!("离线示例已生成，打开 dist/index.html 即可。");
            return Ok(());
        }
        ["--version"] => {
            println!("CueUp {}", env!("CARGO_PKG_VERSION"));
            return Ok(());
        }
        ["--help"] | [] => {
            println!("{USAGE}");
            return Ok(());
        }
        _ => bail!("arguments"),
    };
    println!("{result}");
    Ok(())
}

/// Private launchers may supply compiled-in project definitions. No plugins or scripts
/// are loaded from imported snapshots, the web UI, or the device inventory.
pub fn main_with_projects(projects: &'static [Project]) -> ExitCode {
    let args: Vec<_> = std::env::args().skip(1).collect();
    let args: Vec<_> = args.iter().map(String::as_str).collect();
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("runtime");
    if rt.block_on(run(&args, projects)).is_ok() {
        ExitCode::SUCCESS
    } else {
        // Never include raw command output, input data or transport errors.
        match args.first() {
            Some(&"serve") => eprintln!("CueUp 启动失败，请检查设备清单和本机端口 4178。"),
            Some(&"report" | &"build") => eprintln!("报告生成失败，请检查快照格式和大小。"),
            Some(&"send" | &"run" | &"resume" | &"branch" | &"follow") => {
                eprintln!("未获得结果，请核实授权及原机状态，避免重复派单。")
            }
            _ => eprintln!("请检查服务、清单和参数。用法 {USAGE}"),
        }
        ExitCode::FAILURE
    }
}

#[cfg(test)]
mod tests;
