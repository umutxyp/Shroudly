/*
 * raw_windows.c — ADVANCED (packet-layer) desync backend for Windows.
 *
 * Counterpart of raw_linux.c. Uses WinDivert 2.2 (a signed kernel driver) to
 * intercept the first outbound TLS/HTTP data packet and, by configuration:
 *   - inject a low-TTL / bad-checksum FAKE copy (scrambled SNI) that reaches the
 *     DPI but dies before the server, then re-inject the real packet unchanged;
 *   - sequence-overlap the real first segment (split-seqovl); or
 *   - send it as fakedsplit / fakeddisorder.
 * It also captures INBOUND 80/443 segments to DROP the forged RSTs a censor
 * injects to tear a blocked connection down, and to measure the hop distance to
 * the server from the SYN-ACK TTL for the decoy's TTL.
 *
 * Of outbound UDP it takes only what it acts on, tested in the kernel (see
 * udpdpi.h, "Kernel pre-filters"): a QUIC long header to port 443, and
 * Discord's IP discovery request or a STUN Binding request on the voice ports.
 * A call's own datagrams never come up to this loop, so nothing here can add
 * delay or loss to a call.
 *
 * Other programs' DNS questions (UDP port 53, IPv4 and IPv6) go to the DNS
 * gate when the app gives it its forwarder (--dns-gate, dnsgate.h): a program
 * that ignores the proxy then gets encrypted DNS's answer, not the network's
 * forged one. Whatever the gate does not answer goes on unchanged.
 *
 * Traffic to a local, private or special address is never changed, and a
 * reset is only dropped from a server this engine recently desynced
 * (rawscope.h). A server the decoy itself reaches and upsets (a TLS alert
 * right after a decoyed ClientHello, either way) gets no more decoys for a
 * while, only the cut (rawscope.h, "no decoy"). A server the usual way does
 * not open (its decoyed ClientHello goes out again, unanswered) gets the
 * stronger way for a while: more decoys, kept from the server by the TCP
 * timestamp, and a ClientHello for an allowed name in front of the real one
 * (rawscope.h, "escalate"; tcpdpi.h, tcpdpi_build_strong4).
 *
 * This defeats stateful DPI (Iran/China) and the inbound-RST teardown Turkish
 * networks (Türk Telekom, Turkcell) use, which the userspace engine cannot.
 *
 * Compiled only when SHROUDLY_RAW is defined, on Windows. Links against
 * WinDivert.dll (and needs WinDivert.sys + WinDivert64.sys present at runtime).
 * Requires Administrator (the driver loads on first open).
 *
 * The x64 Windows package ships WinDivert.dll + WinDivert64.sys next to
 * shroudly-core-adv.exe (scripts/fetch-windivert.js). WinDivert has no ARM64
 * build. If the driver cannot load, the backend reports an error and the app
 * falls back to the default engine.
 *
 * A WinDivert failure is reported as a JSON line with Windows' own error
 * code (report_windivert_error): this engine always runs elevated, so the
 * code is what tells a missing file from Windows or an antivirus refusing
 * the driver (electron/security-block.js), which is what usually stops it.
 */
#ifdef SHROUDLY_RAW
#ifdef _WIN32

#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <winsock2.h>
#include <windows.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>

#include "proto.h"
#include "udpdpi.h"
#include "platform.h"
#include "raw_windows.h"
#include "raw_desync.h"
#include "tcpdpi.h"
#include "rawscope.h"
#include "dnsgate.h"
#include "udpgate.h"
#include "rawown.h"

/* ── Minimal WinDivert 2.2 declarations (avoid needing the SDK header) ───────
 * Must match include/windivert.h of the bundled release byte for byte. */
typedef struct {
  INT64  Timestamp;
  UINT32 Layer:8;
  UINT32 Event:8;
  UINT32 Sniffed:1;
  UINT32 Outbound:1;
  UINT32 Loopback:1;
  UINT32 Impostor:1;
  UINT32 IPv6:1;
  UINT32 IPChecksum:1;
  UINT32 TCPChecksum:1;
  UINT32 UDPChecksum:1;
  UINT32 Reserved1:8;
  UINT32 Reserved2;
  union {
    struct { UINT32 IfIdx; UINT32 SubIfIdx; } Network;
    UINT8 Reserved3[64];
  };
} WINDIVERT_ADDRESS; /* 80 bytes */

#define WINDIVERT_LAYER_NETWORK 0
#define WINDIVERT_HELPER_NO_REPLACE 0

typedef HANDLE (*PFN_Open)(const char*, int, INT16, UINT64);
typedef BOOL   (*PFN_Recv)(HANDLE, void*, UINT, UINT*, WINDIVERT_ADDRESS*);
typedef BOOL   (*PFN_Send)(HANDLE, const void*, UINT, UINT*, const WINDIVERT_ADDRESS*);
typedef BOOL   (*PFN_Close)(HANDLE);
typedef BOOL   (*PFN_Shutdown)(HANDLE, int);
typedef BOOL   (*PFN_CalcCsum)(void*, UINT, const WINDIVERT_ADDRESS*, UINT64);

static PFN_Open     p_Open;
static PFN_Recv     p_Recv;
static PFN_Send     p_Send;
static PFN_Close    p_Close;
static PFN_Shutdown p_Shutdown;
static PFN_CalcCsum p_CalcCsum;

/* The packet hook. g_handle is what other threads see and send on (the DNS
 * gate's), under g_hook_lock: once it is taken away there nothing of theirs
 * reaches it. g_hook is the same handle, the packet loop's own: it reads and
 * sends on it until the read ends, and then says so (g_hook_idle); only after
 * that is it closed. Closed under the loop, its number could be any other
 * handle's a moment later. */
static HANDLE g_handle = INVALID_HANDLE_VALUE;
static HANDLE g_hook = INVALID_HANDLE_VALUE;
static SRWLOCK g_hook_lock = SRWLOCK_INIT;
static HANDLE g_hook_idle = NULL;     /* set while the loop holds no hook */
/* Taking the hook, letting go of it (standby) and the stop, one at a time: a
 * standby that came while the driver was being opened left the new hook open
 * with nobody reading it, and the computer without its web. */
static HANDLE g_life = NULL;
static INIT_ONCE g_life_once = INIT_ONCE_STATIC_INIT;
#define LIFE_WAIT_MS 8000   /* a driver that never answers must not hold up a stop */
static volatile int g_over = 0;       /* a stop came: nothing is opened any more */
static volatile int g_run = 0;
static volatile LONG g_standby = 0;   /* raw_windows_pause: hook closed, driver unloaded */
static volatile LONG g_resumes = 0;
/* unload_driver: 0 not yet, 1 under way, 2 done; set back to 0 when standby
 * ends, so the next stop unloads the driver loaded again. */
static volatile LONG g_unload_state = 0;
static int g_quic_block = 1;      /* drop QUIC Initial -> browsers fall to TCP */
static int g_udp_fake = 1;        /* decoys ahead of Discord voice datagrams */
static int g_fake_repeats = 6;    /* decoy datagrams per voice flow */
static udp_flow_table g_flows;    /* first-N-per-flow bookkeeping */
static raw_config g_cfg;
static int g_alert_watch = 0;     /* 1: inbound plaintext TLS alerts are captured */
static int g_udp_match = 0;       /* 1: the kernel tests UDP payloads (udpdpi.h) */
static uint16_t g_ipid = 0x1000; /* rolling IP id for our crafted segments */
static int g_gate = 0;            /* 1: DNS questions go to the gate (dnsgate.h) */
/* The UDP gate (udpgate.h): a handle of its own, below the main one, so what
 * the main one passes on comes to it next and the main filter never changes. */
#define UGATE_PRIORITY (-1)
static HANDLE g_ugate_handle = INVALID_HANDLE_VALUE;
static HANDLE g_ugate_done = NULL;             /* set as its loop ends */
static SRWLOCK g_ugate_lock = SRWLOCK_INIT;   /* shared: a send; exclusive: the close */
static CRITICAL_SECTION g_ugate_cs;           /* turning it on and off, from two threads */
static INIT_ONCE g_ugate_once = INIT_ONCE_STATIC_INIT;
static int g_ugate = 0;                       /* 1: on */
static int g_ugate_want = 0;                  /* 1: F.udpgate asks for it (kept over a standby) */
static udpgate_conf g_ugate_conf;

static uint32_t rd32be(const uint8_t *p) {
  return ((uint32_t)p[0]<<24)|((uint32_t)p[1]<<16)|((uint32_t)p[2]<<8)|p[3];
}
static void wr32be(uint8_t *p, uint32_t v) {
  p[0]=(uint8_t)(v>>24); p[1]=(uint8_t)(v>>16); p[2]=(uint8_t)(v>>8); p[3]=(uint8_t)v;
}

/* One error line for the app (advanced-mode.js reads the status file this
 * goes to): code, Windows' error, and the plain words an older app shows. */
static void report_windivert_error(const char *code, const char *what, DWORD err) {
  fprintf(stderr, "{\"type\":\"error\",\"code\":\"%s\",\"win32\":%lu,\"msg\":\"%s failed (%lu)\"}\n",
          code, (unsigned long)err, what, (unsigned long)err);
  fflush(stderr);
}

/* Windows said "not found" (2, 3) about the driver although our files are
 * here. WinDivertOpen starts any service named "WinDivert" it finds, and
 * leaves the one it made behind when that one does not start. Two ways that
 * happens:
 *   - another program that used WinDivert (GoodbyeDPI, zapret, a VPN) left
 *     its service pointing at a folder since deleted;
 *   - the kernel cannot read the folder Shroudly runs from (a network or
 *     substituted drive, a folder only this user can see).
 * repair_stale_service deletes a stopped "WinDivert" service: stopped, no
 * one uses it, and the next open makes a fresh one. One that runs is
 * someone's in use and stays. use_system_copy then puts the driver where
 * the kernel can always read it and only an administrator can write
 * (Common Files\Shroudly, from the registry, never from the environment)
 * and loads it from there. Each says what it did in a "driver" line. */
static HMODULE g_wd_mod;

static int bind_windivert(HMODULE m) {
  if (!m) return -1;
  p_Open     = (PFN_Open)    GetProcAddress(m, "WinDivertOpen");
  p_Recv     = (PFN_Recv)    GetProcAddress(m, "WinDivertRecv");
  p_Send     = (PFN_Send)    GetProcAddress(m, "WinDivertSend");
  p_Close    = (PFN_Close)   GetProcAddress(m, "WinDivertClose");
  p_Shutdown = (PFN_Shutdown)GetProcAddress(m, "WinDivertShutdown");
  p_CalcCsum = (PFN_CalcCsum)GetProcAddress(m, "WinDivertHelperCalcChecksums");
  return (p_Open && p_Recv && p_Send && p_Close && p_CalcCsum) ? 0 : -1;
}

static int repair_stale_service(void) {
  int fixed = 0, gone = 0;
  SC_HANDLE scm = OpenSCManagerW(NULL, NULL, SC_MANAGER_CONNECT);
  if (!scm) return 0;
  SC_HANDLE svc = OpenServiceW(scm, L"WinDivert", SERVICE_QUERY_CONFIG | SERVICE_QUERY_STATUS | DELETE);
  if (svc) {
    SERVICE_STATUS st;
    union { QUERY_SERVICE_CONFIGW c; BYTE b[8192]; } cfg;
    DWORD need = 0;
    if (QueryServiceStatus(svc, &st) && st.dwCurrentState == SERVICE_STOPPED) {
      /* Whether its driver file is gone, for the log. */
      if (QueryServiceConfigW(svc, &cfg.c, sizeof(cfg), &need) && cfg.c.lpBinaryPathName) {
        const wchar_t *img = cfg.c.lpBinaryPathName;
        wchar_t full[1024];
        full[0] = 0;
        if (!wcsncmp(img, L"\\??\\", 4) || !wcsncmp(img, L"\\\\?\\", 4)) img += 4;
        if (!_wcsnicmp(img, L"\\SystemRoot\\", 12)) {
          UINT n = GetWindowsDirectoryW(full, 512);
          if (n > 0 && n < 512) _snwprintf(full + n, 1024 - n, L"\\%ls", img + 12); else full[0] = 0;
        } else if (img[0] && img[1] == L':') {
          _snwprintf(full, 1024, L"%ls", img);
        } else if (img[0]) {
          UINT n = GetWindowsDirectoryW(full, 512);
          if (n > 0 && n < 512) _snwprintf(full + n, 1024 - n, L"\\%ls", img); else full[0] = 0;
        }
        full[1023] = 0;
        gone = full[0] && GetFileAttributesW(full) == INVALID_FILE_ATTRIBUTES;
      }
      if (DeleteService(svc) || GetLastError() == ERROR_SERVICE_MARKED_FOR_DELETE) fixed = 1;
    }
    CloseServiceHandle(svc);
  }
  CloseServiceHandle(scm);
  printf("{\"type\":\"driver\",\"stale\":%d,\"file_gone\":%d}\n", fixed, gone);
  fflush(stdout);
  if (fixed) Sleep(300);
  return fixed;
}

