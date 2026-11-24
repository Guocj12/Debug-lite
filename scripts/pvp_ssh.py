#!/usr/bin/env python3
"""pvp_ssh.py -- 部署用 SSH/SFTP 小工具（paramiko）。

为什么不用 scp：
  * scp 会走交互式密码（Windows 上 OpenSSH 的 scp 读不到 pwsh 的管道密码）；
  * paramiko 是纯 Python 实现，密码只从**环境变量**读，绝不出现在 argv / 文件里。

密码来源（按顺序）：PVP_SSH_PASSWORD -> RP
  deploy.ps1 会把 `$env:RP` 原样传进子进程环境，本身不落盘。

用法：
  python scripts/pvp_ssh.py run    --host H --user root --port 22 --command "ls -l /opt"
  python scripts/pvp_ssh.py upload --host H --user root --port 22 --local a.tar.gz \
         --remote /opt/pvp-beta-incoming/a.tar.gz [--sha256 HEX]
  python scripts/pvp_ssh.py download --host H --user root --port 22 --remote ... --local ...

退出码 = 远端命令退出码（run）；连接/校验失败 = 2。
"""

import argparse
import hashlib
import os
import posixpath
import select
import sys
import time

import paramiko

# Windows 下 stdout 被重定向时默认按本地代码页（cp936）编码，会把远端 UTF-8 中文输出显示成乱码；
# 统一改成 UTF-8（部署日志要能读）。
for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding='utf-8', errors='replace')
    except Exception:  # noqa: BLE001 - 老 Python / 非文本流忽略
        pass


def die(msg, code=2):
    print('[pvp_ssh] ERROR: %s' % msg, file=sys.stderr)
    raise SystemExit(code)


def password():
    for name in ('PVP_SSH_PASSWORD', 'RP'):
        val = os.environ.get(name)
        if val:
            return val
    die('缺少 SSH 密码：请先设置环境变量 RP（或 PVP_SSH_PASSWORD）')


def connect(args):
    client = paramiko.SSHClient()
    # 首次连接自动记录主机密钥（beta 机器，IP 固定；不把 known_hosts 写进仓库）
    client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    try:
        client.connect(
            hostname=args.host,
            port=args.port,
            username=args.user,
            password=password(),
            timeout=20,
            banner_timeout=30,
            auth_timeout=30,
        )
    except Exception as exc:  # noqa: BLE001 - 连接错误要原样报给调用方
        die('SSH 连接失败 %s@%s:%s -> %s' % (args.user, args.host, args.port, exc))
    return client


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b''):
            h.update(chunk)
    return h.hexdigest()


def remote_sha256(client, path):
    _in, out, err = client.exec_command('sha256sum %s' % shell_quote(path), timeout=120)
    text = out.read().decode('utf-8', 'replace').strip()
    rc = out.channel.recv_exit_status()
    if rc != 0:
        die('远端 sha256sum 失败: %s' % err.read().decode('utf-8', 'replace').strip())
    return text.split()[0]


def shell_quote(s):
    return "'" + str(s).replace("'", "'\\''") + "'"


def cmd_run(args):
    command = args.command
    if args.command_b64:
        # Windows 上多行命令直接当 argv 传会被拆成多个参数；改用 base64 传，避免任何引号/换行问题
        import base64
        command = base64.b64decode(args.command_b64).decode('utf-8')
    if not command:
        die('run 需要 --command 或 --command-b64')
    client = connect(args)
    chan = client.get_transport().open_session()
    chan.exec_command(command)
    if args.stdin_file:
        # 本地文件内容喂给远端命令的 stdin（例：bash -n 语法检查，不在服务器落任何文件）
        with open(os.path.abspath(args.stdin_file), 'rb') as f:
            chan.sendall(f.read())
        chan.shutdown_write()
    combined = chan.makefile('rb')
    buf = b''
    while True:
        # 阻塞读一小段，保证输出实时流回本地（部署时看得到进度）
        chunk = combined.read(4096)
        if not chunk:
            break
        buf += chunk
        sys.stdout.write(chunk.decode('utf-8', 'replace'))
        sys.stdout.flush()
    rc = chan.recv_exit_status()
    client.close()
    return rc


def cmd_upload(args):
    client = connect(args)
    local = os.path.abspath(args.local)
    if not os.path.isfile(local):
        die('本地文件不存在: %s' % local)
    size = os.path.getsize(local)
    digest = sha256_file(local)
    if args.sha256 and args.sha256.lower() != digest:
        die('本地 SHA256 不符：期望 %s 实际 %s' % (args.sha256, digest))
    remote = args.remote
    sftp = client.open_sftp()
    parent = posixpath.dirname(remote)
    # 逐级创建远端目录（/opt/pvp-beta-incoming）
    parts = []
    cur = parent
    while cur and cur != '/':
        parts.append(cur)
        cur = posixpath.dirname(cur)
    for d in reversed(parts):
        try:
            sftp.stat(d)
        except IOError:
            sftp.mkdir(d)
    t0 = time.time()
    sftp.put(local, remote, confirm=True)
    sftp.close()
    remote_digest = remote_sha256(client, remote)
    client.close()
    if remote_digest != digest:
        die('上传后校验失败：本地 %s 远端 %s' % (digest, remote_digest))
    secs = max(0.001, time.time() - t0)
    print('[pvp_ssh] uploaded %s -> %s (%d bytes, %.1f MB/s, sha256=%s)'
          % (local, remote, size, size / 1024 / 1024 / secs, digest))


def cmd_download(args):
    client = connect(args)
    sftp = client.open_sftp()
    sftp.get(args.remote, args.local)
    sftp.close()
    client.close()
    print('[pvp_ssh] downloaded %s -> %s' % (args.remote, args.local))


def build_parser():
    p = argparse.ArgumentParser(description='PVP beta deploy SSH helper')
    p.add_argument('action', choices=('run', 'upload', 'download'))
    p.add_argument('--host', required=True)
    p.add_argument('--user', default='root')
    p.add_argument('--port', type=int, default=22)
    p.add_argument('--command', default='')
    p.add_argument('--command-b64', default='')
    p.add_argument('--stdin-file', default='')
    p.add_argument('--local', default='')
    p.add_argument('--remote', default='')
    p.add_argument('--sha256', default='')
    return p


def main():
    args = build_parser().parse_args()
    if args.action == 'run':
        if not args.command and not args.command_b64:
            die('run 需要 --command 或 --command-b64')
        return cmd_run(args)
    if args.action == 'upload':
        if not args.local or not args.remote:
            die('upload 需要 --local / --remote')
        cmd_upload(args)
        return 0
    if args.action == 'download':
        if not args.local or not args.remote:
            die('download 需要 --local / --remote')
        cmd_download(args)
        return 0
    return 0


if __name__ == '__main__':
    sys.exit(main())
