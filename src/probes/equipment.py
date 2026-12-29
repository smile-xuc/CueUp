"""One read-only sample. No external packages, credentials, titles or process names returned."""
import ctypes
import hashlib
import json
import os
import platform
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

def run(*args):
    return subprocess.check_output(args, stderr=subprocess.DEVNULL, timeout=4).decode(errors="ignore").strip()

def maybe(fn):
    try:
        return fn()
    except (Exception,):
        return None

def number(pat, value):
    return int(re.search(pat, value).group(1))

def read(path):
    return Path(path).read_text().strip()

system = platform.system()
home = Path.home()
if len(sys.argv) == 2 and sys.argv[1] == "identity":
    if system == "Darwin":
        raw = re.search(r'"IOPlatformUUID" = "([^"]+)"',run("/usr/sbin/ioreg","-rd1","-c","IOPlatformExpertDevice")).group(1)
    elif system == "Windows":
        import winreg
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Cryptography") as key:
            raw = winreg.QueryValueEx(key,"MachineGuid")[0]
    else:
        raw = read("/etc/machine-id")
    if not re.fullmatch(r"[A-Fa-f0-9-]{32,40}",raw):
        raise ValueError()
    print(hashlib.sha256(b"cueup/link/v1/"+raw.lower().encode()).hexdigest())
    sys.exit()