/* 1 if the two files hold the same bytes. */
static int same_file(const wchar_t *a, const wchar_t *b) {
  HANDLE fa = CreateFileW(a, GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_DELETE, NULL, OPEN_EXISTING, 0, NULL);
  HANDLE fb = CreateFileW(b, GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_DELETE, NULL, OPEN_EXISTING, 0, NULL);
  int same = fa != INVALID_HANDLE_VALUE && fb != INVALID_HANDLE_VALUE;
  static BYTE ba[65536], bb[65536];
  while (same) {
    DWORD na = 0, nb = 0;
    if (!ReadFile(fa, ba, sizeof(ba), &na, NULL) || !ReadFile(fb, bb, sizeof(bb), &nb, NULL) || na != nb) { same = 0; break; }
    if (na == 0) break;
    if (memcmp(ba, bb, na) != 0) same = 0;
  }
  if (fa != INVALID_HANDLE_VALUE) CloseHandle(fa);
  if (fb != INVALID_HANDLE_VALUE) CloseHandle(fb);
  return same;
}

static int use_system_copy(void) {
  wchar_t dst[MAX_PATH], src[MAX_PATH], from[MAX_PATH], to[MAX_PATH];
  DWORD sz = sizeof(dst);
  int ok = 0;
  /* Common Files, as Windows keeps it (not %CommonProgramFiles%, which the
   * user who started this could have set anywhere). */
  if (RegGetValueW(HKEY_LOCAL_MACHINE, L"SOFTWARE\\Microsoft\\Windows\\CurrentVersion", L"CommonFilesDir",
                   RRF_RT_REG_SZ, NULL, dst, &sz) != ERROR_SUCCESS) goto out;
  dst[MAX_PATH - 1] = 0;
  size_t dl = wcslen(dst);
  if (dl < 3 || dst[1] != L':' || dl + 40 >= MAX_PATH) goto out;
  wcscat(dst, L"\\Shroudly");
  if (!CreateDirectoryW(dst, NULL) && GetLastError() != ERROR_ALREADY_EXISTS) goto out;
  DWORD at = GetFileAttributesW(dst);
  if (at == INVALID_FILE_ATTRIBUTES || !(at & FILE_ATTRIBUTE_DIRECTORY) || (at & FILE_ATTRIBUTE_REPARSE_POINT)) goto out;
  DWORD n = GetModuleFileNameW(NULL, src, MAX_PATH);
  if (n == 0 || n >= MAX_PATH) goto out;
  wchar_t *slash = wcsrchr(src, L'\\');
  if (!slash) goto out;
  *slash = 0;
  if (wcslen(src) + 20 >= MAX_PATH) goto out;
  static const wchar_t *files[] = { L"WinDivert64.sys", L"WinDivert.dll" };
  for (int i = 0; i < 2; i++) {
    _snwprintf(from, MAX_PATH, L"%ls\\%ls", src, files[i]); from[MAX_PATH - 1] = 0;
    _snwprintf(to, MAX_PATH, L"%ls\\%ls", dst, files[i]); to[MAX_PATH - 1] = 0;
    /* A copy in use (the driver loaded from it) cannot be replaced: the
     * same bytes there are as good; anything else is not used. */
    CopyFileW(from, to, FALSE);
    if (!same_file(from, to)) goto out;
  }
  HMODULE m = LoadLibraryExW(to, NULL, LOAD_WITH_ALTERED_SEARCH_PATH);
  if (!m) goto out;
  if (bind_windivert(m) != 0) { bind_windivert(g_wd_mod); FreeLibrary(m); goto out; }
  g_wd_mod = m;
  ok = 1;
out:
  printf("{\"type\":\"driver\",\"copy\":%d}\n", ok);
  fflush(stdout);
  return ok;
}

static int load_windivert(void) {
  HMODULE m = LoadLibraryA("WinDivert.dll");
  /* 126: not there (quarantined?); 5, 225, 226: refused. */
  if (!m) { report_windivert_error("windivert_load", "Loading WinDivert.dll", GetLastError()); return -1; }
  g_wd_mod = m;
  if (bind_windivert(m) != 0) { fprintf(stderr, "WinDivert.dll missing exports\n"); return -1; }
  return 0;
}

/* Inject one of our crafted IPv4 segments (checksums already computed). Mirror
 * the captured outbound address but mark the checksums present so the stack
 * does not recompute (and overwrite a deliberately bad one). */
static void raw_send(const uint8_t *seg, int len, const WINDIVERT_ADDRESS *base) {
  if (len <= 0) return;
  WINDIVERT_ADDRESS a = *base;
  a.Outbound = 1;
  a.IPv6 = 0;
  a.IPChecksum = 1;
  a.TCPChecksum = 1;
  UINT sent = 0;
  p_Send(g_hook, seg, (UINT)len, &sent, &a);
}

static int decoy_ttl_for(uint32_t daddr);

/* Inject g_fake_repeats decoy UDP datagrams to the SAME 5-tuple: random
 * payload of the same length, valid checksums, and a TTL that should run out
 * before the server (the measured one when this address answered a TCP
 * handshake lately, else the fixed one). WinDivert injects via WFP and tags
 * its own packets, so these are never re-captured (no loop). */
static void send_udp_decoys(uint32_t saddr, uint32_t daddr, uint16_t sportn,
                            uint16_t dportn, int plen, const WINDIVERT_ADDRESS *addr) {
  if (plen <= 0 || plen > 1400) return;
  uint8_t buf[1600];
  WINDIVERT_ADDRESS a = *addr;
  uint32_t tick = (uint32_t)GetTickCount();
  int ttl = decoy_ttl_for(ntohl(daddr));
  for (int i = 0; i < g_fake_repeats; i++) {
    uint16_t ipid = (uint16_t)(tick + (uint32_t)i * 7u + 1u);
    uint32_t seed = saddr ^ (daddr << 1) ^ ((uint32_t)sportn << 3) ^
                    ((uint32_t)dportn << 5) ^ (uint32_t)i * 2654435761u ^ tick;
    int n = udp_build_decoy(buf, (int)sizeof(buf), saddr, daddr, sportn, dportn,
                            plen, ttl, ipid, seed);
    if (n <= 0) break;
    UINT s = 0;
    if (p_Send(g_hook, buf, (UINT)n, &s, &a)) rawscope_count(RAWSCOPE_UDP_DECOYS);
  }
}

/* The decoy's payload, written to pay (room for `cap` bytes, at least 100 more
 * than plen): a name the network allows (--decoy-name), where one is given and
 * fits; else the name scrambled. Returns its length. Shared by send_fake and
 * send_strong. */
static int decoy_payload(uint8_t *pay, int cap, const uint8_t *payload, int plen,
                         const proto_info *pi, int ihl, int tcphl) {
  int dlen = proto_decoy_rename(pay, cap, payload, plen, pi->kind == PROTO_TLS,
                                 pi->host_off, pi->host_len, decoy_room(plen, ihl, tcphl));
  if (dlen > 0) {
    rawscope_count(RAWSCOPE_DECOY_NAMED);
    return dlen;
  }
  memcpy(pay, payload, (size_t)plen);
  if (pi->host_off >= 0 && pi->host_off + pi->host_len <= plen) {
    for (int i = pi->host_off; i < pi->host_off + pi->host_len; i++) pay[i] ^= 0x5a;
  } else {
    for (int i = plen / 3; i < plen; i++) pay[i] ^= 0x5a;
  }
  return plen;
}

/* Send the scrambled-SNI decoy with the effective (autottl or fixed) TTL. */
static void send_fake(const uint8_t *pkt, int len, int ihl, int tcphl, int poff,
                      const proto_info *pi, int ttl, const WINDIVERT_ADDRESS *addr) {
  int plen = len - poff;
  if (plen <= 0 || plen > 1500) return;
  uint8_t pay[1600];
  int dlen = decoy_payload(pay, (int)sizeof pay, pkt + poff, plen, pi, ihl, tcphl);
  uint8_t out[1600];
  uint32_t seq = rd32be(pkt + ihl + 4);
  int eff = ttl > 0 ? ttl : g_cfg.fake_ttl;
  int n = tcpdpi_build_segment4(out, sizeof out, pkt, ihl, pkt + ihl, tcphl,
                                g_ipid++, seq, eff, pay, dlen, 1 /* bad checksum */);
  if (n > 0) raw_send(out, n, addr);
}

/* Does an alert come from as far away as the server's own SYN-ACK did? One
 * injected by a filter on the way arrives with a different hop count, and
 * must not switch the decoy off. Unknown distance: taken as the server's. */
static int alert_from_server(uint32_t key, int ttl) {
  int known = tcpdpi_hops_get(key, now_ms());
  int h = tcpdpi_hops_from_ttl(ttl);
  if (known <= 0 || h <= 0) return 1;
  return h - known <= 1 && known - h <= 1;
}

/* Effective decoy TTL for a destination IPv4 address (network order). */
static int decoy_ttl_for(uint32_t daddr) {
  if (g_cfg.autottl) {
    int hops = tcpdpi_hops_get(daddr, now_ms());
    if (hops > 0) return tcpdpi_decoy_ttl(hops, g_cfg.autottl_margin, g_cfg.autottl_min);
  }
  return g_cfg.fake_ttl;
}

/* ───────────── tlsrec: the grown connections' own hook ─────────────
 * A connection whose ClientHello record grew (handle_outbound) is five bytes
 * ahead of what its program thinks: every later outbound segment's sequence
 * and every inbound segment's acknowledgement must be shifted, pure ACKs and
 * a download's data included. Until 2.7.2 the main hook took every 443
 * segment both ways for that, the app's own (a browser's, through the proxy)
 * too, and the whole download went up to this process and back: a real cost
 * on a fast line. Since 2.7.3 only the grown connections' packets come up,
 * by their local ports, on a hook of their own:
 *   - outbound to 443 without payload (with payload the main hook takes it);
 *   - inbound from 443, but not what the main hook takes (resets, SYN-ACKs,
 *     plaintext alerts).
 * Its filter names the ports of the connections in the translation table;
 * when a new one grows, a hook with the new list is opened before the grown
 * ClientHello leaves, and the old one is shut and read empty by its own
 * thread, then closed. For the moment both are open a packet could be taken
 * by both: what was translated is remembered (gsig_*) and not translated
 * twice. Ports of ended connections stay in the list until some pile up or
 * none are left. More connections than the filter can name: one hook for
 * every 443 packet of that kind, as before. The table is shared between the
 * threads under g_xl_lock. */
#define GROW_PRIORITY 1          /* above the main hook (0) and the UDP gate (-1) */
#define GROW_PORTS_MAX 48        /* two tests each: well inside WinDivert's 256 */
#define GROW_STALE_MAX 16        /* ended connections' ports kept before a new list */
#define GROW_LOOK_MS 2000        /* how often the main loop looks for ended ones */

