package config

import (
	"strings"
	"text/template"
)

// ParseTemplate lê um modelo (text/template) vindo do SSM. O Parameter Store recusa valores com "{{"
// (reservado para referências a outros parâmetros), então os modelos no SSM usam [[ ]]: [[.Title]],
// [[if .Song]] · [[.Song]][[end]]. Texto com "{{" (modelos embutidos no código) usa os delimitadores normais.
func ParseTemplate(name, text, missingkey string) (*template.Template, error) {
	t := template.New(name).Option("missingkey=" + missingkey)
	if !strings.Contains(text, "{{") {
		t = t.Delims("[[", "]]")
	}
	return t.Parse(text)
}
