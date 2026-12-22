#!/usr/bin/env python3
# linux stand-in for quirky-socket-owner: the app fails closed without it and CI runs on linux
import os
import socket
import struct
import sys


def mapped(host):
    if ":" in host:
        return socket.inet_pton(socket.AF_INET6, host)
    return bytes(10) + b"\xff\xff" + socket.inet_pton(socket.AF_INET, host)


def endpoint(field):
    address, port = field.split(":")
    words = [int(address[i : i + 8], 16) for i in range(0, len(address), 8)]
    raw = struct.pack("=%dI" % len(words), *words)
    family = socket.AF_INET6 if len(raw) == 16 else socket.AF_INET
    return mapped(socket.inet_ntop(family, raw)), int(port, 16)


def is_own(client, listener):
    for table in ("/proc/net/tcp", "/proc/net/tcp6"):
        with open(table) as rows:
            next(rows)
            for row in rows:
                fields = row.split()
                if endpoint(fields[1]) == client and endpoint(fields[2]) == listener:
                    return int(fields[7]) == os.getuid()
    return False


for line in iter(sys.stdin.readline, ""):
    client_host, client_port, listener_host, listener_port = line.split()
    own = is_own(
        (mapped(client_host), int(client_port)),
        (mapped(listener_host), int(listener_port)),
    )
    print("own" if own else "none", flush=True)