static SRWLOCK g_xl_lock = SRWLOCK_INIT;
static CRITICAL_SECTION g_grow_cs;             /* the hook's swap, from two threads */
static INIT_ONCE g_grow_once = INIT_ONCE_STATIC_INIT;
static HANDLE g_grow_handle = INVALID_HANDLE_VALUE;
static uint16_t g_grow_ports[GROW_PORTS_MAX];
static int g_grow_n = 0;                       /* ports the open hook names */
static int g_grow_all = 0;                     /* 1: it takes every grown-like packet */
static int g_grow_failed = 0;                  /* 1: a hook would not open: no more growing */
static volatile LONG g_grow_threads = 0;
static uint64_t g_grow_look = 0;

static BOOL CALLBACK grow_init(PINIT_ONCE o, PVOID p, PVOID *c) {
  (void)o; (void)p; (void)c;
  InitializeCriticalSection(&g_grow_cs);
  return TRUE;
}

static int xl_has(uint32_t sa, uint32_t da, uint16_t sp, uint16_t dp) {
  AcquireSRWLockExclusive(&g_xl_lock);
  int r = tcpdpi_xlate_has(sa, da, sp, dp);
  ReleaseSRWLockExclusive(&g_xl_lock);
  return r;
}

/* A ClientHello (hello, its first byte at `first`) about to go out with its
 * record split at `cut`. */
static int xl_begin(uint32_t sa, uint32_t da, uint16_t sp, uint16_t dp, uint32_t first, const uint8_t *hello, int cut) {
  AcquireSRWLockExclusive(&g_xl_lock);
  int r = tcpdpi_xlate_begin(sa, da, sp, dp, first + (uint32_t)cut, TCPDPI_TLSREC_GROWTH, now_ms());
  if (r) tcpdpi_xlate_record(sa, da, sp, dp, first, hello, cut);
  ReleaseSRWLockExclusive(&g_xl_lock);
  return r;
}

static void xl_end(uint32_t sa, uint32_t da, uint16_t sp, uint16_t dp) {
  AcquireSRWLockExclusive(&g_xl_lock);
  tcpdpi_xlate_end(sa, da, sp, dp);
  ReleaseSRWLockExclusive(&g_xl_lock);
}

/* What was translated lately, by its translated headers (under g_xl_lock). */
typedef struct { uint32_t sa, da, seq, ack; uint16_t sp, dp, id, len; uint64_t t; } grow_sig;
#define GSIG_SLOTS 1024
#define GSIG_MS 3000
static grow_sig g_gsig[GSIG_SLOTS];

static void gsig_of(const uint8_t *pkt, int ihl, UINT len, grow_sig *g) {
  const uint8_t *tcp = pkt + ihl;
  g->sa = rd32be(pkt + 12); g->da = rd32be(pkt + 16);
  g->sp = (uint16_t)((tcp[0] << 8) | tcp[1]); g->dp = (uint16_t)((tcp[2] << 8) | tcp[3]);
  g->seq = rd32be(tcp + 4); g->ack = rd32be(tcp + 8);
  g->id = (uint16_t)((pkt[4] << 8) | pkt[5]); g->len = (uint16_t)len;
}

static unsigned gsig_slot(const grow_sig *g) {
  uint32_t h = g->seq * 2654435761u ^ g->ack ^ ((uint32_t)g->sp << 16 | g->dp) ^ g->id;
  return (h ^ (h >> 15)) & (GSIG_SLOTS - 1);
}

static int gsig_seen(const grow_sig *g, uint64_t now) {
  const grow_sig *s = &g_gsig[gsig_slot(g)];
  return s->t && now - s->t <= GSIG_MS && s->sa == g->sa && s->da == g->da && s->sp == g->sp &&
         s->dp == g->dp && s->seq == g->seq && s->ack == g->ack && s->id == g->id && s->len == g->len;
}

/* Shift one IPv4 TCP segment of a grown connection, either way; the
 * connection is forgotten at its RST or a new SYN, and some time after a FIN
 * (tcpdpi.h). 1 when changed (its checksums are then the caller's to redo). */
static int grow_xlate(uint8_t *pkt, UINT len, int outbound) {
  int ihl = (pkt[0] & 0x0f) * 4;
  if (ihl < 20 || (int)len < ihl + 20 || pkt[9] != 6) return 0;
  uint8_t *tcp = pkt + ihl;
  uint64_t now = now_ms();
  grow_sig g; gsig_of(pkt, ihl, len, &g);
  int changed = 0;
  AcquireSRWLockExclusive(&g_xl_lock);
  if (!gsig_seen(&g, now)) {
    int hl = ((tcp[12] >> 4) & 0x0f) * 4;
    if (outbound && (tcp[13] & 0x12) == 0x02) {
      tcpdpi_xlate_end(g.sa, g.da, g.sp, g.dp);                                /* SYN: a new connection */
    } else if (outbound) {
      uint32_t s = g.seq;
      changed = tcpdpi_xlate_out(g.sa, g.da, g.sp, g.dp, &s, now);
      if (changed) { wr32be(tcp + 4, s); g.seq = s; }
      if (tcp[13] & 0x05) rawscope_rec_over(pkt + 16, 4, g.sp, now);
      if (tcp[13] & 0x04) tcpdpi_xlate_end(g.sa, g.da, g.sp, g.dp);           /* RST */
      else if (tcp[13] & 0x01) tcpdpi_xlate_fin(g.sa, g.da, g.sp, g.dp, 1, now);
    } else {
      if (tcp[13] & 0x10) {                                                    /* ACK set */
        uint32_t a = g.ack;
        changed = tcpdpi_xlate_in(g.sa, g.da, g.sp, g.dp, &a, now);
        if (changed) { wr32be(tcp + 8, a); g.ack = a; }
        if (hl > 20 && ihl + hl <= (int)len) changed |= tcpdpi_xlate_sack(g.sa, g.da, g.sp, g.dp, tcp, hl);
      }
      /* How the two records went (rawscope.h). An alert is the main loop's
       * word: it knows whether the server sent it. */
      int at = ihl + hl;
      if (tcp[13] & 0x04) rawscope_rec_reset(pkt + 12, 4, g.dp, g.seq, now);
      else if (hl >= 20 && at <= (int)len && !((int)len > at && pkt[at] == 0x15))
        rawscope_rec_back(pkt + 12, 4, g.dp, g.ack, pkt + at, (int)len - at, tcp[13] & 0x01, now);
      /* By the outbound tuple. */
      if (tcp[13] & 0x04) tcpdpi_xlate_end(g.da, g.sa, g.dp, g.sp);
      else if (tcp[13] & 0x01) tcpdpi_xlate_fin(g.da, g.sa, g.dp, g.sp, 0, now);
    }
    if (changed) { g.t = now; g_gsig[gsig_slot(&g)] = g; }
  }
  ReleaseSRWLockExclusive(&g_xl_lock);
  return changed;
}

/* A grown-connections hook, read until it is shut, then closed here. */
static void *grow_loop(void *arg) {
  HANDLE h = (HANDLE)arg;
  uint8_t *pkt = (uint8_t *)malloc(65535);
  WINDIVERT_ADDRESS addr;
  while (pkt) {
    UINT len = 0;
    if (!p_Recv(h, pkt, 65535, &len, &addr)) {
      DWORD e = GetLastError();
      if (e == ERROR_NO_DATA || e == ERROR_INVALID_HANDLE || e == ERROR_OPERATION_ABORTED) break;
      continue;
    }
    rawscope_count(RAWSCOPE_GROW_SEEN);
    if (!addr.IPv6 && len >= 40 && grow_xlate(pkt, len, addr.Outbound)) p_CalcCsum(pkt, len, &addr, 0);
    UINT s = 0;
    p_Send(h, pkt, len, &s, &addr);
  }
  free(pkt);
  if (p_Shutdown) p_Close(h);   /* without it, grow_drop_locked closed it already */
  InterlockedDecrement(&g_grow_threads);
  return NULL;
}

/* The filter for `ports` (n of them), or for every grown-like packet (n < 0).
 * `skip`: leave out what the main hook takes inbound. */
static int grow_filter(char *f, size_t cap, const uint16_t *ports, int n, int skip) {
  char sp[GROW_PORTS_MAX * 24 + 8], dp[GROW_PORTS_MAX * 24 + 8];
  int a = 0, b = 0;
  sp[0] = dp[0] = 0;
  for (int i = 0; i < n; i++) {
    a += snprintf(sp + a, sizeof sp - (size_t)a, "%stcp.SrcPort == %u", i ? " or " : "", ports[i]);
    b += snprintf(dp + b, sizeof dp - (size_t)b, "%stcp.DstPort == %u", i ? " or " : "", ports[i]);
  }
  char main_in[256]; int m = 0;
  main_in[0] = 0;
  if (skip) {
    if (g_cfg.drop_rst) m += snprintf(main_in + m, sizeof main_in - (size_t)m, "tcp.Rst");
    if (g_cfg.autottl) m += snprintf(main_in + m, sizeof main_in - (size_t)m, "%s(tcp.Syn and tcp.Ack)", m ? " or " : "");
    if (g_alert_watch)
      m += snprintf(main_in + m, sizeof main_in - (size_t)m,
        "%s(tcp.PayloadLength >= 7 and tcp.Payload[0] == 21 and tcp.Payload[1] == 3)", m ? " or " : "");
  }
  int o = snprintf(f, cap,
    "(outbound and ip and tcp and tcp.DstPort == 443 and tcp.PayloadLength == 0%s%s%s)"
    " or (inbound and ip and tcp and tcp.SrcPort == 443%s%s%s%s%s%s)",
    n > 0 ? " and (" : "", n > 0 ? sp : "", n > 0 ? ")" : "",
    n > 0 ? " and (" : "", n > 0 ? dp : "", n > 0 ? ")" : "",
    m ? " and !(" : "", main_in, m ? ")" : "");
  return o > 0 && (size_t)o < cap ? 0 : -1;
}

/* Shut the open hook (its thread reads it empty and closes it). Under g_grow_cs. */
static void grow_drop_locked(void) {
  HANDLE h = g_grow_handle;
  g_grow_handle = INVALID_HANDLE_VALUE;
  g_grow_n = 0; g_grow_all = 0;
  if (h == INVALID_HANDLE_VALUE) return;
  if (p_Shutdown) p_Shutdown(h, 0x1 /*WINDIVERT_SHUTDOWN_RECV*/);
  else p_Close(h);   /* an old system copy: its thread ends on the closed handle */
}

/* The hook made to fit the translation table: opened for new ports, kept
 * while only a few ended ones are named, shut when none are left. From the
 * packet loop. 1 when the hook takes every remembered connection's packets. */
