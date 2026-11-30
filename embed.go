// Package argusdesk holds what is built into the app from the top of the
// repository: the screen (frontend/dist), the icons and the version. The
// program itself starts in cmd/argusdesk; what it does is in internal/desk.
package argusdesk

import "embed"

// Assets is the built frontend (frontend/dist).
//
//go:embed all:frontend/dist
var Assets embed.FS

// AppIcon is the icon of the app. The bundle carries it too, but the operating
// system keeps icons it has seen: set from the program, the Dock and the
// window show the current one whatever is cached.
//
//go:embed build/appicon.png
var AppIcon []byte

// TrayMac is the menu bar icon on a Mac: a template image the system tints.
//
//go:embed build/tray-mac.png
var TrayMac []byte

// Tray is the tray icon elsewhere.
//
//go:embed build/tray.png
var Tray []byte
