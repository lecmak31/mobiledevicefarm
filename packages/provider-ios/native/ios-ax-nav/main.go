// ios-ax-nav — keyboard navigation over the iPhone's accessibility elements.
//
// Uses the Accessibility Inspector service (com.apple.accessibility.axAuditDaemon)
// through go-ios: "next element" takes ~20–60 ms, versus ~6 s for a VoiceOver
// gesture through WDA (XCTest waits ~5.8 s per gesture while VoiceOver runs).
// It has its OWN focus — VoiceOver's cursor doesn't follow (verified on iPhone 17,
// notes/en/ios-preview-cmio.md) — but the order and the spoken descriptions are the
// accessibility ones.
//
// One process per phone; the connection is kept because a new one starts again
// from the first element. stdin: one command per line —
//   next | prev | first | last | activate | off
// stdout: one JSON line per command —
//   {"ok":true,"description":"…"}  or  {"ok":false,"error":"…"}
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"os"
	"strings"
	"time"

	"github.com/danielpaulus/go-ios/ios"
	"github.com/danielpaulus/go-ios/ios/accessibility"
)

type silent struct{}

func (silent) HostAppStateChanged(accessibility.Notification)               {}
func (silent) HostInspectorNotificationReceived(accessibility.Notification) {}

type reply struct {
	OK          bool   `json:"ok"`
	Description string `json:"description,omitempty"`
	Label       string `json:"label,omitempty"`
	Identifier  string `json:"identifier,omitempty"`
	Error       string `json:"error,omitempty"`
}

type navigator struct {
	udid    string
	conn    *accessibility.ControlInterface
	cancel  context.CancelFunc
	current accessibility.AXElementData
}

func (n *navigator) connect() error {
	if n.conn != nil {
		return nil
	}
	device, err := ios.GetDevice(n.udid)
	if err != nil {
		return fmt.Errorf("device: %w", err)
	}
	// The library listens for element changes on this context — it must live as
	// long as the connection, not just the setup.
	ctx, cancel := context.WithCancel(context.Background())
	conn, err := accessibility.New(ctx, device, silent{})
	if err != nil {
		cancel()
		return fmt.Errorf("accessibility service: %w", err)
	}
	n.cancel = cancel
	conn.SwitchToDevice()
	conn.EnableSelectionMode()
	n.conn = conn
	n.current = accessibility.AXElementData{}
	return nil
}

func (n *navigator) drop() {
	if n.conn != nil {
		_ = n.conn.Close()
	}
	if n.cancel != nil {
		n.cancel()
	}
	n.conn, n.cancel = nil, nil
}

func (n *navigator) move(dir accessibility.MoveDirection) reply {
	if err := n.connect(); err != nil {
		return reply{Error: err.Error()}
	}
	n.conn.Move(dir)
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	el, err := n.conn.AwaitElementChanged(ctx)
	if err != nil {
		// A dead connection (phone replugged, screen locked) — reconnect next time.
		n.drop()
		return reply{Error: "no element: " + err.Error()}
	}
	n.current = el
	// Label/identifier let the provider find the element in WDA and tap it: the
	// service's own "Activate" action answers OK but does nothing (iOS 26).
	q, qc := context.WithTimeout(context.Background(), 2*time.Second)
	defer qc()
	label, _ := n.conn.QueryLabelValue(q, el.PlatformElementValue)
	id, _ := n.conn.QueryIdentifierValue(q, el.PlatformElementValue)
	return reply{OK: true, Description: el.SpokenDescription, Label: label, Identifier: id}
}

func (n *navigator) activate() reply {
	if n.conn == nil || n.current.PlatformElementValue == "" {
		return reply{Error: "no element selected"}
	}
	if err := n.conn.PerformAction(accessibility.ActionTap, n.current.PlatformElementValue); err != nil {
		n.drop()
		return reply{Error: err.Error()}
	}
	return reply{OK: true, Description: n.current.SpokenDescription}
}

func main() {
	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, "usage: ios-ax-nav <udid>")
		os.Exit(1)
	}
	// go-ios logs to the default logger — keep stdout for the protocol only.
	slog.SetDefault(slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelWarn})))
	n := &navigator{udid: os.Args[1]}
	out := json.NewEncoder(os.Stdout)
	in := bufio.NewReader(os.Stdin)
	for {
		line, err := in.ReadString('\n')
		cmd := strings.TrimSpace(line)
		var r reply
		switch cmd {
		case "":
			if err == io.EOF {
				n.drop()
				return
			}
			continue
		case "next":
			r = n.move(accessibility.DirectionNext)
		case "prev":
			r = n.move(accessibility.DirectionPrevious)
		case "first":
			r = n.move(accessibility.DirectionFirst)
		case "last":
			r = n.move(accessibility.DirectionLast)
		case "activate":
			r = n.activate()
		case "off":
			if n.conn != nil {
				n.conn.TurnOff()
			}
			n.drop()
			r = reply{OK: true}
		default:
			r = reply{Error: "unknown command: " + cmd}
		}
		_ = out.Encode(r)
		if err == io.EOF {
			n.drop()
			return
		}
	}
}