static int grow_sync(void) {
  if (!g_cfg.tlsrec) return 0;
  InitOnceExecuteOnce(&g_grow_once, grow_init, NULL, NULL);
  uint64_t now = now_ms();
  g_grow_look = now;
  uint16_t ports[GROW_PORTS_MAX];
  AcquireSRWLockExclusive(&g_xl_lock);
  int n = tcpdpi_xlate_sports(ports, GROW_PORTS_MAX, now);
  ReleaseSRWLockExclusive(&g_xl_lock);
  /* Without WinDivertShutdown (an old system copy) a hook cannot be swapped
   * safely: one for everything, opened once. */
  int all = n > GROW_PORTS_MAX || !p_Shutdown;
  EnterCriticalSection(&g_grow_cs);
  int ok = 0;
  if (!g_run || g_standby || g_handle == INVALID_HANDLE_VALUE) goto out;
  if (n == 0) { grow_drop_locked(); ok = 1; goto out; }
  if (g_grow_handle != INVALID_HANDLE_VALUE) {
    /* One for everything stays until the connections fit a list well again. */
    if (g_grow_all) { if (all || n > GROW_PORTS_MAX / 2) { ok = 1; goto out; } }
    else if (!all) {
      /* Every port named already, and not too many of the named ones ended. */
      int j = 0, missing = 0;
      for (int i = 0; i < n; i++) {
        while (j < g_grow_n && g_grow_ports[j] < ports[i]) j++;
        if (j >= g_grow_n || g_grow_ports[j] != ports[i]) { missing = 1; break; }
      }
      if (!missing && g_grow_n - n <= GROW_STALE_MAX) { ok = 1; goto out; }
    }
  }
  {
    char filter[GROW_PORTS_MAX * 48 + 1024];
    HANDLE h = INVALID_HANDLE_VALUE;
    DWORD err = 0;
    for (int skip = 1; skip >= 0 && h == INVALID_HANDLE_VALUE; skip--) {
      if (grow_filter(filter, sizeof filter, ports, all ? 0 : n, skip) != 0) continue;
      h = p_Open(filter, WINDIVERT_LAYER_NETWORK, GROW_PRIORITY, 0);
      if (h == INVALID_HANDLE_VALUE) err = GetLastError();
    }
    if (h == INVALID_HANDLE_VALUE) {
      if (!g_grow_failed) {
        g_grow_failed = 1;
        printf("{\"type\":\"grow_open\",\"err\":%lu}\n", (unsigned long)err);
        fflush(stdout);
      }
      ok = g_grow_handle != INVALID_HANDLE_VALUE && g_grow_all;
      goto out;
    }
    InterlockedIncrement(&g_grow_threads);
    if (thread_spawn(grow_loop, (void *)h, 64 * 1024) != 0) {
      InterlockedDecrement(&g_grow_threads);
      p_Close(h);
      ok = g_grow_handle != INVALID_HANDLE_VALUE && g_grow_all;
      goto out;
    }
    grow_drop_locked();             /* the old one, now that the new one takes the packets */
    g_grow_handle = h;
    g_grow_all = all;
    g_grow_n = all ? 0 : n;
    if (!all) memcpy(g_grow_ports, ports, sizeof(uint16_t) * (size_t)n);
    ok = 1;
  }
out:
  LeaveCriticalSection(&g_grow_cs);
  return ok;
}

/* 1 when the hook takes this local port's packets (from the packet loop,
 * right after grow_sync). */
static int grow_covers(uint16_t sport) {
  EnterCriticalSection(&g_grow_cs);
  int r = g_grow_handle != INVALID_HANDLE_VALUE && g_grow_all;
  for (int i = 0; !r && i < g_grow_n; i++) r = g_grow_ports[i] == sport;
  LeaveCriticalSection(&g_grow_cs);
  return r;
}

/* At a stop or standby: the hook shut, its thread given a moment to close it
 * (the driver is unloaded right after, which waits for its last handle). */
static void grow_down(void) {
  InitOnceExecuteOnce(&g_grow_once, grow_init, NULL, NULL);
  EnterCriticalSection(&g_grow_cs);
  grow_drop_locked();
  LeaveCriticalSection(&g_grow_cs);
  for (int i = 0; i < 30 && g_grow_threads > 0; i++) Sleep(50);
}

/* The stronger first segment can be sent this way: a TLS ClientHello to port
 * 443, in the default decoy mode (the fakedsplit modes are a user's own
 * choice, left as they are). With tlsrec, not on a connection whose record
 * already grew (a resend of its first segment): the stronger way would leave
 * it out of step with the translation table; it is grown the same way again. */
static int strong_fits(const proto_info *pi, int dport, const uint8_t *pkt, int len, int ihl) {
  if (len > TCPDPI_WIRE_MAX) return 0;   /* larger than a packet: handle_big */
  if (pi->kind != PROTO_TLS || dport != 443 || g_cfg.desync_mode != RAW_DESYNC_FAKE) return 0;
  if (!g_cfg.tlsrec) return 1;
  const uint8_t *tcp = pkt + ihl;
  return !xl_has(rd32be(pkt + 12), rd32be(pkt + 16),
                 (uint16_t)((tcp[0] << 8) | tcp[1]), (uint16_t)((tcp[2] << 8) | tcp[3]));
}

/* How a ClientHello's record is to go (RAWSCOPE_REC_*: rawscope.h, "the TLS
 * record in two: for whom"). Never in two: one that is in several records
 * already, and one of the app's engine (rawown.h), which shapes its own
 * connections with the technique it found for each site; growing them again
 * broke nearly every site through Shroudly in 2.6.29. --tlsrec 2: every
 * other one is cut. Asked once for each time a ClientHello goes out. */
static int rec_way(const uint8_t *pkt, int ihl, int poff, int plen, const proto_info *pi, uint64_t now) {
  if (!g_cfg.tlsrec || g_grow_failed || pi->kind != PROTO_TLS || pi->host_off < 1) return RAWSCOPE_REC_WHOLE;
  const uint8_t *tcp = pkt + ihl;
  if (!tcpdpi_hello_one_record(pkt + poff, plen)) { rawscope_count(RAWSCOPE_GROW_SPLIT); return RAWSCOPE_REC_WHOLE; }
  if (rawown_engine4(pkt, tcp, now)) { rawscope_count(RAWSCOPE_GROW_OWN); return RAWSCOPE_REC_WHOLE; }
  if (g_cfg.tlsrec > 1) return RAWSCOPE_REC_LISTED;
  uint32_t seq = rd32be(tcp + 4);
  AcquireSRWLockExclusive(&g_xl_lock);
  int way = rawscope_rec_way(pkt + 16, 4, (uint16_t)((tcp[0] << 8) | tcp[1]), seq, rd32be(tcp + 8),
                             rawscope_tls_next_seq(seq, pkt + poff, plen), pi->host, now);
  ReleaseSRWLockExclusive(&g_xl_lock);
  return way;
}

/* A ClientHello to be cut in two records (way: rec_way) can be. Not a first
 * segment that went the stronger way before (its bytes may be at the server
 * cut that way). A connection that grew already grows the same way again
 * (a resend). */
static int grow_fits(const uint8_t *pkt, int ihl, int way) {
  const uint8_t *tcp = pkt + ihl;
  uint16_t sp = (uint16_t)((tcp[0] << 8) | tcp[1]), dp = (uint16_t)((tcp[2] << 8) | tcp[3]);
  if (xl_has(rd32be(pkt + 12), rd32be(pkt + 16), sp, dp)) return 1;
  if (way == RAWSCOPE_REC_WHOLE) return 0;
  return !rawscope_first_went_strong(pkt + 16, 4, dp, sp, rd32be(pkt + ihl + 4), now_ms());
}

/* It went out in two records. */
static void grew(const uint8_t *pkt, int ihl, int decoy) {
  AcquireSRWLockExclusive(&g_xl_lock);
  rawscope_rec_cut(pkt + 16, 4, (uint16_t)((pkt[ihl] << 8) | pkt[ihl + 1]), decoy, now_ms());
  ReleaseSRWLockExclusive(&g_xl_lock);
  rawscope_count(RAWSCOPE_GROWN);
}

/* The stronger first segment, only for a server the usual way did not open
 * (rawscope.h, "escalate"; tcpdpi.h, tcpdpi_build_strong4): the decoy eight
 * times ("ts" decoys where the connection carries timestamps, else the usual
 * low-TTL, bad-checksum ones), then the real segment cut after its first
 * byte, that byte behind the decoy's ClientHello as a seqovl prefix. Returns
 * 1 when it went out (the original is consumed), 0 when it could not be
 * built: then nothing was sent and the caller goes the usual way. */
static int send_strong(const uint8_t *pkt, int len, int ihl, int tcphl, int poff,
                       const proto_info *pi, const WINDIVERT_ADDRESS *addr) {
  int plen = len - poff;
  if (plen < 2 || plen > 1500) return 0;
  int otl = pkt[8] ? pkt[8] : 64;
  uint8_t pay[1600];
  int dlen = decoy_payload(pay, (int)sizeof pay, pkt + poff, plen, pi, ihl, tcphl);
  static tcpdpi_seg segs[TCPDPI_STRONG_SEGS];   /* the packet loop's alone */
  int ns = 0, ts = 0;
  if (!tcpdpi_build_strong4(segs, TCPDPI_STRONG_SEGS, &ns, &ts, pkt, ihl, pkt + ihl, tcphl,
                            g_ipid, rd32be(pkt + ihl + 4), otl, pkt + poff, plen, pay, dlen,
                            decoy_ttl_for(rd32be(pkt + 16)), TCPDPI_STRONG_REPEATS))
    return 0;
  g_ipid = (uint16_t)(g_ipid + ns);
  for (int i = 0; i < ns; i++) raw_send(segs[i].data, segs[i].len, addr);
  rawscope_count(RAWSCOPE_STRONG);
  if (ts) rawscope_count(RAWSCOPE_STRONG_TS);
  return 1;
}

/* Send the real first segment cut so that no segment carries the whole name.
 * Returns 1 when the parts went out (the original is consumed), 0 when there
 * is no name to cut or they cannot be built. */
static int send_cut(const uint8_t *pkt, int ihl, int tcphl, int poff, int plen,
                    const proto_info *pi, int disorder, const WINDIVERT_ADDRESS *addr) {
  uint32_t seq = rd32be(pkt + ihl + 4);
  int otl = pkt[8] ? pkt[8] : 64;
  int cuts[2], nc = tcpdpi_split_points(pkt + poff, plen, pi->host_off, pi->host_len, cuts);
  tcpdpi_seg segs[3]; int ns = 0;
  if (nc > 0 && tcpdpi_build_multisplit4(segs, &ns, pkt, ihl, pkt + ihl, tcphl, g_ipid, seq, otl,
                                         pkt + poff, plen, cuts, nc, disorder)) {
    g_ipid = (uint16_t)(g_ipid + ns);
    for (int i = 0; i < ns; i++) raw_send(segs[i].data, segs[i].len, addr);
    return 1;
  }
  return 0;
}

/* A grown connection's first segment, or a part of it, sent again by the
 * system (tcpdpi_xlate_again): out as it went the first time, the decoy ahead
 * of it when it is all of it. 1 when it went out. */
static int grow_again(const uint8_t *pkt, int len, int ihl, int tcphl, int poff, const WINDIVERT_ADDRESS *addr) {
  static uint8_t pay[TCPDPI_BIG_MAX];                 /* the packet loop's alone */
  static tcpdpi_seg segs[TCPDPI_BIG_SEGS];
  uint32_t saddr = rd32be(pkt + 12), daddr = rd32be(pkt + 16), seq = rd32be(pkt + ihl + 4);
  uint16_t sport = (uint16_t)((pkt[ihl] << 8) | pkt[ihl + 1]), dport = (uint16_t)((pkt[ihl + 2] << 8) | pkt[ihl + 3]);
  int at = 0, ns = 0, plen = len - poff;
  AcquireSRWLockExclusive(&g_xl_lock);
  int n = tcpdpi_xlate_again(saddr, daddr, sport, dport, seq, pkt + poff, plen, pay, (int)sizeof pay, &at, now_ms());
  ReleaseSRWLockExclusive(&g_xl_lock);
  if (n < 2 || !tcpdpi_build_big4(segs, TCPDPI_BIG_SEGS, &ns, pkt, ihl, pkt + ihl, tcphl, g_ipid, seq,
                                  pkt[8] ? pkt[8] : 64, pay, n, &at, at > 0 && at < n ? 1 : 0, 0, 0)) return 0;
  g_ipid = (uint16_t)(g_ipid + ns);
  proto_info pi;
  proto_inspect(pkt + poff, (size_t)plen, &pi);
  if (pi.kind == PROTO_TLS && len <= TCPDPI_WIRE_MAX && !rawscope_nodecoy(pkt + 16, 4, now_ms()))
    send_fake(pkt, len, ihl, tcphl, poff, &pi, decoy_ttl_for(daddr), addr);
  for (int i = 0; i < ns; i++) raw_send(segs[i].data, segs[i].len, addr);
  rawscope_count(RAWSCOPE_GROW_AGAIN);
  AcquireSRWLockExclusive(&g_xl_lock);
  rawscope_rec_again(pkt + 16, 4, sport, seq, now_ms());
  ReleaseSRWLockExclusive(&g_xl_lock);
  return 1;
}

/* A first segment larger than a packet, as Windows hands it over when the
 * network card does the cutting (tcpdpi.h, "a first segment larger than a
 * packet"): the same decoy and cut, or record split, packet by packet. The
 * other techniques' own parts (fakedsplit, seqovl) are left out here: the cut
 * stands in for them. Returns 1 when it went out, 0 to send it as it is. */
