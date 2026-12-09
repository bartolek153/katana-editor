package posts

import (
	"context"
	"math"
	"regexp"
	"strconv"
	"strings"
	"time"
	_ "time/tzdata" // America/Sao_Paulo mesmo sem tzdata no sistema (Lambda provided.al2023)
	"unicode/utf8"

	"github.com/bartolek153/katana-editor/backend/internal/config"
)

// MaxCaption é o limite de caracteres da legenda no Instagram.
const MaxCaption = 2200

// DefaultCaptionTemplate é usado quando o SSM não define instagram/caption_template (ou o modelo é inválido).
const DefaultCaptionTemplate = `{{.Title}}{{if .Song}} · {{.Song}}{{end}}
{{- if or .Timbre .BPM}}
{{if .Timbre}}Timbre: {{.Timbre}}{{end}}{{if and .Timbre .BPM}} · {{end}}{{if .BPM}}{{.BPM}} BPM{{end}}
{{- end}}
Gravado em {{.Date}} com o BOSS Katana Gen 3 e o Katana Editor.`

// DefaultHashtags é usado quando o SSM não define instagram/hashtags.
const DefaultHashtags = "#bosskatana #katanagen3 #guitarra #guitar"

var saoPaulo = mustLoc("America/Sao_Paulo")

func mustLoc(name string) *time.Location {
	l, err := time.LoadLocation(name)
	if err != nil {
		panic(err)
	}
	return l
}

// CaptionData são os campos do modelo (text/template). Todos texto; vazio = ausente (use {{if .Song}}).
type CaptionData struct {
	Title  string // título da tomada (ou o do .sync.json)
	Timbre string // nome do timbre (syncJson.timbre.name)
	Song   string // música (syncJson.song.title, com " — artista" se houver)
	BPM    string // syncJson.bpm ou syncJson.song.bpm, arredondado
	Date   string // dd/mm/aaaa (São Paulo) de syncJson.startedAt, senão da criação da tomada
}

// captionData tira os campos do .sync.json (ver SyncFile em app/src/player/usePlayAlong.ts).
func captionData(t *take) CaptionData {
	s := t.SyncJSON
	d := CaptionData{Title: strings.TrimSpace(t.Title)}
	if d.Title == "" {
		d.Title = s.str("title")
	}
	d.Timbre = s.obj("timbre").str("name")
	song := s.obj("song")
	d.Song = song.str("title")
	if a := song.str("artist"); a != "" && d.Song != "" {
		d.Song += " — " + a
	}
	bpm, ok := s.num("bpm")
	if !ok {
		bpm, ok = song.num("bpm")
	}
	if ok && bpm > 0 && bpm < 1000 {
		d.BPM = strconv.Itoa(int(math.Round(bpm)))
	}
	ms, ok := s.num("startedAt")
	if !ok || ms <= 0 {
		ms = float64(t.CreatedAt)
	}
	if ms > 0 {
		d.Date = time.UnixMilli(int64(ms)).In(saoPaulo).Format("02/01/2006")
	}
	return d
}

var manyBlank = regexp.MustCompile(`\n{3,}`)

// tidy tira espaços no fim das linhas, linhas em branco repetidas e espaços nas pontas.
func tidy(s string) string {
	lines := strings.Split(strings.ReplaceAll(s, "\r\n", "\n"), "\n")
	for i, l := range lines {
		lines[i] = strings.TrimRight(l, " \t")
	}
	return strings.TrimSpace(manyBlank.ReplaceAllString(strings.Join(lines, "\n"), "\n\n"))
}

// normalizeHashtags aceita "a, b #c" e devolve "#a #b #c".
func normalizeHashtags(s string) string {
	var out []string
	for _, f := range strings.FieldsFunc(s, func(r rune) bool { return r == ',' || r == ' ' || r == '\n' || r == '\t' }) {
		if !strings.HasPrefix(f, "#") {
			f = "#" + f
		}
		if f != "#" {
			out = append(out, f)
		}
	}
	return strings.Join(out, " ")
}

// renderCaption aplica o modelo do SSM (instagram/caption_template) e acrescenta instagram/hashtags.
func (s *Service) renderCaption(ctx context.Context, t *take) (string, error) {
	tpl, err := s.d.Params.String(ctx, "instagram/caption_template", DefaultCaptionTemplate)
	if err != nil {
		return "", err
	}
	tags, err := s.d.Params.String(ctx, "instagram/hashtags", DefaultHashtags)
	if err != nil {
		return "", err
	}
	data := captionData(t)
	text, err := execTemplate(tpl, data)
	if err != nil {
		s.log().Warn("modelo de legenda inválido; usando o padrão", "err", err)
		text, _ = execTemplate(DefaultCaptionTemplate, data)
	}
	text = tidy(text)
	if h := normalizeHashtags(tags); h != "" {
		text = tidy(text + "\n\n" + h)
	}
	return text, nil
}

func execTemplate(tpl string, d CaptionData) (string, error) {
	t, err := config.ParseTemplate("legenda", tpl, "zero")
	if err != nil {
		return "", err
	}
	var b strings.Builder
	if err := t.Execute(&b, d); err != nil {
		return "", err
	}
	return b.String(), nil
}

func captionLen(s string) int { return utf8.RuneCountInString(s) }
