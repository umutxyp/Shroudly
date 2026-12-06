// Shroudly's Snowflake proxy: "Help people in censored countries" in the
// Tauri build (electron/snowflake.js), and `shroudly --help-others` there.
//
// The Tor Project's own Snowflake proxy (its proxy/lib, the code its
// standalone snowflake-proxy runs), started by the app's Node part instead
// of the hidden browser page the Electron build runs: the web views the
// Tauri build has do not all speak WebRTC (WebKitGTK does not), and a
// hidden page costs far more memory than this.
//
// What it tells the app, one JSON object a line on stdout:
//
//	{"ev":"starting"}                  the proxy has started
//	{"ev":"nat","type":"restricted"}   its NAT type, once measured
//	{"ev":"broker","ok":false}         Tor's broker did not answer a poll (true: it did)
//	{"ev":"relay","ok":false}          Tor's relay could not be reached (it polls no broker then)
//	{"ev":"client"}                    someone reached Tor through this computer
//	{"ev":"over"}                      …and has gone again
//	{"ev":"failed"}                    a client that never opened its channel
//	{"ev":"error","message":"…"}       it could not start
//
// Nothing about anyone helped is said or kept (addresses never leave the
// Tor Project's log scrubber, and are not logged at all without -verbose).
// It stops when its standard input ends: the app quits, or turns it off.
package main

import (
	"bufio"
	"encoding/json"
	"flag"
	"io"
	"log"
	"os"
	"strings"
	"sync"
	"time"

	"gitlab.torproject.org/tpo/anti-censorship/pluggable-transports/ptutil/safelog"
	"gitlab.torproject.org/tpo/anti-censorship/pluggable-transports/snowflake/v2/common/covertdtls"
	"gitlab.torproject.org/tpo/anti-censorship/pluggable-transports/snowflake/v2/common/event"
	sf "gitlab.torproject.org/tpo/anti-censorship/pluggable-transports/snowflake/v2/proxy/lib"
)

var outMu sync.Mutex

func emit(m map[string]any) {
	b, err := json.Marshal(m)
	if err != nil {
		return
	}
	outMu.Lock()
	defer outMu.Unlock()
	os.Stdout.Write(append(b, '\n'))
}

type listener struct{}

func (listener) OnNewSnowflakeEvent(e event.SnowflakeEvent) {
	switch ev := e.(type) {
	case event.EventOnProxyStarting:
		emit(map[string]any{"ev": "starting"})
	case event.EventOnCurrentNATTypeDetermined:
		emit(map[string]any{"ev": "nat", "type": ev.CurNATType})
	case event.EventOnProxyClientConnected:
		emit(map[string]any{"ev": "client"})
	case event.EventOnProxyConnectionOver:
		emit(map[string]any{"ev": "over"})
	case event.EventOnProxyConnectionFailed:
		emit(map[string]any{"ev": "failed"})
	}
}

// The proxy's own log, scrubbed: three of its lines say whether Tor's
// broker answers and its relay can be reached (the library has no event for
// those). Passed on to stderr with -verbose only.
type logWatch struct{ verbose bool }

func (w logWatch) Write(p []byte) (int, error) {
	s := string(p)
	if strings.Contains(s, "Error polling broker") {
		emit(map[string]any{"ev": "broker", "ok": false})
	} else if strings.Contains(s, "Poll interval set to") {
		emit(map[string]any{"ev": "broker", "ok": true})
	} else if strings.Contains(s, "Connection to bridge at") {
		emit(map[string]any{"ev": "relay", "ok": false})
	}
	if w.verbose {
		os.Stderr.Write(p)
	}
	return len(p), nil
}

func main() {
	broker := flag.String("broker", sf.DefaultBrokerURL, "Tor's Snowflake broker")
	relay := flag.String("relay", sf.DefaultRelayURL, "the relay clients are passed to when the broker names none")
	relayPattern := flag.String("relay-pattern", "snowflake.torproject.net$", "the only relays clients may be passed to")
	stun := flag.String("stun", sf.DefaultSTUNURL, "STUN servers, comma-separated")
	probe := flag.String("probe", sf.DefaultNATProbeURL, "the NAT type probe")
	poll := flag.Duration("poll", sf.DefaultPollInterval, "how often the broker is asked for a client")
	allowNonTLS := flag.Bool("allow-non-tls-relay", false, "tests only: a relay without TLS")
	allowPrivate := flag.Bool("allow-private-relay", false, "tests only: a relay on a private address")
	verbose := flag.Bool("verbose", false, "the proxy's own (scrubbed) log on stderr")
	flag.Parse()

	log.SetFlags(log.LstdFlags | log.LUTC)
	log.SetOutput(&safelog.LogScrubber{Output: logWatch{verbose: *verbose}})

	cdtls, err := covertdtls.ParseCovertDTLSConfigString("randomizemimic")
	if err != nil {
		cdtls = covertdtls.CovertDTLSConfig{}
	}
	dispatcher := event.NewSnowflakeEventDispatcher()
	dispatcher.AddSnowflakeEventListener(listener{})
	proxy := sf.SnowflakeProxy{
		PollInterval:                    *poll,
		STUNURL:                         *stun,
		BrokerURL:                       *broker,
		RelayURL:                        *relay,
		NATProbeURL:                     *probe,
		NATTypeMeasurementInterval:      48 * time.Hour,
		EventDispatcher:                 dispatcher,
		RelayDomainNamePattern:          *relayPattern,
		AllowProxyingToPrivateAddresses: *allowPrivate,
		AllowNonTLSRelay:                *allowNonTLS,
		CovertDTLSConfig:                cdtls,
	}

	// Its standard input ending (or a line "STOP") is the word to stop: the
	// app quitting, crashing or turning it off all close it.
	go func() {
		r := bufio.NewReader(os.Stdin)
		for {
			line, err := r.ReadString('\n')
			if err != nil || strings.TrimSpace(line) == "STOP" {
				if err != nil && err != io.EOF {
					log.Printf("stdin: %v", err)
				}
				proxy.Stop()
				os.Exit(0)
			}
		}
	}()

	if err := proxy.Start(); err != nil {
		emit(map[string]any{"ev": "error", "message": err.Error()})
		os.Exit(1)
	}
}