static int handle_big(const uint8_t *pkt, int len, int ihl, int tcphl, int poff,
                      const proto_info *pi, int decoy, int way, const WINDIVERT_ADDRESS *addr) {
  static tcpdpi_seg segs[TCPDPI_BIG_SEGS], fakes[TCPDPI_BIG_SEGS];   /* the packet loop's alone */
  static uint8_t pay[TCPDPI_BIG_MAX + 256];
  int plen = len - poff, ns = 0, nf = 0, grown = 0;
  if (plen > TCPDPI_BIG_MAX) return 0;
  uint32_t saddr = rd32be(pkt + 12), daddr = rd32be(pkt + 16), seq = rd32be(pkt + ihl + 4);
  uint16_t sport = (uint16_t)((pkt[ihl] << 8) | pkt[ihl + 1]), dport = (uint16_t)((pkt[ihl + 2] << 8) | pkt[ihl + 3]);
  int otl = pkt[8] ? pkt[8] : 64;
  int cuts[2], nc = tcpdpi_split_points(pkt + poff, plen, pi->host_off, pi->host_len, cuts);
  if (g_cfg.tlsrec && pi->kind == PROTO_TLS && nc > 0 && cuts[nc - 1] > 5 && grow_fits(pkt, ihl, way) &&
      tcpdpi_build_big4(segs, TCPDPI_BIG_SEGS, &ns, pkt, ihl, pkt + ihl, tcphl, g_ipid, seq, otl,
                        pkt + poff, plen, NULL, 0, cuts[nc - 1], 0)) {
    grown = xl_begin(saddr, daddr, sport, dport, seq, pkt + poff, cuts[nc - 1]);
    if (grown && !(grow_sync() && grow_covers(sport))) { xl_end(saddr, daddr, sport, dport); grown = 0; }
  }
  if (!grown) {
    int faked = g_cfg.desync_mode == RAW_DESYNC_FAKEDSPLIT || g_cfg.desync_mode == RAW_DESYNC_FAKEDDISORDER;
    if (nc <= 0 || (g_cfg.split == RAW_SPLIT_OFF && !faked && !decoy)) return 0;
    int reverse = g_cfg.split == RAW_SPLIT_DISORDER || g_cfg.desync_mode == RAW_DESYNC_FAKEDDISORDER;
    if (!tcpdpi_build_big4(segs, TCPDPI_BIG_SEGS, &ns, pkt, ihl, pkt + ihl, tcphl, g_ipid, seq, otl,
                           pkt + poff, plen, cuts, g_cfg.split == RAW_SPLIT_OFF && !faked ? 0 : nc, 0, reverse))
      return 0;
  }
  g_ipid = (uint16_t)(g_ipid + ns);
  if (decoy) {
    int dlen = decoy_payload(pay, (int)sizeof pay, pkt + poff, plen, pi, ihl, tcphl);
    if (tcpdpi_build_big_decoy4(fakes, TCPDPI_BIG_SEGS, &nf, pkt, ihl, pkt + ihl, tcphl, g_ipid, seq,
                                decoy_ttl_for(daddr), pay, dlen)) {
      g_ipid = (uint16_t)(g_ipid + nf);
      for (int i = 0; i < nf; i++) raw_send(fakes[i].data, fakes[i].len, addr);
    }
  }
  for (int i = 0; i < ns; i++) raw_send(segs[i].data, segs[i].len, addr);
  if (grown) grew(pkt, ihl, decoy);
  rawscope_count(RAWSCOPE_BIG);
  return 1;
}

/* Handle an outbound ClientHello / first request. decoy is 0 for a server in
 * the no-decoy table: then only the cut is sent; way: how the record goes
 * (rec_way). Returns 1 if the original was consumed (do not re-inject it), 0
 * if it must be re-injected unchanged. */
static int handle_outbound(const uint8_t *pkt, int len, int ihl, int tcphl, int poff,
                           const proto_info *pi, int decoy, int way, const WINDIVERT_ADDRESS *addr) {
  if (len > TCPDPI_WIRE_MAX) return handle_big(pkt, len, ihl, tcphl, poff, pi, decoy, way, addr);
  int plen = len - poff;
  uint32_t daddr = rd32be(pkt + 16);
  uint32_t seq = rd32be(pkt + ihl + 4);
  int otl = pkt[8] ? pkt[8] : 64;
  int faked = g_cfg.desync_mode == RAW_DESYNC_FAKEDSPLIT || g_cfg.desync_mode == RAW_DESYNC_FAKEDDISORDER;

  /* tlsrec: split the ClientHello's TLS record into two records, carried in two
   * TCP segments (for a DPI that reassembles the stream, issue #48). The split
   * grows the connection by five bytes, tracked in the translation table; the
   * loop shifts its later segments. Falls through to the cut if it cannot be
   * built or tracked. */
  if (g_cfg.tlsrec && pi->kind == PROTO_TLS && pi->host_off >= 1 && grow_fits(pkt, ihl, way)) {
    int cuts[2], nc = tcpdpi_split_points(pkt + poff, plen, pi->host_off, pi->host_len, cuts);
    int cut = nc >= 2 ? cuts[1] : (nc == 1 ? cuts[0] : 0);
    tcpdpi_seg segs[2]; int ns = 0;
    int ok = cut > 5 && tcpdpi_build_tlsrec_pair(segs, &ns, pkt, ihl, pkt + ihl, tcphl,
                                                 g_ipid, seq, otl, pkt + poff, plen, cut);
    uint32_t saddr = rd32be(pkt + 12);
    uint16_t sport = (uint16_t)((pkt[ihl] << 8) | pkt[ihl + 1]), dport = (uint16_t)((pkt[ihl + 2] << 8) | pkt[ihl + 3]);
    int grown = ok && xl_begin(saddr, daddr, sport, dport, seq, pkt + poff, cut);
    /* Its later packets must come up here before the grown record leaves. */
    if (grown && !(grow_sync() && grow_covers(sport))) { xl_end(saddr, daddr, sport, dport); grown = 0; }
    if (grown) {
      g_ipid = (uint16_t)(g_ipid + 2);
      if (decoy) send_fake(pkt, len, ihl, tcphl, poff, pi, decoy_ttl_for(daddr), addr);
      for (int i = 0; i < ns; i++) raw_send(segs[i].data, segs[i].len, addr);
      grew(pkt, ihl, decoy);
      return 1;                          /* the original is replaced by the two records */
    }
  }

  if (!decoy) {
    /* Nothing the server could take for data: just the cut, in the order the
     * chosen technique would have used. */
    if (g_cfg.split == RAW_SPLIT_OFF && !faked) return 0;
    int disorder = g_cfg.split == RAW_SPLIT_DISORDER || g_cfg.desync_mode == RAW_DESYNC_FAKEDDISORDER;
    return send_cut(pkt, ihl, tcphl, poff, plen, pi, disorder, addr);
  }

  int ttl = decoy_ttl_for(daddr);
  if (faked) {
    int split = (pi->host_off > 0 && pi->host_off < plen) ? pi->host_off : (plen > 2 ? 2 : 1);
    tcpdpi_seg segs[3]; int ns = 0;
    if (tcpdpi_build_fakedsplit4(segs, &ns, pkt, ihl, pkt + ihl, tcphl, g_ipid, seq, otl,
                                 pkt + poff, plen, split, ttl, g_cfg.fake_pattern,
                                 g_cfg.desync_mode == RAW_DESYNC_FAKEDDISORDER)) {
      g_ipid += 3;
      for (int i = 0; i < ns; i++) raw_send(segs[i].data, segs[i].len, addr);
      return 1;
    }
    return 0;
  }

  /* The proven decoy, then the real packet ... */
  send_fake(pkt, len, ihl, tcphl, poff, pi, ttl, addr);
  if (g_cfg.seqovl > 0 && plen > 0) {
    uint8_t out[1600];
    int n = tcpdpi_build_seqovl4(out, sizeof out, pkt, ihl, pkt + ihl, tcphl, g_ipid,
                                 seq, otl, pkt + poff, plen, g_cfg.seqovl, g_cfg.seqovl_pattern);
    if (n > 0) { g_ipid++; raw_send(out, n, addr); return 1; }
  }
  /* ... and the real one cut, so no segment carries the whole name: a filter
   * the decoy does not fool still never reads it. Left whole when there is no
   * name to cut or the parts cannot be built. */
  if (g_cfg.split != RAW_SPLIT_OFF)
    return send_cut(pkt, ihl, tcphl, poff, plen, pi, g_cfg.split == RAW_SPLIT_DISORDER, addr);
  return 0;
}

/* The system's DNS cache emptied (what ipconfig /flushdns does): answers the
 * network's DNS forged before the gate was there would otherwise be handed to
 * programs from it for as long as they last, with no question for the gate to
 * answer. 1 when it was. */
static int flush_dns_cache(void) {
  typedef BOOL (WINAPI *PFN_Flush)(void);
  HMODULE m = LoadLibraryA("dnsapi.dll");
  if (!m) return 0;
  PFN_Flush f = (PFN_Flush)GetProcAddress(m, "DnsFlushResolverCache");
  int ok = f && f();
  FreeLibrary(m);
  return ok;
}

/* TCP timestamps on, as Linux, macOS and Android have them by default and
 * Windows does not: the stronger way keeps its decoys from the server by the
 * timestamp ("ts", the server drops a segment whose timestamp is older than
 * the connection's), which a filter in between cannot tell from the real
 * ClientHello; without timestamps it can only send them with a low TTL,
 * which a filter farther away than that never sees (zapret's Windows
 * service turns them on for the same reason). Connections opened from now
 * on carry them. Netsh from the system folder, never one found on the PATH.
 * Returns 1 when netsh said it was done. */
static int tcp_timestamps_on(void) {
  wchar_t sys[MAX_PATH], exe[MAX_PATH + 32];
  UINT n = GetSystemDirectoryW(sys, MAX_PATH);
  if (n == 0 || n >= MAX_PATH) return 0;
  _snwprintf(exe, MAX_PATH + 32, L"%ls\\netsh.exe", sys);
  exe[MAX_PATH + 31] = 0;
  wchar_t cmd[] = L"netsh.exe interface tcp set global timestamps=enabled";
  STARTUPINFOW si; PROCESS_INFORMATION pi;
  memset(&si, 0, sizeof(si)); si.cb = sizeof(si);
  memset(&pi, 0, sizeof(pi));
  if (!CreateProcessW(exe, cmd, NULL, NULL, FALSE, CREATE_NO_WINDOW, NULL, NULL, &si, &pi)) return 0;
  DWORD code = 1;
  if (WaitForSingleObject(pi.hProcess, 5000) == WAIT_OBJECT_0) GetExitCodeProcess(pi.hProcess, &code);
  else TerminateProcess(pi.hProcess, 1);
  CloseHandle(pi.hThread); CloseHandle(pi.hProcess);
  return code == 0;
}

/* What the DNS gate sends, from its own threads (a handle takes sends from
 * any thread): an answer goes in to the program that asked, on the interface
 * its question left by; a question it does not answer goes out as it came. */
static void gate_send(const uint8_t *pkt, int len, const void *meta, int inbound) {
  if (len <= 0 || len > 4096) return;
  WINDIVERT_ADDRESS a;
  memcpy(&a, meta, sizeof(a));
  uint8_t buf[4096];
  memcpy(buf, pkt, (size_t)len);
  if (inbound) {
    a.Outbound = 0;
    a.Loopback = 0;
    a.Impostor = 0;
    a.IPv6 = (buf[0] >> 4) == 6;
    p_CalcCsum(buf, (UINT)len, &a, 0);
  }
  AcquireSRWLockShared(&g_hook_lock);
  if (g_handle != INVALID_HANDLE_VALUE) {
    UINT s = 0;
    p_Send(g_handle, buf, (UINT)len, &s, &a);
  }
  ReleaseSRWLockShared(&g_hook_lock);
}

