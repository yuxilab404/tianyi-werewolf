"""Apply a process-local IP socket kill rule, then exec the real DSH."""
import ctypes as c
import os
import socket
import sys


class Comparison(c.Structure):
    _fields_ = [('arg', c.c_uint), ('op', c.c_uint),
                ('a', c.c_uint64), ('b', c.c_uint64)]


def check(code):
    if code != 0:
        raise RuntimeError(f'libseccomp error {code}')


lib = c.CDLL('libseccomp.so.2')
lib.seccomp_init.restype = c.c_void_p
ctx = c.c_void_p(lib.seccomp_init(0x7fff0000))  # SCMP_ACT_ALLOW
if not ctx:
    raise RuntimeError('seccomp_init failed')
for family in (socket.AF_INET, socket.AF_INET6):
    arg = Comparison(0, 4, family, 0)  # SCMP_CMP_EQ
    check(lib.seccomp_rule_add_array(
        ctx, c.c_uint(0x80000000),  # SCMP_ACT_KILL_PROCESS
        lib.seccomp_syscall_resolve_name(b'socket'), 1, c.byref(arg)))
check(lib.seccomp_load(ctx))
os.execv(sys.argv[1], sys.argv[1:])
