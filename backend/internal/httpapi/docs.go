package httpapi

import (
	"bytes"
	"net/http"
	"strings"
)

// SwaggerUIVersion é a versão do Swagger UI carregada do CDN (jsDelivr) pela página /docs.
const SwaggerUIVersion = "5.36.0"

// Docs é o módulo do Swagger UI: GET /docs (página) e GET /docs/openapi.yaml (contrato).
// Só deve ser registrado em dev/local (config.Env.Docs); em prod as rotas não existem (404).
// As rotas são públicas, mas "Try it out" nas rotas protegidas precisa de um token
// (botão Authorize; `katana-cli` mostra o token, e a execução local imprime um de teste).
type Docs struct {
	Spec []byte // openapi.yaml
}

func (d Docs) Routes(r *Router) {
	r.Public("GET /docs", func(w http.ResponseWriter, req *http.Request) error {
		http.Redirect(w, req, "/docs/", http.StatusMovedPermanently)
		return nil
	})
	r.Public("GET /docs/{$}", func(w http.ResponseWriter, _ *http.Request) error {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		_, err := w.Write([]byte(docsPage))
		return err
	})
	r.Public("GET /docs/openapi.yaml", func(w http.ResponseWriter, req *http.Request) error {
		w.Header().Set("Content-Type", "application/yaml; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		_, err := w.Write(withServer(d.Spec, origin(req)))
		return err
	})
}

// withServer põe o endereço de quem pediu como 1º servidor da lista (o padrão do "Try it out").
func withServer(spec []byte, origin string) []byte {
	const key = "\nservers:\n"
	i := bytes.Index(spec, []byte(key))
	if i < 0 || origin == "" {
		return spec
	}
	var b bytes.Buffer
	b.Write(spec[:i+len(key)])
	b.WriteString("  - url: " + origin + "\n    description: este servidor\n")
	b.Write(spec[i+len(key):])
	return b.Bytes()
}

// origin = esquema + host da requisição (Function URL manda X-Forwarded-Proto; local é http).
func origin(r *http.Request) string {
	host := r.Host
	if host == "" || strings.ContainsAny(host, " \n\r\"'") {
		return ""
	}
	scheme := r.Header.Get("X-Forwarded-Proto")
	if scheme != "http" && scheme != "https" {
		scheme = "https"
		if r.TLS == nil && (strings.HasPrefix(host, "localhost") || strings.HasPrefix(host, "127.0.0.1")) {
			scheme = "http"
		}
	}
	return scheme + "://" + host
}

const docsPage = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Katana Editor API · Swagger</title>
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/swagger-ui-dist@` + SwaggerUIVersion + `/swagger-ui.css">
</head>
<body>
<div id="swagger-ui"></div>
<script src="https://cdn.jsdelivr.net/npm/swagger-ui-dist@` + SwaggerUIVersion + `/swagger-ui-bundle.js" crossorigin></script>
<script>
window.ui = SwaggerUIBundle({
  url: "openapi.yaml",
  dom_id: "#swagger-ui",
  deepLinking: true,
  persistAuthorization: true,
  tryItOutEnabled: true,
  displayRequestDuration: true
});
</script>
</body>
</html>
`
