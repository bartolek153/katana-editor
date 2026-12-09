// Package api embute o contrato OpenAPI no binário (servido em /docs quando ligado).
package api

import _ "embed"

// OpenAPI é o conteúdo de openapi.yaml.
//
//go:embed openapi.yaml
var OpenAPI []byte