/* ── the hook, taken and let go ──────────────────────────────────────────── */

static BOOL CALLBACK life_init(PINIT_ONCE o, PVOID p, PVOID *c) {
  (void)o; (void)p; (void)c;
  g_life = CreateMutexW(NULL, FALSE, NULL);
  g_hook_idle = CreateEventW(NULL, TRUE, TRUE, NULL);
  return TRUE;
}

/* 1 when it is this thread's now; 0 when it did not come free in time. */
static int life_lock(void) {
  InitOnceExecuteOnce(&g_life_once, life_init, NULL, NULL);
  if (!g_life) return 0;
  DWORD r = WaitForSingleObject(g_life, LIFE_WAIT_MS);
  return r == WAIT_OBJECT_0 || r == WAIT_ABANDONED;
}
static void life_unlock(int had) { if (had) ReleaseMutex(g_life); }

/* The packet loop: the hook it opened, for every thread to use; the hook
 * taken away by another thread; it is through with it. */
static void hook_publish(void) {
  if (g_hook_idle) ResetEvent(g_hook_idle);
  AcquireSRWLockExclusive(&g_hook_lock);
  g_handle = g_hook;
  ReleaseSRWLockExclusive(&g_hook_lock);
}
static int hook_taken(void) {
  AcquireSRWLockShared(&g_hook_lock);
  int t = g_handle != g_hook;
  ReleaseSRWLockShared(&g_hook_lock);
  return t;
}
static void hook_done(void) {
  g_hook = INVALID_HANDLE_VALUE;
  if (g_hook_idle) SetEvent(g_hook_idle);
}

/* The hook let go: taken from the gate's threads, shut down (what it holds
 * already is still read and sent on), closed once the loop is through.
 * Without WinDivertShutdown (2.2 has it) the close itself ends the read. */
static void hook_close(void) {
  AcquireSRWLockExclusive(&g_hook_lock);
  HANDLE h = g_handle;
  g_handle = INVALID_HANDLE_VALUE;
  ReleaseSRWLockExclusive(&g_hook_lock);
  if (h == INVALID_HANDLE_VALUE) return;
  if (p_Shutdown) {
    p_Shutdown(h, 0x1 /*WINDIVERT_SHUTDOWN_RECV*/);
    if (g_hook_idle) WaitForSingleObject(g_hook_idle, 3000);
    p_Close(h);
  } else {
    p_Close(h);
    if (g_hook_idle) WaitForSingleObject(g_hook_idle, 3000);
  }
}

/* ── the UDP gate ────────────────────────────────────────────────────────── */

static BOOL CALLBACK ugate_init(PINIT_ONCE o, PVOID p, PVOID *c) {
  (void)o; (void)p; (void)c;
  InitializeCriticalSection(&g_ugate_cs);
  return TRUE;
}

/* What the UDP gate sends, from its own threads: a reply in to the program,
 * on the interface its datagram left by, or one of its own out as it came.
 * Through the gate's handle (below the main one, so the main one never sees
 * them again). */
static void ugate_send(const uint8_t *pkt, int len, const void *meta, int inbound) {
  if (len <= 0 || len > 65535) return;
  WINDIVERT_ADDRESS a;
  memcpy(&a, meta, sizeof(a));
  uint8_t *buf = NULL;
  if (inbound) {
    buf = (uint8_t *)malloc((size_t)len);
    if (!buf) return;
    memcpy(buf, pkt, (size_t)len);
    a.Outbound = 0;
    a.Loopback = 0;
    a.Impostor = 0;
    a.IPv6 = (buf[0] >> 4) == 6;
    p_CalcCsum(buf, (UINT)len, &a, 0);
  }
  AcquireSRWLockShared(&g_ugate_lock);
  if (g_ugate_handle != INVALID_HANDLE_VALUE) {
    UINT s = 0;
    p_Send(g_ugate_handle, buf ? buf : pkt, (UINT)len, &s, &a);
  }
  ReleaseSRWLockShared(&g_ugate_lock);
  free(buf);
}

/* The gate's handle: every program's datagram but the ones the system needs
 * here (DNS has its own gate; DHCP, the local network's names) and the ones
 * to the addresses the app names (its server: the engine's own datagrams
 * must never come back here). udpgate_wanted leaves the rest it does not
 * want (the local network) to go on unchanged. */
static int ugate_filter(char *f, size_t cap, const char *exclude) {
  int n = snprintf(f, cap,
    "outbound and !loopback and udp and udp.DstPort != 53 and udp.DstPort != 67 and udp.DstPort != 68"
    " and udp.DstPort != 137 and udp.DstPort != 138 and udp.DstPort != 1900 and udp.DstPort != 5353"
    " and udp.DstPort != 5355 and udp.SrcPort != 68");
  const char *s = exclude;
  while (s && *s && n > 0 && (size_t)n < cap) {
    const char *e = strchr(s, ',');
    size_t l = e ? (size_t)(e - s) : strlen(s);
    char one[64];
    if (l > 0 && l < sizeof one) {
      memcpy(one, s, l); one[l] = 0;
      uint8_t a[16];
      /* A test on a header the packet has not is false: each one for its own family. */
      if (inet_pton(AF_INET, one, a) == 1)
        n += snprintf(f + n, cap - (size_t)n, " and (ipv6 or ip.DstAddr != %s)", one);
      else if (inet_pton(AF_INET6, one, a) == 1)
        n += snprintf(f + n, cap - (size_t)n, " and (ip or ipv6.DstAddr != %s)", one);
    }
    if (!e) break;
    s = e + 1;
  }
  return n > 0 && (size_t)n < cap ? 0 : -1;
}

typedef struct { HANDLE h, done; } ugate_ref;

/* The gate's handle read until it is shut down; closed only after this ends
 * (ugate_down waits), so no other handle could ever be read here. */
static void *ugate_loop(void *arg) {
  ugate_ref r = *(ugate_ref *)arg;
  free(arg);
  uint8_t *pkt = (uint8_t *)malloc(65535);
  WINDIVERT_ADDRESS addr;
  while (pkt) {
    UINT len = 0;
    if (!p_Recv(r.h, pkt, 65535, &len, &addr)) {
      DWORD e = GetLastError();
      if (e == ERROR_NO_DATA || e == ERROR_INVALID_HANDLE || e == ERROR_OPERATION_ABORTED) break;
      continue;
    }
    if (udpgate_take(pkt, (int)len, &addr)) continue;
    UINT s = 0;
    p_Send(r.h, pkt, len, &s, &addr);   /* not the gate's: on unchanged */
  }
  free(pkt);
  SetEvent(r.done);
  return NULL;
}

/* On with g_ugate_conf, the handle last (nothing is taken for a gate not yet
 * there); off, the handle first. Under g_ugate_cs. */
static void ugate_up(void) {
  if (g_ugate || !g_ugate_want || !g_run || g_standby || g_handle == INVALID_HANDLE_VALUE) return;
  char filter[2048];
  if (ugate_filter(filter, sizeof filter, g_ugate_conf.exclude) != 0) return;
  if (udpgate_start(g_ugate_conf.port, g_ugate_conf.user, g_ugate_conf.pass, ugate_send, (int)sizeof(WINDIVERT_ADDRESS)) != 0) return;
  udpgate_exclude(g_ugate_conf.exclude);
  HANDLE done = CreateEventW(NULL, TRUE, FALSE, NULL);
  ugate_ref *r = (ugate_ref *)malloc(sizeof(ugate_ref));
  HANDLE h = done && r ? p_Open(filter, WINDIVERT_LAYER_NETWORK, UGATE_PRIORITY, 0) : INVALID_HANDLE_VALUE;
  if (h == INVALID_HANDLE_VALUE) {
    printf("{\"type\":\"udpgate_open\",\"err\":%lu}\n", (unsigned long)GetLastError());
    fflush(stdout);
    if (done) CloseHandle(done);
    free(r);
    udpgate_stop();
    return;
  }
  r->h = h;
  r->done = done;
  if (thread_spawn(ugate_loop, r, 64 * 1024) != 0) {
    free(r);
    p_Close(h);
    CloseHandle(done);
    udpgate_stop();
    return;
  }
  AcquireSRWLockExclusive(&g_ugate_lock);
  g_ugate_handle = h;
  ReleaseSRWLockExclusive(&g_ugate_lock);
  g_ugate_done = done;
  g_ugate = 1;
}

static void ugate_down(void) {
  /* No gate thread sends on it once this is through (they send holding the
   * lock shared). */
  AcquireSRWLockExclusive(&g_ugate_lock);
  HANDLE h = g_ugate_handle;
  g_ugate_handle = INVALID_HANDLE_VALUE;
  ReleaseSRWLockExclusive(&g_ugate_lock);
  if (h != INVALID_HANDLE_VALUE) {
    /* Shut down, its loop gone, then closed. Without WinDivertShutdown
     * (2.2 has it) the close itself ends the read. */
    if (p_Shutdown) {
      p_Shutdown(h, 0x3 /*WINDIVERT_SHUTDOWN_BOTH*/);
      if (g_ugate_done) WaitForSingleObject(g_ugate_done, 3000);
      p_Close(h);
    } else {
      p_Close(h);
      if (g_ugate_done) WaitForSingleObject(g_ugate_done, 3000);
    }
  }
  if (g_ugate_done) { CloseHandle(g_ugate_done); g_ugate_done = NULL; }
  if (g_ugate) { udpgate_stop(); g_ugate = 0; }
}

/* F.udpgate (supervise.h): its text, or NULL once it is gone. 0 before the
 * packet loop runs (asked again at the next look). */
int raw_windows_udpgate(const char *text, int len) {
  if (!g_run) return 0;
  InitOnceExecuteOnce(&g_ugate_once, ugate_init, NULL, NULL);
  udpgate_conf c;
  int ok = text && udpgate_conf_parse(text, len, &c) == 0;
  EnterCriticalSection(&g_ugate_cs);
  ugate_down();
  g_ugate_want = ok;
  if (ok) { g_ugate_conf = c; ugate_up(); }
  int on = g_ugate;
  LeaveCriticalSection(&g_ugate_cs);
  printf("{\"type\":\"udpgate\",\"on\":%d,\"asked\":%d,\"bad\":%d}\n", on, text != NULL, text && !ok);
  fflush(stdout);
  return 1;
}

static void ugate_locked(int up) {
  InitOnceExecuteOnce(&g_ugate_once, ugate_init, NULL, NULL);
  EnterCriticalSection(&g_ugate_cs);
  if (up) ugate_up(); else ugate_down();
  LeaveCriticalSection(&g_ugate_cs);
}

/* Opens the packet hook (WinDivert loads its driver for it): the filter for
 * what the loop acts on, simpler ones should the driver refuse a payload
 * test, and the repairs for a driver that would not load. 0 when open, -1
 * after saying why. At start, and again when standby ends (raw_windows_resume);
 * from the packet loop's thread, under life_lock. */
