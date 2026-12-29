"""macOS 仅允许官方连接器联网。子进程继承系统沙盒。"""
import os
import subprocess
import sys

GUARD = ['/usr/bin/sandbox-exec', '-p', '(version 1)(allow default)(deny network*)']


def verify():
    for family, ip in [('AF_INET', '127.0.0.1'), ('AF_INET6', '::1')]:
        check = (f'import socket, errno, sys; s=socket.socket(socket.{family}); '
                 f'sys.exit(0 if s.connect_ex(("{ip}", 9)) == errno.EPERM else 1)')
        subprocess.run([*GUARD, sys.executable, '-I', '-c', check], check=True, timeout=10)


if __name__ == '__main__':
    verify()
    os.execv(GUARD[0], [*GUARD, *sys.argv[1:]])
