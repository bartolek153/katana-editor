package main

// katana-cli presets: lista, mostra, grava, apaga, exporta e importa presets da nuvem.
//
//	presets list [--since ms] [--json]
//	presets get <id>
//	presets put <arquivo.json>          (arquivo = um preset; "version" vira If-Match, ausente = criar)
//	presets rm <id> [--version n]       (sem --version usa a versão atual)
//	presets export <pasta>              (<id>.json de cada um + presets.json no formato do app)
//	presets import <presets.json>       (biblioteca do app: {v:1, view, presets:[...]}) [--overwrite]

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"text/tabwriter"
)

func init() {
	register("presets", "presets na nuvem: list, get, put, rm, export, import", cmdPresets)
}

// cloudPreset espelha o Preset do openapi.
type cloudPreset struct {
	ID        string           `json:"id"`
	Name      string           `json:"name"`
	Tag       string           `json:"tag"`
	Created   int64            `json:"created"`
	From      string           `json:"from,omitempty"`
	Dump      map[string][]int `json:"dump"`
	Version   int64            `json:"version,omitempty"`
	UpdatedAt int64            `json:"updatedAt,omitempty"`
	Deleted   bool             `json:"deleted,omitempty"`
}

// presetInput é o corpo do PUT (a API recusa campos a mais).
type presetInput struct {
	Name    string           `json:"name"`
	Tag     string           `json:"tag"`
	Created int64            `json:"created"`
	From    string           `json:"from,omitempty"`
	Dump    map[string][]int `json:"dump"`
}

func (p *cloudPreset) input() presetInput {
	return presetInput{Name: p.Name, Tag: p.Tag, Created: p.Created, From: p.From, Dump: p.Dump}
}

// appPreset / appLibrary = formato do presets.json do app (app/src/amp/presets.ts).
type appPreset struct {
	ID      string           `json:"id"`
	Name    string           `json:"name"`
	Tag     string           `json:"tag"`
	Created int64            `json:"created"`
	From    string           `json:"from,omitempty"`
	Dump    map[string][]int `json:"dump"`
}

type appLibrary struct {
	V       int         `json:"v"`
	View    string      `json:"view"`
	Presets []appPreset `json:"presets"`
}

type listResponse struct {
	Presets []cloudPreset `json:"presets"`
	Now     int64         `json:"now"`
}

func listPresets(since *int64) (*listResponse, error) {
	path := "/v1/presets"
	if since != nil {
		path += "?since=" + strconv.FormatInt(*since, 10)
	}
	var out listResponse
	if err := apiCall("GET", path, nil, &out, nil); err != nil {
		return nil, err
	}
	return &out, nil
}

// findPreset busca um preset pela lista (a API não tem GET por id). Inclui apagados recentes.
func findPreset(id string) (*cloudPreset, error) {
	zero := int64(0)
	l, err := listPresets(&zero)
	if err != nil {
		return nil, err
	}
	for i := range l.Presets {
		if l.Presets[i].ID == id {
			return &l.Presets[i], nil
		}
	}
	return nil, fmt.Errorf("preset %q não encontrado", id)
}

func putPreset(p *cloudPreset, version *int64) (*cloudPreset, error) {
	hdr := map[string]string{}
	if version != nil {
		hdr["If-Match"] = strconv.FormatInt(*version, 10)
	}
	var out cloudPreset
	if err := apiCall("PUT", "/v1/presets/"+url.PathEscape(p.ID), p.input(), &out, hdr); err != nil {
		return nil, err
	}
	return &out, nil
}

func cmdPresets(args []string) error {
	if len(args) == 0 {
		return errors.New("uso: presets list|get|put|rm|export|import ...")
	}
	sub, rest := args[0], args[1:]
	switch sub {
	case "list", "ls":
		return presetsList(rest)
	case "get":
		if len(rest) != 1 {
			return errors.New("uso: presets get <id>")
		}
		p, err := findPreset(rest[0])
		if err != nil {
			return err
		}
		return printJSON(p)
	case "put":
		return presetsPut(rest)
	case "rm":
		return presetsRm(rest)
	case "export":
		return presetsExport(rest)
	case "import":
		return presetsImport(rest)
	}
	return fmt.Errorf("subcomando desconhecido: %s", sub)
}

