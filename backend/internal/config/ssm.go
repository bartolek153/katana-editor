package config

import (
	"context"
	"strings"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/ssm"
)

// SSMSource lê todos os parâmetros abaixo de Prefix (recursivo, SecureString descriptografado).
// Nome devolvido = caminho sem o prefixo (ex. /katana/dev/github/repo → "github/repo").
type SSMSource struct {
	Client *ssm.Client
	Prefix string
}

func (s SSMSource) All(ctx context.Context) (map[string]string, error) {
	out := map[string]string{}
	p := ssm.NewGetParametersByPathPaginator(s.Client, &ssm.GetParametersByPathInput{
		Path:           aws.String(strings.TrimSuffix(s.Prefix, "/")),
		Recursive:      aws.Bool(true),
		WithDecryption: aws.Bool(true),
	})
	for p.HasMorePages() {
		page, err := p.NextPage(ctx)
		if err != nil {
			return nil, err
		}
		for _, prm := range page.Parameters {
			out[strings.TrimPrefix(aws.ToString(prm.Name), s.Prefix)] = aws.ToString(prm.Value)
		}
	}
	return out, nil
}
