/* hev-socks5-tunnel as the phones run it, on a file descriptor this program
 * was given: tunnel <settings file> <descriptor> (closed-both-ways.py). */
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>

#include "hev-main.h"

int
main (int argc, char **argv)
{
    int res;

    if (argc < 3)
        return 2;
    signal (SIGPIPE, SIG_IGN);
    res = hev_socks5_tunnel_main_from_file (argv[1], atoi (argv[2]));
    fprintf (stderr, "tunnel ended %d\n", res);
    return res ? 1 : 0;
}
