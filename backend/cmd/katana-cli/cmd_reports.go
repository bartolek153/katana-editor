package main

// Reporte de bugs e ideias pelo PC: `bug`, `idea` (criam o reporte e já abrem a issue) e `reports show|submit`.

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"
	"unicode/utf8"
)

func init() {
	register("bug", `reporta um bug: bug "título" [--desc texto] [--log arquivo]`, func(a []string) error { return reportNew("bug", a) })
	register("idea", `sugere uma ideia: idea "título" [--desc texto]`, func(a []string) error { return reportNew("idea", a) })
	register("reports", "reports show <id> [--save pasta] | reports submit <id>", reportsCmd)
}

// reportLogMax é o limite do log no openapi (caracteres); de um arquivo maior ficam as últimas linhas.
const reportLogMax = 204800

// reportArgs separa posicionais de flags "--nome valor" / "--nome=valor" (flags podem vir depois do título).
func reportArgs(args []string, known ...string) (pos []string, flags map[string]string, err error) {
	flags = map[string]string{}
	isKnown := func(n string) bool {
		for _, k := range known {
			if k == n {
				return true
			}
		}
		return false
	}
	for i := 0; i < len(args); i++ {
		a := args[i]
		if !strings.HasPrefix(a, "-") || a == "-" {
			pos = append(pos, a)
			continue
		}
		if a == "--" {
			pos = append(pos, args[i+1:]...)
			break
		}
		name, val, hasVal := strings.Cut(strings.TrimLeft(a, "-"), "=")
		if !isKnown(name) {
			return nil, nil, fmt.Errorf("opção desconhecida: %s", a)
		}
		if !hasVal {
			if i+1 >= len(args) {
				return nil, nil, fmt.Errorf("%s precisa de um valor", a)
			}
			i++
			val = args[i]
		}
		flags[name] = val
	}
	return pos, flags, nil
}

// reportTail devolve no máximo n caracteres do fim de s, começando numa linha inteira se der.
func reportTail(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	r := []rune(s)
	s = string(r[len(r)-n:])
	if i := strings.IndexByte(s, '\n'); i >= 0 && i < len(s)-1 {
		s = s[i+1:]
	}
	return s
}

type reportView struct {
	ID            string `json:"id"`
	Kind          string `json:"kind"`
	Title         string `json:"title"`
	Status        string `json:"status"`
	IssueNumber   int    `json:"issueNumber,omitempty"`
	IssueURL      string `json:"issueUrl,omitempty"`
	HasLog        bool   `json:"hasLog"`
	HasScreenshot bool   `json:"hasScreenshot"`
	CreatedAt     int64  `json:"createdAt"`
}

type reportLink struct {
	URL     string            `json:"url"`
	Method  string            `json:"method"`
	Headers map[string]string `json:"headers,omitempty"`
}

func reportNew(kind string, args []string) error {
	known := []string{"desc"}
	if kind == "bug" {
		known = append(known, "log")
	}
	pos, fl, err := reportArgs(args, known...)
	if err != nil {
		return err
	}
	if len(pos) != 1 {
		return fmt.Errorf(`uso: %s "título" [--desc texto]%s`, kind, map[bool]string{true: " [--log arquivo]"}[kind == "bug"])
	}
	body := map[string]any{"kind": kind, "title": pos[0]}
	if d := fl["desc"]; d != "" {
		body["description"] = d
	}
	if kind == "bug" {
		// Pelo PC não há celular: identifica a CLI e o sistema (vai para a issue pública).
		body["app"] = map[string]string{"version": "katana-cli", "build": runtime.Version()}
		body["device"] = map[string]string{"model": "PC " + runtime.GOOS + "/" + runtime.GOARCH}
		if f := fl["log"]; f != "" {
			b, err := os.ReadFile(f)
			if err != nil {
				return err
			}
			body["log"] = reportTail(strings.ToValidUTF8(string(b), "?"), reportLogMax)
		}
	}
	var created struct {
		Report reportView `json:"report"`
	}
	if err := apiCall("POST", "/v1/reports", body, &created, nil); err != nil {
		return err
	}
	fmt.Fprintf(os.Stderr, "reporte %s criado; abrindo a issue...\n", created.Report.ID)
	return reportSubmit(created.Report.ID)
}

func reportSubmit(id string) error {
	var r reportView
	if err := apiCall("POST", "/v1/reports/"+id+"/submit", nil, &r, nil); err != nil {
		var ae *APIError
		if errors.As(err, &ae) && ae.Code == "upstream" {
			return fmt.Errorf("%w\ntente de novo: katana-cli reports submit %s", err, id)
		}
		return err
	}
	fmt.Printf("issue #%d: %s\n", r.IssueNumber, r.IssueURL)
	return nil
}

func reportsCmd(args []string) error {
	pos, fl, err := reportArgs(args, "save")
	if err != nil {
		return err
	}
	if len(pos) != 2 || (pos[0] != "show" && pos[0] != "submit") {
		return errors.New("uso: reports show <id> [--save pasta] | reports submit <id>")
	}
	id := pos[1]
	if pos[0] == "submit" {
		return reportSubmit(id)
	}
	var out struct {
		Report     reportView  `json:"report"`
		Log        *reportLink `json:"log"`
		Screenshot *reportLink `json:"screenshot"`
	}
	if err := apiCall("GET", "/v1/reports/"+id, nil, &out, nil); err != nil {
		return err
	}
	if err := printJSON(out.Report); err != nil {
		return err
	}
	if out.Log == nil && out.Screenshot == nil {
		fmt.Fprintln(os.Stderr, "sem anexos")
		return nil
	}
	dir := fl["save"]
	if dir == "" {
		dir = "reporte-" + id
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	if out.Log != nil {
		p, err := reportDownload(out.Log, filepath.Join(dir, "log.txt"))
		if err != nil {
			return fmt.Errorf("baixando log: %w", err)
		}
		fmt.Fprintln(os.Stderr, "log:", p)
	}
	if out.Screenshot != nil {
		p, err := reportDownload(out.Screenshot, filepath.Join(dir, "screenshot"))
		if err != nil {
			return fmt.Errorf("baixando print: %w", err)
		}
		fmt.Fprintln(os.Stderr, "print:", p)
	}
	return nil
}

// reportDownload baixa um link assinado (sem o token da API) e devolve o caminho gravado.
// Sem extensão em path, usa a do Content-Type.
func reportDownload(l *reportLink, path string) (string, error) {
	req, err := http.NewRequest(http.MethodGet, l.URL, nil)
	if err != nil {
		return "", err
	}
	for k, v := range l.Headers {
		req.Header.Set(k, v)
	}
	resp, err := (&http.Client{Timeout: 2 * time.Minute}).Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	if filepath.Ext(path) == "" {
		switch ct := resp.Header.Get("Content-Type"); {
		case strings.HasPrefix(ct, "image/jpeg"):
			path += ".jpg"
		default:
			path += ".png"
		}
	}
	f, err := os.Create(path)
	if err != nil {
		return "", err
	}
	if _, err := io.Copy(f, resp.Body); err != nil {
		f.Close()
		return "", err
	}
	return path, f.Close()
}
