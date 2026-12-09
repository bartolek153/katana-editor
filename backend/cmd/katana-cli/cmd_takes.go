package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// takeFile, takeInfo e presigned espelham o contrato (api/openapi.yaml, Take/TakeFile/Presigned).
type takeFile struct {
	Name        string `json:"name"`
	Kind        string `json:"kind"`
	Size        int64  `json:"size"`
	ContentType string `json:"contentType"`
}

type takeInfo struct {
	ID        string          `json:"id"`
	Title     string          `json:"title"`
	SyncJSON  json.RawMessage `json:"syncJson,omitempty"`
	Files     []takeFile      `json:"files"`
	Status    string          `json:"status"`
	CreatedAt int64           `json:"createdAt"`
}

type presigned struct {
	Name    string            `json:"name"`
	URL     string            `json:"url"`
	Method  string            `json:"method"`
	Headers map[string]string `json:"headers"`
}

func init() {
	register("takes", "tomadas na nuvem: list | get <id> | upload <id> <título> <arq>... | download <id> <pasta> | rm <id>", runTakes)
}

const takesUsage = `uso:
  katana-cli takes list
  katana-cli takes get <id>
  katana-cli takes upload <id> <título> <arquivo>...   (.m4a, .mp4, .wav; lê <base>.sync.json ao lado)
  katana-cli takes download <id> <pasta>
  katana-cli takes rm <id>`

func runTakes(args []string) error {
	if len(args) == 0 {
		return errors.New(takesUsage)
	}
	a := args[1:]
	switch args[0] {
	case "list", "ls":
		var out struct {
			Takes []takeInfo `json:"takes"`
		}
		if err := apiCall("GET", "/v1/takes", nil, &out, nil); err != nil {
			return err
		}
		return printJSON(out.Takes)
	case "get":
		if len(a) != 1 {
			return errors.New(takesUsage)
		}
		var out any
		if err := apiCall("GET", "/v1/takes/"+url.PathEscape(a[0]), nil, &out, nil); err != nil {
			return err
		}
		return printJSON(out)
	case "upload":
		if len(a) < 3 {
			return errors.New(takesUsage)
		}
		return takesUpload(a[0], a[1], a[2:])
	case "download":
		if len(a) != 2 {
			return errors.New(takesUsage)
		}
		return takesDownload(a[0], a[1])
	case "rm":
		if len(a) != 1 {
			return errors.New(takesUsage)
		}
		if err := apiCall("DELETE", "/v1/takes/"+url.PathEscape(a[0]), nil, nil, nil); err != nil {
			return err
		}
		fmt.Fprintln(os.Stderr, "apagada:", a[0])
		return nil
	}
	return errors.New(takesUsage)
}

// kindOf descobre kind e contentType pelo nome do arquivo (como o app nomeia: <tomada>.wav, <tomada>_mix.wav,
// <tomada>_seco.wav, <tomada>_video.mp4, exportados .m4a).
func kindOf(path string) (kind, contentType string, err error) {
	base := strings.ToLower(filepath.Base(path))
	switch filepath.Ext(base) {
	case ".m4a":
		return "m4a", "audio/mp4", nil
	case ".mp4":
		return "video", "video/mp4", nil
	case ".wav":
		stem := strings.TrimSuffix(base, ".wav")
		switch {
		case strings.HasSuffix(stem, "_mix"):
			return "mix", "audio/wav", nil
		case strings.HasSuffix(stem, "_seco"), strings.HasSuffix(stem, "_dry"):
			return "dry", "audio/wav", nil
		}
		return "wav", "audio/wav", nil
	}
	return "", "", fmt.Errorf("%s: extensão não suportada (use .m4a, .mp4 ou .wav)", path)
}

// takeSuffixes são os sufixos que o app acrescenta ao nome da tomada.
var takeSuffixes = []string{"_mix", "_seco", "_dry", "_video", "_cam"}

// syncJSONFor acha o <base>.sync.json ao lado de algum dos arquivos ("" se não houver).
func syncJSONFor(files []string) string {
	for _, f := range files {
		stem := strings.TrimSuffix(f, filepath.Ext(f))
		cands := []string{stem}
		for _, s := range takeSuffixes {
			if strings.HasSuffix(stem, s) {
				cands = append(cands, strings.TrimSuffix(stem, s))
			}
		}
		for _, c := range cands {
			p := c + ".sync.json"
			if st, err := os.Stat(p); err == nil && !st.IsDir() {
				return p
			}
		}
	}
	return ""
}

// remoteName ajusta o nome do arquivo ao padrão do contrato (^[A-Za-z0-9._-]{1,128}$).
func remoteName(path string) string {
	b := []byte(filepath.Base(path))
	for i, c := range b {
		if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '.' || c == '_' || c == '-') {
			b[i] = '_'
		}
	}
	if len(b) > 128 {
		b = b[len(b)-128:]
	}
	return string(b)
}

