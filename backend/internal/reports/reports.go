// Package reports implementa o reporte de bugs e ideias de melhoria: o app (ou a CLI) cria o reporte com
// POST /v1/reports, sobe o print por URL assinada e chama /submit, que abre a issue no GitHub (repo público).
//
// O que é privado (log, print) fica só no S3 (reports/<id>/...); a issue leva a descrição, a tabela com versão/aparelho/amp
// e o ID do reporte. `katana-cli reports show <id>` baixa os anexos pelos links de GET /v1/reports/{id}.
package reports

import (
	"context"
	"crypto/rand"
	"errors"
	"log/slog"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/bartolek153/katana-editor/backend/internal/blob"
	"github.com/bartolek153/katana-editor/backend/internal/config"
	"github.com/bartolek153/katana-editor/backend/internal/githubissues"
	"github.com/bartolek153/katana-editor/backend/internal/httpapi"
	"github.com/bartolek153/katana-editor/backend/internal/store"
)

const (
	skPrefix = "REPORT#"
	// Limites do openapi.yaml (ReportInput).
	titleMin, titleMax = 3, 120
	descMax            = 8000
	logMax             = 204800
	screenshotMax      = 5 << 20
	// DefaultDailyLimit vale se `reports/daily_limit` não existir no SSM (0 ou negativo = sem limite).
	DefaultDailyLimit = 20
	// Retenção igual ao ciclo de vida do prefixo reports/ no S3 (180 dias).
	retention = 180 * 24 * time.Hour
	linkTTL   = time.Hour
	// submitLease evita duas issues para o mesmo reporte com dois /submit ao mesmo tempo.
	submitLease = time.Minute
)

var (
	DefaultLabelsBug  = []string{"bug", "via-app"}
	DefaultLabelsIdea = []string{"enhancement", "via-app"}
	idRe              = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
)

// AppInfo, DeviceInfo e AmpInfo seguem o ReportInput do openapi.
type AppInfo struct {
	Version string `json:"version,omitempty"`
	Build   string `json:"build,omitempty"`
}

type DeviceInfo struct {
	Model   string `json:"model,omitempty"`
	Android string `json:"android,omitempty"`
}

type AmpInfo struct {
	Model    string `json:"model,omitempty"`
	Firmware string `json:"firmware,omitempty"`
}

type ScreenshotInput struct {
	ContentType string `json:"contentType"`
	Size        int64  `json:"size"`
}

// Input é o corpo de POST /v1/reports.
type Input struct {
	Kind        string           `json:"kind"`
	Title       string           `json:"title"`
	Description string           `json:"description,omitempty"`
	App         *AppInfo         `json:"app,omitempty"`
	Device      *DeviceInfo      `json:"device,omitempty"`
	Amp         *AmpInfo         `json:"amp,omitempty"`
	Log         string           `json:"log,omitempty"`
	Screenshot  *ScreenshotInput `json:"screenshot,omitempty"`
}

// item é o que fica no DynamoDB (PK=USER, SK=REPORT#<id>).
type item struct {
	ID              string      `json:"id"`
	Kind            string      `json:"kind"`
	Title           string      `json:"title"`
	Description     string      `json:"description,omitempty"`
	App             *AppInfo    `json:"app,omitempty"`
	Device          *DeviceInfo `json:"device,omitempty"`
	Amp             *AmpInfo    `json:"amp,omitempty"`
	Status          string      `json:"status"` // draft | submitted
	IssueNumber     int         `json:"issueNumber,omitempty"`
	IssueURL        string      `json:"issueUrl,omitempty"`
	LogKey          string      `json:"logKey,omitempty"`
	ScreenshotKey   string      `json:"screenshotKey,omitempty"`
	HasScreenshot   bool        `json:"hasScreenshot,omitempty"`
	CreatedAt       int64       `json:"createdAt"` // ms
	UpdatedAt       int64       `json:"updatedAt"` // ms
	Version         int64       `json:"version"`
	SubmittingUntil int64       `json:"submittingUntil,omitempty"` // ms; trava do /submit em andamento
	ExpiresAt       int64       `json:"expiresAt"`                 // s (TTL do DynamoDB)
}

