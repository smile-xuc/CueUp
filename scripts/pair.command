#!/bin/zsh
# Double-click on the manager. No SSH settings, passwords or host keys are changed.
set -euo pipefail
umask 077
cd "$(dirname "$0")"
cli="$PWD/../target/release/cueup"
if [[ -x "$PWD/cueup" ]]; then
  cli="$PWD/cueup"
fi
/usr/bin/python3 -I -B - "$cli" <<'PY'
from pathlib import Path
import re
import subprocess
import sys
import uuid

def ask(script, *values):
    script = 'on run argv\n' + script + '\nend run'
    reply = subprocess.run(['/usr/bin/osascript','-e',script,*values],capture_output=True,text=True)
    if reply.returncode or reply.stdout.strip() == 'false':
        sys.exit(0)
    return reply.stdout.strip()

def notice(s):
    ask('display dialog (item 1 of argv) with title "CueUp" buttons {"好"} default button 1',s)

cli = Path(sys.argv[1])
if not cli.is_file():
    notice('没有找到已构建的 CueUp 程序。请先完成管理机安装。')
    sys.exit(1)
cfg = Path.home()/'.ssh/config'
aliases = []
if cfg.is_file():
    for line in cfg.read_text(errors='ignore').splitlines():
        fields = line.split('#',1)[0].split()
        if fields and fields[0].lower() == 'host':
            aliases.extend(v for v in fields[1:] if re.fullmatch('[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}',v))
if aliases:
    alias=ask('choose from list argv with prompt "选择已核实且能免密登录的 SSH 连接" with title "CueUp · 配对设备"',*sorted(set(aliases))[:100])
else:
    alias=ask('text returned of (display dialog "填写已有的 SSH 别名。请勿输入密码。" default answer "" with title "CueUp · 配对设备")')
if not re.fullmatch('[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}',alias):
    notice('未选择有效的连接别名。')
    sys.exit(1)
kind=ask('choose from list {"macOS · Hermes", "Windows · OpenClaw", "Linux · Codex CLI"} with prompt "这台电脑使用哪个环境？" with title "CueUp"')
profile={'macOS · Hermes':'hermes','Windows · OpenClaw':'openclaw','Linux · Codex CLI':'linux'}[kind]
name=ask('text returned of (display dialog "给设备起个容易辨认的名字" default answer (item 1 of argv) with title "CueUp")',alias)
ask('display dialog (item 1 of argv) with title "CueUp · 只读配对" buttons {"取消", "确认配对"} default button 2 cancel button 1',name+'  ·  '+kind+'\n\n请核对连接 '+alias+'。只读取设备身份摘要、硬件、工具与助手状态，不开放派单。')
result=subprocess.run([str(cli),'pair','paired-'+uuid.uuid4().hex[:12],profile,alias,name,'--confirm'],capture_output=True)
notice('已配对。请在下次启动 CueUp 时查看新设备。' if result.returncode==0 else '没有添加设备。请检查是否已配对、操作系统、可信连接与 Python 3。')
PY