func takesUpload(id, title string, paths []string) error {
	in := struct {
		ID       string          `json:"id"`
		Title    string          `json:"title"`
		SyncJSON json.RawMessage `json:"syncJson,omitempty"`
		Files    []takeFile      `json:"files"`
	}{ID: id, Title: title}
	local := map[string]string{} // nome remoto → caminho
	for _, p := range paths {
		kind, ct, err := kindOf(p)
		if err != nil {
			return err
		}
		st, err := os.Stat(p)
		if err != nil {
			return err
		}
		name := remoteName(p)
		if _, dup := local[name]; dup {
			return fmt.Errorf("dois arquivos com o mesmo nome: %s", name)
		}
		local[name] = p
		in.Files = append(in.Files, takeFile{Name: name, Kind: kind, Size: st.Size(), ContentType: ct})
	}
	if sp := syncJSONFor(paths); sp != "" {
		b, err := os.ReadFile(sp)
		if err != nil {
			return err
		}
		if !json.Valid(b) {
			return fmt.Errorf("%s não é JSON válido", sp)
		}
		in.SyncJSON = b
		fmt.Fprintln(os.Stderr, "sync.json:", sp)
	}
	var created struct {
		Uploads []presigned `json:"uploads"`
	}
	if err := apiCall("POST", "/v1/takes", in, &created, nil); err != nil {
		return err
	}
	for _, u := range created.Uploads {
		p, ok := local[u.Name]
		if !ok {
			return fmt.Errorf("servidor pediu um arquivo desconhecido: %s", u.Name)
		}
		if err := putFile(u, p); err != nil {
			return fmt.Errorf("%s: %w", u.Name, err)
		}
	}
	var done takeInfo
	if err := apiCall("POST", "/v1/takes/"+url.PathEscape(id)+"/complete", nil, &done, nil); err != nil {
		return err
	}
	fmt.Fprintf(os.Stderr, "pronta: %s (%d arquivos)\n", done.ID, len(done.Files))
	return nil
}

// progress mostra "nome  42% (x/y MB)" no stderr, no máximo a cada 200 ms.
type progress struct {
	r          io.Reader
	name       string
	done, size int64
	last       time.Time
}

func (p *progress) Read(b []byte) (int, error) {
	n, err := p.r.Read(b)
	p.done += int64(n)
	if time.Since(p.last) > 200*time.Millisecond || (err == io.EOF) || p.done == p.size {
		p.last = time.Now()
		p.print()
	}
	return n, err
}

func (p *progress) print() {
	if p.size <= 0 {
		fmt.Fprintf(os.Stderr, "\r%-32s %.1f MB", p.name, float64(p.done)/1e6)
		return
	}
	pct := float64(p.done) * 100 / float64(p.size)
	fmt.Fprintf(os.Stderr, "\r%-32s %5.1f%% (%.1f/%.1f MB)", p.name, pct, float64(p.done)/1e6, float64(p.size)/1e6)
}

func (p *progress) finish() { p.print(); fmt.Fprintln(os.Stderr) }

var transferClient = &http.Client{Timeout: 0} // arquivos grandes: sem prazo total

func putFile(u presigned, path string) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return err
	}
	pr := &progress{r: f, name: u.Name, size: st.Size()}
	method := u.Method
	if method == "" {
		method = http.MethodPut
	}
	req, err := http.NewRequest(method, u.URL, pr)
	if err != nil {
		return err
	}
	req.ContentLength = st.Size()
	for k, v := range u.Headers {
		req.Header.Set(k, v)
	}
	resp, err := transferClient.Do(req)
	pr.finish()
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 2048))
		return fmt.Errorf("upload: HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(b)))
	}
	return nil
}

func takesDownload(id, dir string) error {
	var out struct {
		Take      takeInfo    `json:"take"`
		Downloads []presigned `json:"downloads"`
	}
	if err := apiCall("GET", "/v1/takes/"+url.PathEscape(id), nil, &out, nil); err != nil {
		return err
	}
	if out.Take.Status != "ready" {
		return fmt.Errorf("tomada %s ainda não está pronta (%s)", id, out.Take.Status)
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	for _, d := range out.Downloads {
		if err := getFile(d, filepath.Join(dir, filepath.Base(d.Name))); err != nil {
			return fmt.Errorf("%s: %w", d.Name, err)
		}
	}
	if len(out.Take.SyncJSON) > 0 {
		p := filepath.Join(dir, id+".sync.json")
		if err := os.WriteFile(p, out.Take.SyncJSON, 0o644); err != nil {
			return err
		}
	}
	fmt.Fprintf(os.Stderr, "baixada em %s\n", dir)
	return nil
}

func getFile(d presigned, dest string) error {
	resp, err := transferClient.Get(d.URL)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("download: HTTP %d", resp.StatusCode)
	}
	tmp := dest + ".part"
	f, err := os.Create(tmp)
	if err != nil {
		return err
	}
	pr := &progress{r: resp.Body, name: d.Name, size: resp.ContentLength}
	_, err = io.Copy(f, pr)
	pr.finish()
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		os.Remove(tmp)
		return err
	}
	return os.Rename(tmp, dest)
}