// Report é a resposta (schema Report do openapi).
type Report struct {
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

func (it *item) report() Report {
	return Report{ID: it.ID, Kind: it.Kind, Title: it.Title, Status: it.Status, IssueNumber: it.IssueNumber,
		IssueURL: it.IssueURL, HasLog: it.LogKey != "", HasScreenshot: it.HasScreenshot, CreatedAt: it.CreatedAt}
}

// Module é o httpapi.Module dos reportes.
type Module struct {
	Store  store.Store
	Blob   blob.Blob
	Params *config.Params
	GitHub githubissues.Creator
	Now    func() time.Time
	Log    *slog.Logger
}

// New monta o módulo (now nil = time.Now).
func New(st store.Store, bl blob.Blob, p *config.Params, gh githubissues.Creator, now func() time.Time) *Module {
	if now == nil {
		now = time.Now
	}
	return &Module{Store: st, Blob: bl, Params: p, GitHub: gh, Now: now, Log: slog.Default()}
}

func (m *Module) Routes(r *httpapi.Router) {
	r.Auth("POST /v1/reports", m.create)
	r.Auth("POST /v1/reports/{id}/submit", m.submit)
	r.Auth("GET /v1/reports/{id}", m.get)
}

func lenOK(s string, lo, hi int) bool {
	n := utf8.RuneCountInString(s)
	return n >= lo && n <= hi
}

func validate(in *Input) error {
	in.Title = strings.TrimSpace(in.Title)
	switch {
	case in.Kind != "bug" && in.Kind != "idea":
		return httpapi.BadRequest(`kind deve ser "bug" ou "idea"`)
	case !lenOK(in.Title, titleMin, titleMax):
		return httpapi.BadRequest("título deve ter de 3 a 120 caracteres")
	case !lenOK(in.Description, 0, descMax):
		return httpapi.BadRequest("descrição passa de 8000 caracteres")
	case !lenOK(in.Log, 0, logMax):
		return httpapi.BadRequest("log passa de 204800 caracteres")
	}
	if !utf8.ValidString(in.Title + in.Description + in.Log) {
		return httpapi.BadRequest("texto com UTF-8 inválido")
	}
	if in.Kind == "bug" && (in.App == nil || strings.TrimSpace(in.App.Version) == "" ||
		in.Device == nil || strings.TrimSpace(in.Device.Model) == "") {
		return httpapi.BadRequest("bug precisa de app.version e device.model")
	}
	if s := in.Screenshot; s != nil {
		if s.ContentType != "image/png" && s.ContentType != "image/jpeg" {
			return httpapi.BadRequest("screenshot.contentType deve ser image/png ou image/jpeg")
		}
		if s.Size <= 0 || s.Size > screenshotMax {
			return httpapi.BadRequest("screenshot.size deve ser de 1 a 5242880 bytes")
		}
	}
	return nil
}

// location é o fuso do limite diário (o Brasil não tem horário de verão desde 2019: −03 fixo se faltar o tzdata).
var location = func() *time.Location {
	if l, err := time.LoadLocation("America/Sao_Paulo"); err == nil {
		return l
	}
	return time.FixedZone("-03", -3*3600)
}()

// countToday conta os reportes criados hoje (America/Sao_Paulo).
func (m *Module) countToday(ctx context.Context, now time.Time) (int64, error) {
	y, mo, d := now.In(location).Date()
	start := time.Date(y, mo, d, 0, 0, 0, 0, location).UnixMilli()
	end := time.Date(y, mo, d+1, 0, 0, 0, 0, location).UnixMilli()
	var n int64
	err := m.Store.Query(ctx, store.UserPK, skPrefix, func(decode func(any) error) (bool, error) {
		var it struct {
			CreatedAt int64 `json:"createdAt"`
		}
		if err := decode(&it); err != nil {
			return false, err
		}
		if it.CreatedAt >= start && it.CreatedAt < end {
			n++
		}
		return true, nil
	})
	return n, err
}

// newID: tempo em base 36 (ordena por criação) + 8 caracteres aleatórios.
func newID(now time.Time) string {
	const alpha = "abcdefghijklmnopqrstuvwxyz0123456789"
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	for i := range b {
		b[i] = alpha[int(b[i])%len(alpha)]
	}
	return strconv.FormatInt(now.UnixMilli(), 36) + "-" + string(b)
}

func (m *Module) create(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	var in Input
	if err := httpapi.ReadJSON(r, &in); err != nil {
		return err
	}
	if err := validate(&in); err != nil {
		return err
	}
	now := m.Now()
	limit, err := m.Params.Int(ctx, "reports/daily_limit", DefaultDailyLimit)
	if err != nil {
		return err
	}
	if limit > 0 {
		n, err := m.countToday(ctx, now)
		if err != nil {
			return err
		}
		if n >= limit {
			return httpapi.TooMany("limite diário de reportes atingido (" + strconv.FormatInt(limit, 10) + ")")
		}
	}
	it := item{
		ID: newID(now), Kind: in.Kind, Title: in.Title, Description: in.Description,
		App: in.App, Device: in.Device, Amp: in.Amp, Status: "draft",
		CreatedAt: now.UnixMilli(), UpdatedAt: now.UnixMilli(), Version: 1,
		ExpiresAt: now.Add(retention).Unix(),
	}
	prefix := "reports/" + it.ID + "/"
	if in.Log != "" {
		it.LogKey = prefix + "log.txt"
		if err := m.Blob.Put(ctx, it.LogKey, "text/plain; charset=utf-8", strings.NewReader(in.Log)); err != nil {
			return err
		}
	}
	var upload *blob.Presigned
	if s := in.Screenshot; s != nil {
		ext := "png"
		if s.ContentType == "image/jpeg" {
			ext = "jpg"
		}
		it.ScreenshotKey = prefix + "screenshot." + ext
		p, err := m.Blob.PresignPut(ctx, it.ScreenshotKey, s.ContentType, s.Size, linkTTL)
		if err != nil {
			return err
		}
		upload = &p
	}
	if err := m.Store.Put(ctx, store.UserPK, skPrefix+it.ID, &it, store.PutOptions{IfAbsent: true}); err != nil {
		return err
	}
	httpapi.WriteJSON(w, http.StatusCreated, struct {
		Report           Report          `json:"report"`
		ScreenshotUpload *blob.Presigned `json:"screenshotUpload,omitempty"`
	}{it.report(), upload})
	return nil
}

func (m *Module) load(r *http.Request) (*item, error) {
	id := r.PathValue("id")
	if !idRe.MatchString(id) {
		return nil, httpapi.NotFound("reporte não encontrado")
	}
	var it item
	if err := m.Store.Get(r.Context(), store.UserPK, skPrefix+id, &it); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return nil, httpapi.NotFound("reporte não encontrado")
		}
		return nil, err
	}
	return &it, nil
}

