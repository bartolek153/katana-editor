package reports

import (
	"bytes"
	"context"
	"strings"
	"text/template"
	"unicode/utf8"

	"github.com/bartolek153/katana-editor/backend/internal/config"
	"github.com/bartolek153/katana-editor/backend/internal/githubissues"
)

// IssueData é o que o modelo do corpo recebe (SSM `github/issue_template`, text/template). Todos os textos já vêm
// saneados: menções neutralizadas, tamanho limitado; os de tabela sem quebras de linha nem "|".
// Nunca entra aqui conteúdo do log nem URL assinada (o repo é público).
type IssueData struct {
	ID            string
	Kind          string // bug | idea
	Title         string
	Description   string // vazio = sem descrição
	App           string // "1.2.0 (build 34)" ou "—"
	Android       string
	Device        string
	Amp           string // "KATANA-50 · firmware 1.07" ou "—"
	HasLog        bool
	HasScreenshot bool
}

// DefaultIssueTemplate é o corpo padrão.
const DefaultIssueTemplate = `{{if .Description}}{{.Description}}{{else}}_(sem descrição)_{{end}}

| | |
|---|---|
| App | {{.App}} |
| Android | {{.Android}} |
| Celular | {{.Device}} |
| Amp | {{.Amp}} |

Anexos privados: log {{if .HasLog}}✓{{else}}—{{end}} / print {{if .HasScreenshot}}✓{{else}}—{{end}} — ID do reporte: ` + "`{{.ID}}`" + `

<sub>Enviado pelo Katana Editor.</sub>
`

const (
	cellMax  = 80
	bodyMax  = 60000 // a API do GitHub aceita até 65536 caracteres
	titleCap = 200
)

var defaultTmpl = template.Must(template.New("issue").Parse(DefaultIssueTemplate))

// neutralize impede menções (@usuario, @org/time) de notificar alguém: põe um espaço de largura zero depois do @.
func neutralize(s string) string { return strings.ReplaceAll(s, "@", "@\u200b") }

func truncate(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	r := []rune(s)
	return string(r[:n-1]) + "…"
}

// cell saneia um valor de célula de tabela Markdown.
func cell(parts ...string) string {
	var ps []string
	for _, p := range parts {
		if p = strings.TrimSpace(p); p != "" {
			ps = append(ps, p)
		}
	}
	s := strings.Join(ps, " · ")
	if s == "" {
		return "—"
	}
	s = strings.Join(strings.Fields(s), " ") // tira quebras de linha e tabulações
	s = strings.NewReplacer("|", `\|`, "`", "'", "<", "‹", ">", "›").Replace(s)
	return neutralize(truncate(s, cellMax))
}

func issueData(it *item) IssueData {
	d := IssueData{
		ID: it.ID, Kind: it.Kind, HasLog: it.LogKey != "", HasScreenshot: it.HasScreenshot,
		Title:       neutralize(truncate(strings.Join(strings.Fields(it.Title), " "), titleCap)),
		Description: neutralize(truncate(strings.TrimSpace(it.Description), descMax)),
		App:         "—", Android: "—", Device: "—", Amp: "—",
	}
	if a := it.App; a != nil {
		b := ""
		if strings.TrimSpace(a.Build) != "" {
			b = "(build " + strings.TrimSpace(a.Build) + ")"
		}
		d.App = cell(strings.TrimSpace(a.Version) + " " + b)
	}
	if dv := it.Device; dv != nil {
		d.Android = cell(dv.Android)
		d.Device = cell(dv.Model)
	}
	if a := it.Amp; a != nil {
		f := ""
		if strings.TrimSpace(a.Firmware) != "" {
			f = "firmware " + a.Firmware
		}
		d.Amp = cell(a.Model, f)
	}
	return d
}

// renderBody aplica o modelo (custom vazio = padrão; modelo inválido = padrão, com log).
func (m *Module) renderBody(custom string, d IssueData) string {
	var buf bytes.Buffer
	if strings.TrimSpace(custom) != "" {
		t, err := config.ParseTemplate("issue", custom, "error")
		if err == nil {
			err = t.Execute(&buf, d)
		}
		if err == nil {
			return truncate(buf.String(), bodyMax)
		}
		m.Log.Error("reports: github/issue_template inválido; usando o padrão", "err", err)
		buf.Reset()
	}
	_ = defaultTmpl.Execute(&buf, d)
	return truncate(buf.String(), bodyMax)
}

// buildIssue lê repo/labels/modelo do SSM e monta a issue.
func (m *Module) buildIssue(ctx context.Context, it *item) (githubissues.NewIssue, string, error) {
	repo, err := m.Params.Required(ctx, "github/repo")
	if err != nil {
		return githubissues.NewIssue{}, "", err
	}
	name, def := "github/labels_bug", DefaultLabelsBug
	if it.Kind == "idea" {
		name, def = "github/labels_idea", DefaultLabelsIdea
	}
	labels, err := m.Params.List(ctx, name, def)
	if err != nil {
		return githubissues.NewIssue{}, "", err
	}
	tmpl, err := m.Params.String(ctx, "github/issue_template", "")
	if err != nil {
		return githubissues.NewIssue{}, "", err
	}
	d := issueData(it)
	return githubissues.NewIssue{Title: d.Title, Body: m.renderBody(tmpl, d), Labels: labels}, strings.TrimSpace(repo), nil
}