func presetsList(args []string) error {
	fs := flag.NewFlagSet("presets list", flag.ContinueOnError)
	since := fs.Int64("since", -1, "só os alterados depois deste instante (ms epoch), inclusive apagados")
	asJSON := fs.Bool("json", false, "resposta completa em JSON (com os dumps)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	var sp *int64
	if *since >= 0 {
		sp = since
	}
	l, err := listPresets(sp)
	if err != nil {
		return err
	}
	if *asJSON {
		return printJSON(l)
	}
	tw := tabwriter.NewWriter(os.Stdout, 0, 4, 2, ' ', 0)
	fmt.Fprintln(tw, "ID\tVERSÃO\tESTILO\tNOME\tORIGEM\t")
	for _, p := range l.Presets {
		name := p.Name
		if p.Deleted {
			name += " (apagado)"
		}
		fmt.Fprintf(tw, "%s\t%d\t%s\t%s\t%s\t\n", p.ID, p.Version, p.Tag, name, p.From)
	}
	if err := tw.Flush(); err != nil {
		return err
	}
	fmt.Fprintf(os.Stderr, "%d preset(s); próximo --since %d\n", len(l.Presets), l.Now)
	return nil
}

func readJSONFile(path string, v any) error {
	b, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	if err := json.Unmarshal(b, v); err != nil {
		return fmt.Errorf("%s: %w", path, err)
	}
	return nil
}

func presetsPut(args []string) error {
	if len(args) != 1 {
		return errors.New("uso: presets put <arquivo.json>")
	}
	var p cloudPreset
	if err := readJSONFile(args[0], &p); err != nil {
		return err
	}
	if p.ID == "" {
		return errors.New(`o arquivo precisa de "id"`)
	}
	var ver *int64
	if p.Version > 0 {
		ver = &p.Version
	}
	out, err := putPreset(&p, ver)
	if err != nil {
		var ae *APIError
		if errors.As(err, &ae) && ae.Status == 409 && len(ae.Current) > 0 {
			fmt.Fprintln(os.Stderr, "conflito; versão atual na nuvem:")
			fmt.Fprintln(os.Stderr, string(ae.Current))
		}
		return err
	}
	return printJSON(out)
}

func presetsRm(args []string) error {
	fs := flag.NewFlagSet("presets rm", flag.ContinueOnError)
	version := fs.Int64("version", 0, "versão esperada (padrão: a atual)")
	// aceita a flag antes ou depois do id
	var id string
	for len(args) > 0 {
		if err := fs.Parse(args); err != nil {
			return err
		}
		if fs.NArg() == 0 {
			break
		}
		if id != "" {
			return errors.New("uso: presets rm <id> [--version n]")
		}
		id, args = fs.Arg(0), fs.Args()[1:]
	}
	if id == "" {
		return errors.New("uso: presets rm <id> [--version n]")
	}
	v := *version
	if v == 0 {
		p, err := findPreset(id)
		if err != nil {
			return err
		}
		if p.Deleted {
			fmt.Fprintln(os.Stderr, "já estava apagado")
			return nil
		}
		v = p.Version
	}
	err := apiCall("DELETE", "/v1/presets/"+url.PathEscape(id), nil, nil, map[string]string{"If-Match": strconv.FormatInt(v, 10)})
	if err != nil {
		return err
	}
	fmt.Fprintln(os.Stderr, "apagado:", id)
	return nil
}

func writeJSONFile(path string, v any) error {
	b, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(path, append(b, '\n'), 0o644)
}

func presetsExport(args []string) error {
	if len(args) != 1 {
		return errors.New("uso: presets export <pasta>")
	}
	dir := args[0]
	l, err := listPresets(nil)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	lib := appLibrary{V: 1, View: "grid", Presets: []appPreset{}}
	for _, p := range l.Presets {
		if err := writeJSONFile(filepath.Join(dir, p.ID+".json"), p); err != nil {
			return err
		}
		lib.Presets = append(lib.Presets, appPreset{ID: p.ID, Name: p.Name, Tag: p.Tag, Created: p.Created, From: p.From, Dump: p.Dump})
	}
	if err := writeJSONFile(filepath.Join(dir, "presets.json"), lib); err != nil {
		return err
	}
	fmt.Fprintf(os.Stderr, "%d preset(s) em %s (um <id>.json por preset + presets.json no formato do app)\n", len(l.Presets), dir)
	return nil
}

func presetsImport(args []string) error {
	fs := flag.NewFlagSet("presets import", flag.ContinueOnError)
	overwrite := fs.Bool("overwrite", false, "substitui os que já existem na nuvem (senão, pula)")
	var file string
	for len(args) > 0 {
		if err := fs.Parse(args); err != nil {
			return err
		}
		if fs.NArg() == 0 {
			break
		}
		file, args = fs.Arg(0), fs.Args()[1:]
	}
	if file == "" {
		return errors.New("uso: presets import <presets.json do app> [--overwrite]")
	}
	var lib appLibrary
	if err := readJSONFile(file, &lib); err != nil {
		return err
	}
	if lib.V != 1 {
		return fmt.Errorf("versão do arquivo %d não suportada (esperado v=1)", lib.V)
	}
	var created, updated, skipped, failed int
	for _, a := range lib.Presets {
		p := cloudPreset{ID: a.ID, Name: a.Name, Tag: a.Tag, Created: a.Created, From: a.From, Dump: a.Dump}
		_, err := putPreset(&p, nil)
		var ae *APIError
		if errors.As(err, &ae) && ae.Status == 409 {
			var cur cloudPreset
			_ = json.Unmarshal(ae.Current, &cur)
			if !*overwrite && !cur.Deleted {
				skipped++
				fmt.Fprintf(os.Stderr, "pulado (já existe): %s %q\n", a.ID, a.Name)
				continue
			}
			if _, err = putPreset(&p, &cur.Version); err == nil {
				updated++
				continue
			}
		} else if err == nil {
			created++
			continue
		}
		failed++
		fmt.Fprintf(os.Stderr, "falhou: %s %q: %v\n", a.ID, a.Name, err)
	}
	fmt.Fprintf(os.Stderr, "criados %d, substituídos %d, pulados %d, falhas %d\n", created, updated, skipped, failed)
	if failed > 0 {
		return fmt.Errorf("%d preset(s) falharam", failed)
	}
	return nil
}
