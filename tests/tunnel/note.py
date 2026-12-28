"""The tunnel as the Android app builds it (hev_note.c): before each session's
SOCKS greeting it says whose connection it passes on, as the app has it
(core/src/appof.h), so that an app picked for Tor can be told from another.

    note.py <the tunnel with hev_note.c, built by run.sh>       (macOS)
"""
import atexit, os, select, socket, struct, subprocess, sys, tempfile, time

app, tun = socket.socketpair(socket.AF_UNIX, socket.SOCK_DGRAM)
srv = socket.socket(); srv.bind(('127.0.0.1', 0)); srv.listen(16); srv.settimeout(5)
conf = tempfile.NamedTemporaryFile('w', suffix='.yml', delete=False)
conf.write(f"tunnel:\n  mtu: 1500\n  ipv4: 10.9.0.1\n  ipv6: 'fd00:9::1'\nsocks5:\n  port: {srv.getsockname()[1]}\n  address: 127.0.0.1\n  udp: 'udp'\nmisc:\n"
           "  task-stack-size: 86016\n  connect-timeout: 10000\n  log-level: warn\n")
conf.close(); atexit.register(os.unlink, conf.name)
os.set_inheritable(tun.fileno(), True)
p = subprocess.Popen([sys.argv[1], conf.name, str(tun.fileno())], pass_fds=[tun.fileno()], stdin=subprocess.DEVNULL,
                     env=dict(os.environ, ASAN_OPTIONS='detect_stack_use_after_return=0:detect_leaks=0'))
atexit.register(p.kill); tun.close()

def ck(b):
    if len(b) % 2: b += b'\0'
    s = sum(struct.unpack('!%dH' % (len(b) // 2), b))
    while s >> 16: s = (s & 0xffff) + (s >> 16)
    return ~s & 0xffff
def packet(v6, src, dst, proto, seg):
    """seg with its checksum put in, in an IP packet, as the tunnel reads one."""
    pseudo = src + dst + struct.pack('!II', len(seg), proto)
    at = 16 if proto == 6 else 6
    seg = seg[:at] + struct.pack('!H', ck(pseudo + seg)) + seg[at + 2:]
    if v6: return b'\0\0\0\x1e' + struct.pack('!IHBB', 6 << 28, len(seg), proto, 64) + src + dst + seg
    h = struct.pack('!BBHHHBBH4s4s', 0x45, 0, 20 + len(seg), 1, 0x4000, 64, proto, 0, src, dst)
    return b'\0\0\0\2' + h[:10] + struct.pack('!H', ck(h)) + h[12:] + seg
def back(v6, proto):
    end = time.time() + 5
    while time.time() < end:
        if select.select([app], [], [], 0.2)[0]:
            b = app.recv(4096)[4:]
            if v6 and b[0] >> 4 == 6 and b[6] == proto: return b[40:]
            if not v6 and b[0] >> 4 == 4 and b[9] == proto: return b[20:]
    raise SystemExit('no answer from the tunnel')

def exact(c, n):
    b = b''
    while len(b) < n:
        d = c.recv(n - len(b))
        if not d: break
        b += d
    return b

time.sleep(0.5)
bad = 0
for name, v6, proto, me, there, sport, dport in (
        ('TCP', False, 6, '10.9.0.2', '198.18.0.7', 41000, 443),      # a stand-in address, as after a lookup
        ('TCP over IPv6', True, 6, 'fd00:9::2', '2001:db8::7', 41001, 5222),
        ('UDP', False, 17, '10.9.0.2', '203.0.113.9', 41002, 443),
        ('UDP over IPv6', True, 17, 'fd00:9::2', '2001:db8::9', 41003, 50000)):
    fam = socket.AF_INET6 if v6 else socket.AF_INET
    src, dst = socket.inet_pton(fam, me), socket.inet_pton(fam, there)
    if proto == 6:
        tcp = lambda seq, ack, flags: struct.pack('!HHIIBBHHH', sport, dport, seq, ack, 5 << 4, flags, 65535, 0, 0)
        app.send(packet(v6, src, dst, 6, tcp(100, 0, 2)))
        seq = struct.unpack('!I', back(v6, 6)[4:8])[0]
        app.send(packet(v6, src, dst, 6, tcp(101, seq + 1, 16)))
    else:
        app.send(packet(v6, src, dst, 17, struct.pack('!HHHH', sport, dport, 13, 0) + b'hello'))
    c, _ = srv.accept(); c.settimeout(5)
    note, hello = exact(c, 40), exact(c, 3)
    want = bytes([6, ord('S'), proto, 6 if v6 else 4]) + struct.pack('!HH', sport, dport) + src.ljust(16, b'\0') + dst.ljust(16, b'\0')
    ok = note == want and hello == b'\5\1\0'
    if ok:                                 # and what follows is SOCKS as ever
        c.sendall(b'\5\0'); ask = exact(c, 4)
        ok = ask[:3] == bytes([5, 1 if proto == 6 else 3, 0])
    print(f"{'ok  ' if ok else 'FAIL'} {name}: {'said as the app has it, then SOCKS' if ok else (note.hex(), hello.hex(), 'wanted', want.hex())}")
    bad |= not ok
    c.close()
sys.exit(p.poll() is not None or bad)
