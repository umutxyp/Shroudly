# The tunnel over a socket pair, a UDP app written by hand on one side and a
# SOCKS5 server on the other: a game that has shaken hands with its server and
# then says nothing while it loads must come out of the same port when it
# speaks again, or the server does not know it any more.
#
#   quiet-udp.py <tunnel> <seconds of quiet> [the app's own timeout lines ...]
#
# Exit 0: the same port; 1: another one; 2: the test itself did not work.
import atexit, os, select, socket, struct, subprocess, sys, tempfile, threading, time

binary, quiet, extra = sys.argv[1], float(sys.argv[2]), sys.argv[3:]
app, tun = socket.socketpair(socket.AF_UNIX, socket.SOCK_DGRAM)
srv = socket.socket(); srv.bind(('127.0.0.1', 0)); srv.listen(16)
conf = tempfile.NamedTemporaryFile('w', suffix='.yml', delete=False)
conf.write(f"tunnel:\n  mtu: 1500\nsocks5:\n  port: {srv.getsockname()[1]}\n  address: 127.0.0.1\n  udp: 'udp'\nmisc:\n"
           "  task-stack-size: 86016\n  connect-timeout: 10000\n  tcp-read-write-timeout: 3600000\n"
           + ''.join(f'  {x}\n' for x in extra) + '  log-level: warn\n')
conf.close(); atexit.register(os.unlink, conf.name)
os.set_inheritable(tun.fileno(), True)
p = subprocess.Popen([binary, conf.name, str(tun.fileno())], pass_fds=[tun.fileno()], stdin=subprocess.DEVNULL,
                     env=dict(os.environ, ASAN_OPTIONS='detect_stack_use_after_return=0:detect_leaks=0'))
atexit.register(p.kill); tun.close()

came = []                # (the port the tunnel sent from, what), in order
def associate(c):
    c.recv(3); c.sendall(b'\5\0'); h = c.recv(4); c.recv(6 if h[3] == 1 else 18)
    u = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); u.bind(('127.0.0.1', 0))
    c.sendall(b'\5\0\0\1' + socket.inet_aton('127.0.0.1') + struct.pack('!H', u.getsockname()[1]))
    while True:
        r, _, _ = select.select([c, u], [], [])
        if c in r and not c.recv(1): break
        if u in r:
            b, a = u.recvfrom(4096); came.append((a[1], b[10:])); u.sendto(b[:10] + b'answer to ' + b[10:], a)
    c.close(); u.close()
def serve():
    while True: threading.Thread(target=associate, args=(srv.accept()[0],), daemon=True).start()
threading.Thread(target=serve, daemon=True).start()

def ck(b):
    s = sum(struct.unpack('!%dH' % (len(b) // 2), b))
    while s >> 16: s = (s & 0xffff) + (s >> 16)
    return ~s & 0xffff
def say(data):
    """Sent from the app's one port to the game's server; whether it was answered."""
    u = struct.pack('!HHHH', 40000, 50000, 8 + len(data), 0) + data
    i = struct.pack('!BBHHHBBH4s4s', 0x45, 0, 20 + len(u), 1, 0x4000, 64, 17, 0, socket.inet_aton('10.9.0.2'), socket.inet_aton('128.116.0.1'))
    app.send(b'\0\0\0\2' + i[:10] + struct.pack('!H', ck(i)) + i[12:] + u)
    end = time.time() + 3
    while time.time() < end:
        if select.select([app], [], [], 0.1)[0]:
            b = app.recv(4096)[4:]
            if b[9] == 17 and b[28:] == b'answer to ' + data: return True
    return False

time.sleep(0.5)
if not say(b'hello'): print('no answer to the first datagram'); sys.exit(2)
time.sleep(quiet)
if not say(b'loaded'): print('no answer after the quiet'); sys.exit(2)
same = len({x[0] for x in came}) == 1
print(f'{quiet:g} s of quiet{"".join(", " + x for x in extra)}: {"the same port" if same else "ANOTHER port: the server sees somebody else"} {[x[0] for x in came]}')
sys.exit(0 if same else 1)
