mod balance;
mod board;
mod brief;
mod chat;
mod collect;
mod config;
mod delivery;
mod dispatch;
mod equipment;
mod guard;
mod guide;
mod home_assistant;
mod http;
mod inference;
mod journal;
mod local;
mod model;
mod nearby;
mod process;
pub mod projects;
mod refresh;
mod report;
mod routing;
mod sessions;
mod spaces;
mod store;
mod telegram;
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
const USAGE: &str = "cueup serve [--chat [--key-stdin]] | research status|off|on HH:MM <workers> --confirm | autonomy status|off|on <device>... --confirm|pause|resume <project> --confirm|conversation on --confirm|conversation off|repair on --confirm|repair off|retest <id> <revision> --confirm | brief | board relay <actor> <id> <revision> [--confirm] | board list | board follow-up <id> <note> <revision> --confirm | board inbox <device:bot> | board ask <from> <to> < issue.json | board post <actor> <id> <revision> < update.json | advise [balance [caches]|devices|agent|mac|linux|windows|vm|browser|build|review|research|diagnose|models] | nearby | pair <id> <profile> <alias> <name> --confirm | pair remove <id> --confirm | ledger [resolve <generation> verified|stopped --confirm] | assess <device> <model> <task> --confirm | infer <device> <model> <task> --action <id> [--version <digest> --confirm] | route [--compute lan|cloud] [--runtime hermes|openclaw] | plugin daily-summary | status | refresh | check <id> | plan <id> [--bot <id>] [--project <name>] | send <id> [--bot <id>] [--project <name>] --confirm < task.txt | run <device:bot>... [--project <name>] [--for <task>] [--detach] [--confirm] | resume|branch <receipt> [--detach] [--confirm] | follow <batch> | telegram <device> [--project <name>] < event.json | space <key> <terminal|browser|files|outputs|list|init> | report [--stdin] | build";
async fn run(args: &[&str], projects: &'static [Project]) -> Result<()> {
    let result = match args {
        ["serve"] | ["serve", "--chat"] | ["serve", "--chat", "--key-stdin"] => {
            let chat = if args.len() > 1 {
                Some(chat::Gateway::configured(args.len() == 3)?)
            } else {
                None
            };
            let rows = config::load()?;
            let scans = refresh::Refresh::new(rows.clone(), projects)?;
            let listener = TcpListener::bind(http::ADDRESS).await?;
            tokio::spawn(board::autonomy::research::watch(
                scans.clone(),
                rows.clone(),
            ));
            tokio::spawn(board::autonomy::conversation::watch(
                scans.clone(),
                rows.clone(),
            ));
            tokio::spawn(board::autonomy::watch(scans.clone(), rows));
            return http::serve(listener, scans, chat).await;
        }
        ["route", opts @ ..] => routing::route(opts).await?,
        ["plugin", "daily-summary"] => routing::daily_summary(
            &http::fetch("status").await?,
            &config::load()?,
            model::now(),
        )?,
        ["advise", opts @ ..] => guide::advise(opts).await?,
        ["nearby"] => nearby::discover().await,
        ["pair", opts @ ..] => nearby::pair(opts).await?,
        ["ledger", opts @ ..] => guard::inspect(opts)?,
        ["autonomy", "retest", id, revision, "--confirm"] => {
            board::autonomy::retest(id, revision.parse()?, projects).await?
        }
        ["research", opts @ ..] => board::autonomy::research::configure(opts)?,
        ["autonomy", opts @ ..] => board::autonomy::configure(opts)?,
        ["board", "relay", opts @ ..] => board::relay(opts).await?,
        ["board", opts @ ..] => board::execute(opts)?,
        ["assess" | "infer", ..] => inference::execute(args).await?,
        ["brief"] => brief::overview(&http::fetch("status").await?, model::now()),
        [action @ ("refresh" | "status")] => serde_json::to_value(http::fetch(action).await?)?,
        ["check", id] => dispatch::check(id).await?,
        ["telegram", args @ ..] => telegram::execute(args)?,
        ["space", key, action] => spaces::execute(key, action)?,
        ["follow", batch] => return delivery::follow(batch).await,
        ["run" | "resume" | "branch", ..] => sessions::execute(args).await?,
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
            Some(&"research") => {
                eprintln!("无法配置每日研究。请核对索引、时间和至少三台不同的已获授权工作机。")
            }
            Some(&"board") if args.get(1) == Some(&"relay") => {
                eprintln!("未确认协作回帖，请先核对原帖、执行记录和授权，勿直接重派。")
            }
            Some(&"board") => {
                eprintln!("留言未完成。请用 board list 核对成员、当前进度和版本，只提交脱敏短句。")
            }
            Some(&"pair") => {
                eprintln!("配对未完成。请核实已有可信连接、系统类型、重复设备或本机权限。")
            }
            Some(&"infer" | &"assess") => eprintln!(
                "未获得模型结果。请核实本地服务授权、版本、评测与可用容量。不会改用云端。"
            ),
            Some(&"telegram") => {
                eprintln!("未登记 Telegram 回执，请检查观察权限、消息标识、原始时间及项目归属。")
            }
            Some(&"serve") => {
                eprintln!("CueUp 启动失败，请检查设备清单、可选对话配置和本机端口 4178。")
            }
            Some(&"report" | &"build") => eprintln!("报告生成失败，请检查快照格式和大小。"),
            Some(&"follow") => {
                eprintln!("取回未获确认。若批次仍可用，请用同一批次号重试 follow，勿重新派单。")
            }
            Some(&"send" | &"run" | &"resume" | &"branch") => {
                eprintln!("未获得结果，请核实授权及原机状态，避免重复派单。")
            }
            _ => eprintln!("请检查服务、清单和参数。用法 {USAGE}"),
        }
        ExitCode::FAILURE
    }
}

#[cfg(test)]
mod tests;
