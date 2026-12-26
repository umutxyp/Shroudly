"""The tunnel over a socket pair: a TCP client written by hand on one side, a
SOCKS5 server on the other. Connections are closed both ways while what they
sent still waits for the server, which takes it (late) or resets (reset) only
after TIME-WAIT; then new connections use the memory again.

hev-socks5-tunnel up to 2.21.0 used a connection lwIP had freed by then, and
the app ended (abort in pbuf_free or tcp_input).

    closed-both-ways.py <the tunnel, built by run.sh> late|reset       (macOS)
"""
import atexit
import os
import select
import socket
import struct
import subprocess
import sys
import threading
import time

BINARY, MODE = sys.argv[1], sys.argv[2]
OPEN = 6                                   # connections closed both ways
AGAIN = 12                                 # and new ones after them
FIN, SYN, RST, PSH, ACK = 1, 2, 4, 8, 16
CLIENT, SERVER = socket.inet_aton('10.9.0.2'), socket.inet_aton('93.184.216.34')

app, tun = socket.socketpair(socket.AF_UNIX, socket.SOCK_DGRAM)
for s in (app, tun):
    s.setsockopt(socket.SOL_SOCKET, socket.SO_SNDBUF, 1 << 20)
    s.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 1 << 20)
server = socket.socket()
server.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 4096)
server.bind(('127.0.0.1', 0))
server.listen(64)

settings = f'settings-{MODE}.yml'
with open(settings, 'w') as f:
    f.write(f"""tunnel:
  mtu: 1500
socks5:
  port: {server.getsockname()[1]}
  address: 127.0.0.1
  udp: 'tcp'
misc:
  task-stack-size: 86016
  connect-timeout: 10000
  tcp-read-write-timeout: 3600000
  log-level: warn
""")
tunnel = subprocess.Popen(
    [BINARY, settings, str(tun.fileno())], pass_fds=[tun.fileno()],
    stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
    env=dict(os.environ, ASAN_OPTIONS='detect_stack_use_after_return=0:abort_on_error=0:detect_leaks=0'))
atexit.register(tunnel.kill)
tun.close()
said = []
threading.Thread(target=lambda: [said.append(l.decode('utf8', 'replace')) for l in tunnel.stderr], daemon=True).start()


def stop(why):
    print(why, tunnel.poll(), ''.join(said)[:2500], flush=True)
    tunnel.kill()
    os._exit(2)


watchdog = threading.Timer(60, stop, ['not done in a minute'])
watchdog.daemon = True
watchdog.start()


def checksum(b):
    if len(b) & 1:
        b += b'\0'
    s = sum(struct.unpack('!%dH' % (len(b) // 2), b))
    while s >> 16:
        s = (s & 0xffff) + (s >> 16)
    return ~s & 0xffff


def send(port, seq, ack, flags, data=b''):
    """One TCP segment from the client, as the system would hand it to the tunnel."""
    t = struct.pack('!HHIIBBHHH', port, 80, seq & 0xffffffff, ack & 0xffffffff, 0x50, flags, 65535, 0, 0) + data
    c = checksum(CLIENT + SERVER + struct.pack('!BBH', 0, 6, len(t)) + t)
    t = t[:16] + struct.pack('!H', c) + t[18:]
    ip = struct.pack('!BBHHHBBH', 0x45, 0, 20 + len(t), 1, 0x4000, 64, 6, 0) + CLIENT + SERVER
    ip = ip[:10] + struct.pack('!H', checksum(ip)) + ip[12:]
    try:
        app.send(b'\0\0\0\2' + ip + t)     # macOS: the address family first
    except OSError:
        pass


class Connection:
    def __init__(self, port):
        self.port, self.seq, self.ack = port, 1000, 0
        self.taken = 1000                  # what the tunnel acknowledged
        self.window = 0                    # and what it has room for
        self.open = self.ended = False


connections = {}


def answer(seconds):
    """Reads what the tunnel sends for this long, and acknowledges it."""
    end = time.time() + seconds
    while time.time() < end:
        if not select.select([app], [], [], 0.05)[0]:
            continue
        b = app.recv(70000)[4:]
        if b[0] >> 4 != 4 or b[9] != 6:
            continue
        t = b[20:]
        _, port, seq, ack, offset, flags, window = struct.unpack('!HHIIBBH', t[:16])
        c = connections.get(port)
        if not c:
            continue
        data = t[(offset >> 4) * 4:]
        if flags & RST:
            c.open, c.ended = False, True
            continue
        if flags & ACK:
            c.taken = max(c.taken, ack)
            c.window = window
        if flags & SYN:
            c.ack, c.seq, c.open = seq + 1, ack, True
            send(port, c.seq, c.ack, ACK)
            continue
        if seq == c.ack:
            c.ack += len(data)
            if flags & FIN:
                c.ack += 1
                c.ended = True
        if data or flags & FIN:
            send(port, c.seq, c.ack, ACK)


def accept(out):
    """The SOCKS5 server's side of one connection."""
    s, _ = server.accept()
    s.recv(3, socket.MSG_WAITALL)
    s.send(b'\5\0')
    h = s.recv(4, socket.MSG_WAITALL)
    s.recv(6 if h[3] == 1 else 18, socket.MSG_WAITALL)
    s.send(b'\5\0\0\1\0\0\0\0\0\0')
    out.append(s)


def connect(port, seconds):
    c = connections[port] = Connection(port)
    got = []
    t = threading.Thread(target=accept, args=(got,), daemon=True)
    t.start()
    send(port, c.seq, 0, SYN)
    answer(seconds)
    t.join(2)
    return got[0] if got else None


time.sleep(0.5)
held = [connect(40000 + i, 0.4) for i in range(OPEN)]
if None in held or not all(c.open for c in connections.values()):
    stop('no connection to the server')
closing = list(connections.values())

# More than the server's socket takes: the rest waits in the tunnel, which
# has little room left then (with none, it would not take the end either).
for c in closing:
    waited = 0
    while waited < 0.5:
        if c.window - (c.seq - c.taken) < 6000:
            answer(0.05)
            waited += 0.05
            continue
        waited = 0
        send(c.port, c.seq, c.ack, PSH | ACK, b'x' * 1400)
        c.seq += 1400
answer(0.5)

# Closed by the server, then by the client; TIME-WAIT (2 x 1 s here) passes.
for s in held:
    s.shutdown(socket.SHUT_WR)
answer(1)
if not all(c.ended for c in closing):
    stop('the server\'s end was not passed on')
for c in closing:
    c.seq = min(c.seq, c.taken)
for _ in range(50):                        # again until it is taken, as TCP does
    left = [c for c in closing if c.taken <= c.seq]
    if not left:
        break
    for c in left:
        send(c.port, c.seq, c.ack, FIN | ACK)
    answer(0.2)
else:
    stop('the client\'s end was not taken')
for c in closing:
    c.seq += 1
answer(5)

took = []
for s in held:
    if MODE == 'reset':
        s.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack('ii', 1, 0))
        s.close()
        continue
    s.settimeout(2)
    n = 0
    try:
        while True:
            d = s.recv(65536)
            if not d:
                break
            n += len(d)
    except OSError:
        pass
    took.append(n)
if MODE == 'late':
    print('waited in the tunnel and arrived:', took)

for i in range(AGAIN):
    connect(41000 + i, 0.1)
answer(2)

errors = ''.join(said)
ok = tunnel.poll() is None and 'Sanitizer' not in errors
print('ok: the tunnel still runs' if ok else f'FAIL: the tunnel ended ({tunnel.poll()})')
if not ok:
    print(errors[:4000])
sys.exit(0 if ok else 1)
