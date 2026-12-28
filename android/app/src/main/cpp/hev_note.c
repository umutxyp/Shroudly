/*
 * The tunnel says whose connection it passes on.
 *
 * Every app's connection reaches the engine from the tunnel, so the engine
 * cannot tell one app's from another's. Before each session's SOCKS greeting
 * the tunnel sends the connection as the app has it (its own address and
 * port, and where it connected to: a stand-in address when a name was looked
 * up), in the note core/src/appof.h describes; the engine asks this app whose
 * it is (AppOwners.kt), only while an app is picked for Tor.
 *
 * hev-socks5-tunnel's sources stay as they were fetched and checked: this
 * file is its hev-socks5-session.c with the handshake sent through
 * note_and_handshake, and is built in that file's place (Android.mk;
 * tests/tunnel/run.sh does the same on a Mac).
 */
#include <string.h>

#include <lwip/tcp.h>
#include <lwip/udp.h>

#include <hev-task.h>
#include <hev-task-io.h>
#include <hev-task-io-socket.h>
#include <hev-task-mutex.h>

#include "hev-socks5-client.h"
#include "hev-socks5-misc.h"
#include "hev-socks5-session-tcp.h"
#include "hev-socks5-session-udp.h"

static int note_and_handshake (HevSocks5Client *self, int pipeline);

#define hev_socks5_client_handshake note_and_handshake
#include "hev-socks5-session.c"
#undef hev_socks5_client_handshake

static void
put (unsigned char *to, const ip_addr_t *ip)
{
    if (IP_IS_V6 (ip))
        memcpy (to, ip_2_ip6 (ip)->addr, 16);
    else
        memcpy (to, &ip_2_ip4 (ip)->addr, 4);
}

static int
note_and_handshake (HevSocks5Client *self, int pipeline)
{
    unsigned char b[40] = { 0x06, 'S' };
    const ip_addr_t *src = NULL, *dst = NULL;
    unsigned int sport = 0, dport = 0;

    if (HEV_SOCKS5 (self)->type == HEV_SOCKS5_TYPE_TCP) {
        struct tcp_pcb *pcb = HEV_SOCKS5_SESSION_TCP (self)->pcb;

        /* The app is gone already: nothing to say, the rest goes on. */
        if (pcb) {
            src = &pcb->remote_ip;
            dst = &pcb->local_ip;
            sport = pcb->remote_port;
            dport = pcb->local_port;
        }
        b[2] = 6;
    } else {
        struct udp_pcb *pcb = HEV_SOCKS5_SESSION_UDP (self)->pcb;

        if (pcb) {
            src = &pcb->remote_ip;
            dst = &pcb->local_ip;
            sport = pcb->remote_port;
            dport = pcb->local_port;
        }
        b[2] = 17;
    }

    if (src) {
        int fd = HEV_SOCKS5 (self)->fd;

        b[3] = IP_IS_V6 (src) ? 6 : 4;
        b[4] = sport >> 8;
        b[5] = sport;
        b[6] = dport >> 8;
        b[7] = dport;
        put (b + 8, src);
        put (b + 24, dst);

        if (hev_task_io_socket_send (fd, b, sizeof (b), MSG_WAITALL,
                                     hev_socks5_task_io_yielder,
                                     self) != sizeof (b))
            return -1;
    }

    return hev_socks5_client_handshake (self, pipeline);
}