static int open_hook(void) {
  /* The kernel filter takes only what the loop below acts on:
   *   - outbound TCP 80/443 with payload (the decoy / desync path);
   *   - outbound UDP 443 whose payload is a QUIC long header (an Initial is
   *     dropped so browsers fall back to TCP);
   *   - outbound UDP on the Discord voice / STUN ports whose payload is
   *     Discord's IP discovery request or a STUN Binding request (decoys
   *     ahead of the first datagrams of a call); the call itself stays out;
   *   - inbound TCP RST and SYN-ACK from 80/443 (the RST-drop, the hop measurement);
   *   - inbound TCP from 443 whose payload starts 15 03: a plaintext TLS alert,
   *     the sign that a decoy reached the server and broke the handshake;
   *     from 80 one that starts "HTTP/1.x 400", the same for a plain request.
   * Each clause is added only for the features that are on. Should a payload
   * test ever be refused, the filter is opened without it: the TLS alert one
   * first, then the UDP ones (the ports alone, as before). IPv6 outbound is
   * re-injected unchanged by the loop below (this backend builds IPv4 fakes). */
  char filter[2048];
  /* Why the last open failed. A filter the driver refuses (87) is followed
   * by a simpler one; any other error (the driver not loading) is kept. */
  DWORD open_err = 0;
  /* "Not found" (2, 3) with our files here: once more after a stopped
   * "WinDivert" service is deleted, then from the system's own copy
   * (repair_stale_service, use_system_copy). */
  for (int round = 0; round < 3 && g_hook == INVALID_HANDLE_VALUE; round++) {
  if (round) {
    if (open_err != ERROR_FILE_NOT_FOUND && open_err != ERROR_PATH_NOT_FOUND) break;
    if (round == 1 && !repair_stale_service()) continue;
    if (round == 2) {
      if (!use_system_copy()) break;
      /* The service the last open made from our folder, which did not start. */
      repair_stale_service();
    }
    open_err = 0;
  }
  for (int udp_how = UDP_PREFILTER_PAYLOAD; udp_how >= UDP_PREFILTER_PORTS && g_hook == INVALID_HANDLE_VALUE; udp_how--) {
    char udp[1024];
    if (udp_windivert_clause(udp, sizeof(udp), g_quic_block, g_udp_fake, udp_how) < 0) continue;
    /* Payload-bearing 80/443. With tlsrec, a grown connection's other
     * packets come up on a hook of their own (grow_sync). */
    int base = snprintf(filter, sizeof(filter),
          "(outbound and ip and tcp and (tcp.DstPort == 443 or tcp.DstPort == 80) and tcp.PayloadLength > 0)");
    if (udp[0])
      base += snprintf(filter + base, sizeof(filter) - base, " or (outbound and ip and udp and %s)", udp);
    /* Other programs' DNS questions, for the gate (both address families). */
    if (g_cfg.dns_gate > 0)
      base += snprintf(filter + base, sizeof(filter) - base, " or (outbound and !loopback and udp and udp.DstPort == 53)");
    for (int watch = 1; watch >= 0; watch--) {
      char sub[512]; sub[0] = 0; int so = 0;
      if (g_cfg.drop_rst) so += snprintf(sub + so, sizeof(sub) - so, "%stcp.Rst", so ? " or " : "");
      if (g_cfg.autottl)  so += snprintf(sub + so, sizeof(sub) - so, "%s(tcp.Syn and tcp.Ack)", so ? " or " : "");
      if (watch)
        so += snprintf(sub + so, sizeof(sub) - so,
          "%s(tcp.SrcPort == 443 and tcp.PayloadLength >= 7 and tcp.Payload[0] == 21 and tcp.Payload[1] == 3)"
          " or (tcp.SrcPort == 80 and tcp.PayloadLength >= 12 and tcp.Payload[0] == 72 and tcp.Payload[8] == 32"
          " and tcp.Payload[9] == 52 and tcp.Payload[10] == 48 and tcp.Payload[11] == 48)",
          so ? " or " : "");
      filter[base] = 0;
      if (sub[0])
        snprintf(filter + base, sizeof(filter) - base,
          " or (inbound and tcp and (tcp.SrcPort == 443 or tcp.SrcPort == 80) and (%s))", sub);
      g_hook = p_Open(filter, WINDIVERT_LAYER_NETWORK, 0, 0);
      if (g_hook != INVALID_HANDLE_VALUE) {
        g_alert_watch = watch;
        g_udp_match = udp[0] && udp_how == UDP_PREFILTER_PAYLOAD;
        break;
      }
      DWORD e = GetLastError();
      if (!open_err || e != ERROR_INVALID_PARAMETER) open_err = e;
    }
  }
  }
  if (g_hook == INVALID_HANDLE_VALUE) {
    /* 2: the driver file is not there; 5, 577, 1275: Windows or an
     * antivirus refused the driver (this engine is elevated already). */
    report_windivert_error("windivert_open", "WinDivertOpen", open_err ? open_err : GetLastError());
    return -1;
  }
  hook_publish();
  return 0;
}