// screenshotUploaded confere no S3 se o print foi enviado.
func (m *Module) screenshotUploaded(ctx context.Context, it *item) (bool, error) {
	if it.ScreenshotKey == "" {
		return false, nil
	}
	if it.HasScreenshot {
		return true, nil
	}
	_, err := m.Blob.Head(ctx, it.ScreenshotKey)
	if errors.Is(err, blob.ErrNotFound) {
		return false, nil
	}
	return err == nil, err
}

func (m *Module) submit(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	it, err := m.load(r)
	if err != nil {
		return err
	}
	if it.IssueNumber != 0 { // idempotente
		httpapi.WriteJSON(w, http.StatusOK, it.report())
		return nil
	}
	now := m.Now()
	if it.SubmittingUntil > now.UnixMilli() {
		return httpapi.Conflict("envio em andamento", it.report())
	}
	if it.HasScreenshot, err = m.screenshotUploaded(ctx, it); err != nil {
		return err
	}
	issue, repo, err := m.buildIssue(ctx, it)
	if err != nil {
		return err
	}
	// Trava: só um /submit por vez chega ao GitHub.
	prev := it.Version
	it.Version++
	it.SubmittingUntil = now.Add(submitLease).UnixMilli()
	if err := m.Store.Put(ctx, store.UserPK, skPrefix+it.ID, it, store.PutOptions{IfVersion: store.Version(prev)}); err != nil {
		if errors.Is(err, store.ErrConflict) {
			return httpapi.Conflict("envio em andamento", nil)
		}
		return err
	}
	created, ghErr := m.GitHub.CreateIssue(ctx, repo, issue)
	it.SubmittingUntil = 0
	it.UpdatedAt = m.Now().UnixMilli()
	held := it.Version
	it.Version++
	if ghErr != nil {
		// Solta a trava para poder tentar de novo.
		if err := m.Store.Put(ctx, store.UserPK, skPrefix+it.ID, it, store.PutOptions{IfVersion: store.Version(held)}); err != nil {
			m.Log.Error("reports: soltando trava", "id", it.ID, "err", err)
		}
		if errors.Is(ghErr, githubissues.ErrConfig) {
			m.Log.Error("reports: configuração do GitHub", "err", ghErr)
			return &httpapi.Error{Status: 500, Code: "internal", Message: "GitHub não configurado no servidor"}
		}
		m.Log.Error("reports: criando issue", "id", it.ID, "err", ghErr)
		return &httpapi.Error{Status: http.StatusBadGateway, Code: "upstream", Message: "GitHub recusou ou está fora do ar; tente de novo"}
	}
	it.IssueNumber, it.IssueURL, it.Status = created.Number, created.HTMLURL, "submitted"
	// Sem condição: a issue já existe, o registro dela não pode se perder.
	if err := m.Store.Put(ctx, store.UserPK, skPrefix+it.ID, it, store.PutOptions{}); err != nil {
		m.Log.Error("reports: issue criada mas não gravada", "id", it.ID, "issue", created.Number, "err", err)
		return err
	}
	httpapi.WriteJSON(w, http.StatusOK, it.report())
	return nil
}

func (m *Module) get(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	it, err := m.load(r)
	if err != nil {
		return err
	}
	out := struct {
		Report     Report          `json:"report"`
		Log        *blob.Presigned `json:"log,omitempty"`
		Screenshot *blob.Presigned `json:"screenshot,omitempty"`
	}{}
	if it.LogKey != "" {
		p, err := m.Blob.PresignGet(ctx, it.LogKey, linkTTL)
		if err != nil {
			return err
		}
		out.Log = &p
	}
	if it.HasScreenshot, err = m.screenshotUploaded(ctx, it); err != nil {
		return err
	}
	if it.HasScreenshot {
		p, err := m.Blob.PresignGet(ctx, it.ScreenshotKey, linkTTL)
		if err != nil {
			return err
		}
		out.Screenshot = &p
	}
	out.Report = it.report()
	httpapi.WriteJSON(w, http.StatusOK, out)
	return nil
}
