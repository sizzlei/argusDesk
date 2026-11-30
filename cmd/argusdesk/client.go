// ArgusDesk shows a Jira service desk as a small fulfilment centre: tickets
// are boxes, statuses are zones. This is where the program starts: it makes
// the window and hands the work to internal/desk.
package main

import (
	"log"
	"net/http"
	"strings"
	// Windows has no time zone list of its own: without this, "Asia/Seoul"
	// is unknown there and the settings are refused.
	_ "time/tzdata"

	"github.com/wailsapp/wails/v3/pkg/application"

	argusdesk "github.com/sizzlei/argusDesk"
	"github.com/sizzlei/argusDesk/internal/desk"
)

// fresh keeps the page itself out of the webview's cache. The scripts and
// styles carry a hash of their content in their names and may be kept, but
// the page that names them must be asked for every time: otherwise a webview
// can show the screen of the version before an update, from its cache.
func fresh(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if p := r.URL.Path; p == "" || p == "/" || strings.HasSuffix(p, ".html") {
			w.Header().Set("Cache-Control", "no-store")
		}
		next.ServeHTTP(w, r)
	})
}

func main() {
	svc := &desk.App{}
	app := application.New(application.Options{
		Name:        "ArgusDesk",
		Description: "Jira 서비스데스크를 상자와 구역으로 보여주는 데스크톱 앱",
		Icon:        argusdesk.AppIcon,
		Services: []application.Service{
			// The screen calls its methods by name:
			// "github.com/sizzlei/argusDesk/internal/desk.App.<Method>".
			application.NewService(svc),
		},
		Assets: application.AssetOptions{
			Handler: fresh(application.AssetFileServerFS(argusdesk.Assets)),
		},
		Mac: application.MacOptions{
			// The window is only hidden when closed: the app stays in the menu bar.
			ApplicationShouldTerminateAfterLastWindowClosed: false,
		},
	})

	win := app.Window.NewWithOptions(application.WebviewWindowOptions{
		Title:            "ArgusDesk",
		Width:            1280,
		Height:           800,
		MinWidth:         960,
		MinHeight:        600,
		BackgroundColour: application.NewRGB(237, 240, 244),
		URL:              "/",
	})
	svc.Start(app, win)

	if err := app.Run(); err != nil {
		log.Fatal(err)
	}
}