int raw_windows_start(const raw_config *cfg) {
  g_cfg = *cfg;
  if (g_cfg.fake_ttl <= 0) g_cfg.fake_ttl = 4;
  g_quic_block = g_cfg.quic_block ? 1 : 0;
  g_udp_fake = g_cfg.udp_fake ? 1 : 0;
  g_fake_repeats = (g_cfg.fake_repeats > 0 && g_cfg.fake_repeats <= 64) ? g_cfg.fake_repeats : 6;
  g_udp_match = 0;
  udp_flow_init(&g_flows);
  tcpdpi_hops_reset();
  tcpdpi_xlate_reset();
  rawscope_touch_reset();
  rawscope_nodecoy_reset();
  rawscope_http_reset();
  rawscope_escalate_reset();
  rawscope_rec_reset_all();
  if (load_windivert() != 0) return -1;
  int had = life_lock();
  if (g_over) { life_unlock(had); return 0; }   /* stopped before it began */
  /* Standby asked for already (F.standby was there): begun without a hook. */
  int early = g_standby != 0;
  if (!early && open_hook() != 0) { life_unlock(had); return -1; }

  g_gate = !early && g_cfg.dns_gate > 0 && dnsgate_start(g_cfg.dns_gate, gate_send, (int)sizeof(WINDIVERT_ADDRESS)) == 0;
  int flushed = g_gate && flush_dns_cache();
  int tcp_ts = tcp_timestamps_on();
  g_run = 1;
  printf("{\"type\":\"raw_ready\",\"backend\":\"windivert\",\"ttl\":%d,\"drop_rst\":%d,\"autottl\":%d,\"seqovl\":%d,\"split\":%d,\"mode\":%d,\"quic_block\":%d,\"udp_fake\":%d,\"alert_watch\":%d,\"udp_match\":%d,\"dns_gate\":%d,\"dns_flushed\":%d,\"tlsrec\":%d,\"decoy_names\":%d,\"tcp_ts\":%d}\n",
         g_cfg.fake_ttl, g_cfg.drop_rst, g_cfg.autottl, g_cfg.seqovl, g_cfg.split, g_cfg.desync_mode, g_quic_block, g_udp_fake, g_alert_watch, g_udp_match, g_gate, flushed, g_cfg.tlsrec, proto_decoy_name_count(), tcp_ts);
  if (early) printf("{\"type\":\"raw_paused\"}\n");
  fflush(stdout);
  life_unlock(had);

  uint8_t pkt[65535];
  WINDIVERT_ADDRESS addr;
  while (g_run) {
    /* Standby (raw_windows_pause): the hook closed and its driver unloaded,
     * the process kept, elevated; at its end the hook is opened again here,
     * with no permission prompt. */
    if (g_hook == INVALID_HANDLE_VALUE) {
      if (g_standby) { Sleep(100); continue; }
      int in = life_lock();
      if (!in || !g_run || g_standby) { life_unlock(in); continue; }
      InterlockedExchange(&g_unload_state, 0);
      if (open_hook() != 0) {
        printf("{\"type\":\"raw_resume_failed\"}\n"); fflush(stdout);
        InterlockedExchange(&g_standby, 1);
        life_unlock(in);
        continue;
      }
      g_gate = g_cfg.dns_gate > 0 && dnsgate_start(g_cfg.dns_gate, gate_send, (int)sizeof(WINDIVERT_ADDRESS)) == 0;
      ugate_locked(1);
      grow_sync();   /* connections that grew before the standby */
      printf("{\"type\":\"raw_resumed\",\"n\":%ld,\"dns_gate\":%d,\"udpgate\":%d}\n", (long)InterlockedIncrement(&g_resumes), g_gate, g_ugate);
      fflush(stdout);
      life_unlock(in);
      continue;
    }
    UINT len = 0;
    if (!p_Recv(g_hook, pkt, sizeof(pkt), &len, &addr)) {
      DWORD e = GetLastError();
      if (hook_taken()) { hook_done(); continue; } /* let go: standby, or a stop */
      if (e == ERROR_NO_DATA) break;               /* shutdown */
      continue;
    }
    /* Anything we cannot safely classify is re-injected unchanged. */
    if (len < 28) { UINT s; p_Send(g_hook, pkt, len, &s, &addr); continue; }

    /* ── Inbound: RST-drop and SYN-ACK hop measurement ───────────────────── */
    /* A reset is only dropped from a server we desynced (rawscope_touched);
     * any other host's reset passes, whatever it looks like. */
    if (!addr.Outbound) {
      if (addr.IPv6) {
        if (g_cfg.drop_rst && tcpdpi_is_injected_rst6(pkt, (int)len)) {
          if (rawscope_touched(pkt + 8, 16, now_ms())) { rawscope_count(RAWSCOPE_RST_DROPPED); continue; }
          rawscope_count(RAWSCOPE_RST_PASSED);
        }
        UINT s; p_Send(g_hook, pkt, len, &s, &addr); continue;
      }
      int ihl = (pkt[0] & 0x0f) * 4;
      if (ihl >= 20 && (int)len >= ihl + 20) {
        const uint8_t *tcp = pkt + ihl;
        rawscope_count(RAWSCOPE_TCP_SEEN);
        /* A reset before any answer: the word on how the ClientHello went
         * (rawscope.h, "the TLS record in two"), dropped below or not. */
        if (g_cfg.tlsrec == 1 && (tcp[13] & 0x04)) {
          AcquireSRWLockExclusive(&g_xl_lock);
          rawscope_rec_reset(pkt + 12, 4, (uint16_t)((tcp[2] << 8) | tcp[3]), rd32be(tcp + 4), now_ms());
          ReleaseSRWLockExclusive(&g_xl_lock);
        }
        if (g_cfg.drop_rst && (tcp[13] & 0x04) && tcpdpi_is_injected_rst4(pkt, (int)len)) {
          if (rawscope_touched(pkt + 12, 4, now_ms())) {
            rawscope_count(RAWSCOPE_RST_DROPPED);
            continue;                                 /* forged RST: drop it */
          }
          rawscope_count(RAWSCOPE_RST_PASSED);
        }
        if (g_cfg.autottl && (tcp[13] & 0x02) && (tcp[13] & 0x10)) { /* SYN+ACK */
          int hops = tcpdpi_hops_from_ttl(pkt[8]);
          if (hops > 0) tcpdpi_hops_put(rd32be(pkt + 12), hops, now_ms());
        }
        /* A plaintext TLS alert from a server whose ClientHello carried a
         * decoy: noted (no decoy next time), passed on unchanged. */
        int tcphl = ((tcp[12] >> 4) & 0x0f) * 4;
        uint16_t sport = (uint16_t)((tcp[0] << 8) | tcp[1]);
        if (sport == 443 && tcphl >= 20 && ihl + tcphl < (int)len &&
            alert_from_server(rd32be(pkt + 12), pkt[8])) {
          uint16_t to = (uint16_t)((tcp[2] << 8) | tcp[3]);
          rawscope_decoy_hurt_in(pkt + 12, 4, sport, to, pkt + ihl + tcphl, (int)len - ihl - tcphl, now_ms());
          if (g_cfg.tlsrec == 1) {
            AcquireSRWLockExclusive(&g_xl_lock);
            rawscope_rec_back(pkt + 12, 4, to, 0, pkt + ihl + tcphl, (int)len - ihl - tcphl, 0, now_ms());
            ReleaseSRWLockExclusive(&g_xl_lock);
          }
        }
        /* "400" to a plain request that carried a decoy: the same, noted. */
        if (sport == 80 && tcphl >= 20 && ihl + tcphl < (int)len)
          rawscope_http_hurt_in(pkt + 12, 4, (uint16_t)((tcp[2] << 8) | tcp[3]),
                                pkt + ihl + tcphl, (int)len - ihl - tcphl, now_ms());
        /* tlsrec: bring the acknowledgement back for a grown connection, and
         * forget it when it ends. */
        if (g_cfg.tlsrec && grow_xlate(pkt, len, 0)) {
          p_CalcCsum(pkt, len, &addr, 0);
          UINT s; p_Send(g_hook, pkt, len, &s, &addr); continue;
        }
      }
      UINT s; p_Send(g_hook, pkt, len, &s, &addr); continue; /* kept unchanged */
    }

    /* ── Outbound ───────────────────────────────────────────────────────── */
    /* A DNS question: the gate answers it, or sends it on itself. */
    if (g_gate && dnsgate_take(pkt, (int)len, &addr)) continue;
    if (addr.IPv6) { UINT s; p_Send(g_hook, pkt, len, &s, &addr); continue; }
    int ihl = (pkt[0] & 0x0f) * 4;
    if (ihl < 20 || (int)len < ihl) { UINT s; p_Send(g_hook, pkt, len, &s, &addr); continue; }
    int proto = pkt[9];

    if (proto == 17 /* UDP */) {
      rawscope_count(RAWSCOPE_UDP_SEEN);
      if ((int)len < ihl + 8) { UINT s; p_Send(g_hook, pkt, len, &s, &addr); continue; }
      int poff = ihl + 8;
      int plen = (int)len - poff;
      const uint8_t *up = pkt + poff;
      uint16_t dport_h = (uint16_t)((pkt[ihl + 2] << 8) | pkt[ihl + 3]);
      int local = rawscope_local4(pkt + 16);

      /* (1) QUIC: drop the Initial so the browser falls back to TCP. Everything
       * else on 443 (Version Negotiation, short-header, non-QUIC), and any QUIC
       * to a local address, re-injects. */
      if (g_quic_block && dport_h == 443) {
        if (plen > 0 && quic_is_initial(up, plen)) {
          if (!local) {
            rawscope_count(RAWSCOPE_QUIC_DROPPED);
            /* Dropped, and answered in to the program as from the server
             * with a Version Negotiation it cannot take (udpdpi.h): it gives
             * QUIC up at once and uses TCP, not after its own timeout. */
            uint8_t vn[128];
            int vl = quic_vn_ipv4_reply(pkt, (int)len, vn, (int)sizeof(vn));
            if (vl > 0) gate_send(vn, vl, &addr, 1);
            continue;
          }
          rawscope_count(RAWSCOPE_SKIPPED);
        }
        UINT s = 0; p_Send(g_hook, pkt, len, &s, &addr);
        continue;
      }

      /* (2) Discord voice / STUN: decoys ahead of the first datagrams only,
       * never toward a local address. */
      if (g_udp_fake && discord_voice_port(dport_h) && plen > 0 && udp_is_discord_voice(up, plen)) {
        if (local) { rawscope_count(RAWSCOPE_SKIPPED); UINT s = 0; p_Send(g_hook, pkt, len, &s, &addr); continue; }
        uint32_t saddr, daddr; uint16_t sportn, dportn;
        memcpy(&saddr, pkt + 12, 4);
        memcpy(&daddr, pkt + 16, 4);
        memcpy(&sportn, pkt + ihl + 0, 2);
        memcpy(&dportn, pkt + ihl + 2, 2);
        if (udp_flow_note(&g_flows, saddr, sportn, daddr, dportn, (uint32_t)GetTickCount()))
          send_udp_decoys(saddr, daddr, sportn, dportn, plen, &addr);
      }
      /* real datagram always re-injected unchanged */
      UINT s = 0; p_Send(g_hook, pkt, len, &s, &addr);
      continue;
    }

    /* TCP: the decoy / desync. Any other protocol is re-injected unchanged. */
    if (proto != 6 || (int)len < ihl + 20) { UINT s; p_Send(g_hook, pkt, len, &s, &addr); continue; }
    rawscope_count(RAWSCOPE_TCP_SEEN);
    int tcphl = ((pkt[ihl + 12] >> 4) & 0x0f) * 4;
    if (tcphl < 20 || ihl + tcphl > (int)len) { UINT s; p_Send(g_hook, pkt, len, &s, &addr); continue; }
    int poff = ihl + tcphl;
    int plen = (int)len - poff;

    /* The client giving up on a handshake whose ClientHello carried a decoy:
     * noted, and the packet goes on. Before a grown connection's numbers are
     * shifted: this goes by the client's own. */
    if (plen > 0 && pkt[ihl + 2] == (443 >> 8) && pkt[ihl + 3] == (443 & 0xff)) {
      rawscope_decoy_hurt_out(pkt + 16, 4, 443, (uint16_t)((pkt[ihl] << 8) | pkt[ihl + 1]),
                              rd32be(pkt + ihl + 4), pkt + poff, plen, now_ms());
      /* The rest of a ClientHello, sent again unanswered (rawscope.h). */
      if (g_cfg.tlsrec == 1) {
        AcquireSRWLockExclusive(&g_xl_lock);
        rawscope_rec_sent(pkt + 16, 4, (uint16_t)((pkt[ihl] << 8) | pkt[ihl + 1]), rd32be(pkt + ihl + 4), rd32be(pkt + ihl + 8), now_ms());
        ReleaseSRWLockExclusive(&g_xl_lock);
      }
    }

    /* tlsrec: shift a later outbound segment's sequence for a connection whose
     * ClientHello record we grew (the ClientHello itself has no entry yet, so it
     * falls through to the desync below), and forget the connection on FIN/RST. */
    if (g_cfg.tlsrec) {
      /* Now and then: a hook naming fewer ended connections' ports. */
      if (now_ms() - g_grow_look >= GROW_LOOK_MS) grow_sync();
      if (plen > 0 && grow_again(pkt, (int)len, ihl, tcphl, poff, &addr)) continue;
      if (grow_xlate(pkt, len, 1)) {
        p_CalcCsum(pkt, len, &addr, 0);
        UINT sent; p_Send(g_hook, pkt, len, &sent, &addr);
        continue;
      }
    }

    int handled = 0;
    if (plen > 0) {
      uint64_t now = now_ms();
      uint16_t sport = (uint16_t)((pkt[ihl] << 8) | pkt[ihl + 1]);
      uint16_t dport = (uint16_t)((pkt[ihl + 2] << 8) | pkt[ihl + 3]);
      uint32_t seq = rd32be(pkt + ihl + 4);
      proto_info pi;
      proto_inspect(pkt + poff, (size_t)plen, &pi);
      if (pi.kind != PROTO_UNKNOWN) {
        if (rawscope_local4(pkt + 16)) {
          rawscope_count(RAWSCOPE_SKIPPED);  /* the router, the LAN, local hosts: left alone */
          UINT s = 0; p_Send(g_hook, pkt, len, &s, &addr); continue;
        }
        rawscope_touch(pkt + 16, 4, now);
        rawscope_count(RAWSCOPE_DESYNCED);
        int decoy = !rawscope_nodecoy(pkt + 16, 4, now);
        /* A plain request sent again unanswered goes a milder way each time
         * (rawscope.h, "plain web servers"). */
        if (pi.kind == PROTO_HTTP && dport == 80) {
          int way = rawscope_http_way(pkt + 16, 4, sport, seq, now);
          if (way == RAWSCOPE_HTTP_ASIS) { UINT s = 0; p_Send(g_hook, pkt, len, &s, &addr); continue; }
          decoy = way == RAWSCOPE_HTTP_USUAL;
        }
        if (!decoy) rawscope_count(RAWSCOPE_NODECOY);
        else if (pi.kind == PROTO_TLS)
          rawscope_decoy_sent(pkt + 16, 4, dport, sport, rawscope_tls_next_seq(seq, pkt + poff, plen), now);
        /* A server the usual way did not open (its decoyed first segment
         * came back out unanswered): the stronger way, for it alone
         * (rawscope.h, "escalate"). Any other server, or one the decoy
         * upsets (no decoy), goes on below exactly as before. */
        rawscope_escalate_drain(now);   /* the app's cut servers, taken in here (rawscope.h) */
        /* A name this network stops in one record goes in two first: the
         * stronger way is one record too. */
        int way = dport == 443 ? rec_way(pkt, ihl, poff, plen, &pi, now) : RAWSCOPE_REC_WHOLE;
        if (way != RAWSCOPE_REC_STOPPED && strong_fits(&pi, dport, pkt, (int)len, ihl) &&
            rawscope_escalate_first(pkt + 16, 4, dport, sport, seq, decoy, now))
          handled = send_strong(pkt, (int)len, ihl, tcphl, poff, &pi, &addr);
        if (!handled) handled = handle_outbound(pkt, (int)len, ihl, tcphl, poff, &pi, decoy, way, &addr);
      }
    }
    if (!handled) { UINT s = 0; p_Send(g_hook, pkt, len, &s, &addr); } /* real packet */
  }
  hook_done();

  return 0;
}

/* The WinDivert driver stays loaded after its last handle is closed, until a
 * restart or `sc stop WinDivert`. A game's anti-cheat that looks at the loaded
 * drivers (Riot Vanguard, among others) would still see it once Advanced mode
 * has stopped, or stepped aside for that very game, and refuse the game
 * (#56). So it is unloaded at stop, unless another program that uses the same
 * driver is running (GoodbyeDPI, zapret: --keep-driver 1, from rivals.js).
 * WinDivert marks its service for deletion when it installs it, so the stop
 * removes it as well; the next start installs it again. */
/* 0: not yet, 1: under way, 2: done. Both stop paths can get here at once
 * (the watchdog on a stop request, the packet loop as it ends): the second
 * waits for the first, since the watchdog ends the process right after. */
static void unload_driver(void) {
  if (InterlockedCompareExchange(&g_unload_state, 1, 0) != 0) {
    for (int i = 0; i < 50 && g_unload_state != 2; i++) Sleep(100);
    return;
  }
  int gone = 0;
  SC_HANDLE scm = OpenSCManagerW(NULL, NULL, SC_MANAGER_CONNECT);
  if (scm) {
    SC_HANDLE svc = OpenServiceW(scm, L"WinDivert", SERVICE_STOP | SERVICE_QUERY_STATUS);
    if (svc) {
      SERVICE_STATUS st;
      if (ControlService(svc, SERVICE_CONTROL_STOP, &st) || GetLastError() == ERROR_SERVICE_NOT_ACTIVE) {
        for (int i = 0; i < 30 && !gone; i++) {
          if (QueryServiceStatus(svc, &st) && st.dwCurrentState == SERVICE_STOPPED) gone = 1;
          else Sleep(100);
        }
      }
      CloseServiceHandle(svc);
    } else if (GetLastError() == ERROR_SERVICE_DOES_NOT_EXIST) {
      gone = 1;
    }
    CloseServiceHandle(scm);
  }
  printf("{\"type\":\"driver\",\"unloaded\":%d}\n", gone);
  fflush(stdout);
  InterlockedExchange(&g_unload_state, 2);
}

/* Standby (supervise.h, F.standby): the hook closed and the driver unloaded,
 * as at a stop, so a game's anti-cheat that looks at the loaded drivers sees
 * none, while the process, elevated, stays; raw_windows_resume opens the
 * hook again from the packet loop with no permission prompt. Until 2.6.86 a
 * game's anti-cheat or a Stop ended the process, and coming back asked for
 * the administrator's permission every time. Called from the watchdog. */
void raw_windows_pause(void) {
  if (InterlockedCompareExchange(&g_standby, 1, 0) != 0) return;
  int had = life_lock();
  /* Not begun yet: raw_windows_start sees g_standby and says it. */
  if (!g_run) { life_unlock(had); return; }
  if (g_gate) { dnsgate_stop(); g_gate = 0; }
  ugate_locked(0);
  grow_down();
  hook_close();
  if (!g_cfg.keep_driver) unload_driver();
  printf("{\"type\":\"raw_paused\"}\n");
  fflush(stdout);
  life_unlock(had);
}

void raw_windows_resume(void) { InterlockedExchange(&g_standby, 0); }

/* Every stop path: the watchdog's (a stop request, Shroudly gone; the process
 * ends right after) and the end of the packet loop. The handle is taken once,
 * whichever comes first. */
void raw_windows_stop(void) {
  g_run = 0;
  g_over = 1;
  int had = life_lock();
  if (g_gate) { dnsgate_stop(); g_gate = 0; }
  ugate_locked(0);
  grow_down();
  hook_close();
  if (!g_cfg.keep_driver) unload_driver();
  life_unlock(had);
}

#endif /* _WIN32 */
#endif /* SHROUDLY_RAW */