arch = {"amd64":"x86_64","aarch64":"arm64"}.get(platform.machine().lower(),platform.machine().lower())
chip = mem = free = cpu = idle = ac = gpu = physical = None
threads = os.cpu_count()
search = os.pathsep.join([os.environ.get("PATH",""),str(home/".cargo/bin"),"/opt/homebrew/bin","/usr/local/bin"])
tools = [t for t in ("node","git","cargo","rustc","docker","podman","ollama","python3","clang","chromium","firefox") if shutil.which(t,path=search)]
if system == "Darwin":
    def sysctl(k):
        return run("/usr/sbin/sysctl","-n",k)
    chip = maybe(lambda:sysctl("machdep.cpu.brand_string"))
    mem = maybe(lambda:int(sysctl("hw.memsize"))//1048576)
    physical = maybe(lambda:int(sysctl("hw.physicalcpu")))
    if chip and chip.startswith("Apple "):
        gpu = "Apple unified"
    def pages():
        stats=run("/usr/bin/vm_stat")
        return (number(r"Pages free:\s*(\d+)",stats)+number(r"Pages inactive:\s*(\d+)",stats))*number(r"page size of (\d+)",stats)//1048576
    free=maybe(pages)
    cpu=maybe(lambda:round(sum(float(n) for n in run("/bin/ps","-A","-o","%cpu=").split())/threads))
    idle=maybe(lambda:number(r'"HIDIdleTime" = (\d+)',run("/usr/sbin/ioreg","-c","IOHIDSystem"))>=120000000000)
    power=maybe(lambda:run("/usr/bin/pmset","-g","batt"))
    if power and ("AC Power" in power or "Battery Power" in power):
        ac="AC Power" in power
    for name,path in [("xcode","/Applications/Xcode.app"),("chrome","/Applications/Google Chrome.app"),("safari","/Applications/Safari.app"),("clt","/Library/Developer/CommandLineTools")]:
        if Path(path).is_dir():
            tools.append(name)
elif system == "Linux":
    content=read("/proc/cpuinfo")
    chip=maybe(lambda:re.search(r"model name\s*:\s*(.+)",content).group(1))
    cores={(a,b) for a,b in re.findall(r"physical id\s*:\s*(\d+).*?core id\s*:\s*(\d+)",content,re.S)}
    physical=len(cores) or None
    meminfo=read("/proc/meminfo")
    mem=number(r"MemTotal:\s*(\d+)",meminfo)//1024
    free=maybe(lambda:number(r"MemAvailable:\s*(\d+)",meminfo)//1024)
    def usage():
        def sample():
            ticks=list(map(int,read("/proc/stat").splitlines()[0].split()[1:9]))
            return sum(ticks),ticks[3]+ticks[4]
        t0,i0=sample()
        time.sleep(.18)
        t1,i1=sample()
        return round(100*(1-(i1-i0)/(t1-t0)))
    cpu=maybe(usage)
    sources=[maybe(lambda:read(p)) for p in Path("/sys/class/power_supply").glob("*/online")]
    if "1" in sources or "0" in sources:
        ac="1" in sources
    for p in Path("/sys/class/drm").glob("card[0-9]*/device/vendor"):
        gpu={"0x8086":"Intel","0x1002":"AMD","0x10de":"NVIDIA"}.get(maybe(lambda:read(p)))
        if gpu:
            break
    if Path("/usr/bin/Hyprland").exists():
        tools.append("hyprland")
elif system == "Windows":
    def win():
        cmd="$c=Get-CimInstance Win32_Processor | Select-Object -First 1; $m=Get-CimInstance Win32_OperatingSystem; $v=Get-CimInstance Win32_VideoController | Select-Object -First 1; @($c.Name,$c.NumberOfCores,$c.LoadPercentage,$m.TotalVisibleMemorySize,$m.FreePhysicalMemory,$v.Name)|ConvertTo-Json -Compress"
        return json.loads(run("powershell.exe","-NoProfile","-NonInteractive","-Command",cmd))
    result=maybe(win)
    if result and len(result)==6:
        chip,physical,cpu,total,avail,gpu=result
        mem,free=int(total)//1024,int(avail)//1024
    state=ctypes.create_string_buffer(12)
    if ctypes.windll.kernel32.GetSystemPowerStatus(state) and state.raw[0] in (0,1):
        ac=bool(state.raw[0])
    # Query the physical console, never the SSH session. Ignore identity fields.
    def console_idle():
        from ctypes import wintypes as w
        class Session(ctypes.Structure):
            _fields_=[("state",w.DWORD),("session",w.DWORD),("counters",w.DWORD*6),
                      ("unused",w.WCHAR*70),("connect",ctypes.c_int64),("disconnect",ctypes.c_int64),
                      ("last",ctypes.c_int64),("logon",ctypes.c_int64),("now",ctypes.c_int64)]
        get_id=ctypes.windll.kernel32.WTSGetActiveConsoleSessionId
        get_id.restype=w.DWORD
        session=get_id()
        if session==0xffffffff:
            return None
        api=ctypes.windll.wtsapi32
        query=api.WTSQuerySessionInformationW
        query.argtypes=[w.HANDLE,w.DWORD,ctypes.c_int,ctypes.POINTER(ctypes.c_void_p),ctypes.POINTER(w.DWORD)]
        buf,n=ctypes.c_void_p(),w.DWORD()
        if not query(None,session,24,ctypes.byref(buf),ctypes.byref(n)):
            return None
        try:
            if not buf.value or n.value!=ctypes.sizeof(Session):
                return None
            s=ctypes.cast(buf,ctypes.POINTER(Session)).contents
            if s.state!=0 or s.session!=session or not (0<s.logon<=s.last<=s.now) or get_id()!=session:
                return None
            return s.now-s.last>=120*10000000
        finally:
            api.WTSFreeMemory(buf)
    idle=maybe(console_idle)
    for name,path in [("edge","Microsoft/Edge/Application/msedge.exe"),("chrome","Google/Chrome/Application/chrome.exe")]:
        if any((Path(os.environ[k])/path).is_file() for k in ("ProgramFiles","ProgramFiles(x86)","LOCALAPPDATA") if k in os.environ):
            tools.append(name)
def volumes():
    """Only mounted volumes. No paths, labels, mount sources or stable IDs leave this host."""
    import plistlib
    out = []
    deadline = time.monotonic() + 1.8
    def add(kind, total, avail, readonly=None, encrypted=None):
        if 0 <= avail <= total and total >= 1048576 and len(out) < 12:
            out.append(dict(kind=kind, total=total//1048576, free=avail//1048576,
                            readonly=readonly, encrypted=encrypted))
    def command(*args):
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError()
        return subprocess.check_output(args, stderr=subprocess.DEVNULL, timeout=min(.65, remaining))
    def usage(kind, root, readonly=None, encrypted=None):
        u = shutil.disk_usage(root)
        add(kind, u.total, u.free, readonly, encrypted)
    if system == "Windows":
        kernel = ctypes.windll.kernel32
        mask = kernel.GetLogicalDrives()
        maybe(lambda: usage("home",home))
        for i in range(26):
            drive = chr(65+i) + ":\\"
            if mask & (1<<i) and drive.lower() != home.anchor.lower() and kernel.GetDriveTypeW(drive)==3:
                maybe(lambda: usage("data",drive))
        return out

    # A network share can be slow or disconnected. Limit df and drop that sample on timeout.
    def share(path, ro):
        line = command("/bin/df","-kP",path).decode(errors="replace").splitlines()[-1]
        match = re.search(r"\s+(\d+)\s+\d+\s+(\d+)\s+\d+%\s+/",line)
        if match:
            add("network",int(match[1])*1024,int(match[2])*1024,ro)
    def info(path):
        return plistlib.loads(command("/usr/sbin/diskutil","info","-plist",path))
    root = {}
    if system == "Darwin":
        root = maybe(lambda: info("/System/Volumes/Data")) or {}
        if root.get("MountPoint") and maybe(lambda: os.stat(root["MountPoint"]).st_dev) != home.stat().st_dev:
            root = {}
    maybe(lambda: usage("home",home,bool(os.statvfs(home).f_flag & os.ST_RDONLY),root.get("FileVault")))
    if system == "Darwin":
        seen = {root.get("APFSContainerReference")}
        def local(path):
            disk = info(path)
            pool = disk.get("APFSContainerReference")
            if disk.get("MountPoint") != path or disk.get("Internal") is not False or (pool and pool in seen):
                return
            usage("external",path,not disk.get("Writable",False),disk.get("FileVault"))
            seen.add(pool)
        lines = command("/sbin/mount").decode(errors="replace").splitlines()
        for line in lines:
            m = re.fullmatch(r"(.+) on (/Volumes/[^/]+) \(([^, )]+)(.*)\)",line)
            if not m or time.monotonic() >= deadline:
                continue
            if m[3] in ("smbfs","nfs","afpfs"):
                maybe(lambda: share(m[2],"read-only" in m[4]))
            elif m[1].startswith("/dev/") and m[3] in ("apfs","hfs","exfat","msdos","ntfs"):
                maybe(lambda: local(m[2]))
    elif system == "Linux":
        seen = {home.stat().st_dev}
        for line in read("/proc/self/mountinfo").splitlines():
            fields, _, fs = line.partition(" - ")
            parts = fields.split()
            path = parts[4].replace(r"\040"," ")
            if not path.startswith(("/mnt/","/media/","/run/media/","/srv/")) or time.monotonic() >= deadline:
                continue
            ro = "ro" in parts[5].split(",")
            if fs.split()[0] in ("nfs","nfs4","cifs","smb3"):
                maybe(lambda: share(path,ro))
            elif fs.split()[1].startswith("/dev/"):
                dev = maybe(lambda: os.stat(path).st_dev)
                if dev is not None and dev not in seen:
                    maybe(lambda: usage("data",path,ro))
                    seen.add(dev)
    return out

def label(x):
    if not x:
        return None
    return re.sub(r"[^A-Za-z0-9 ().+_-]","",x).strip()[:80] or None
print(json.dumps(dict(os={"Darwin":"macOS"}.get(system,system), arch=arch, chip=label(chip), gpu=label(gpu),
    cores=physical,threads=threads,memory=mem,available=free,disk=maybe(lambda:shutil.disk_usage(home).free//1048576),
    volumes=maybe(volumes) or [],
    cpu=min(100,max(0,cpu)) if cpu is not None else None,ac=ac,idle=idle,tools=tools)))
