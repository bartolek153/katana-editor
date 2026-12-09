package posts

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/lambda"
	lambdatypes "github.com/aws/aws-sdk-go-v2/service/lambda/types"
	"github.com/aws/aws-sdk-go-v2/service/scheduler"
	schedtypes "github.com/aws/aws-sdk-go-v2/service/scheduler/types"
	"github.com/aws/aws-sdk-go-v2/service/ssm"
	ssmtypes "github.com/aws/aws-sdk-go-v2/service/ssm/types"
)

// Invoker dispara o worker de forma assíncrona.
type Invoker interface {
	Invoke(ctx context.Context, ev Event) error
}

// Scheduler cria/apaga schedules únicos que invocam o worker com ev num horário.
type Scheduler interface {
	CreateAt(ctx context.Context, name string, at time.Time, ev Event) error
	// Delete apaga o schedule; não existir não é erro.
	Delete(ctx context.Context, name string) error
}

// ParamWriter grava um parâmetro do SSM (nome relativo ao prefixo).
type ParamWriter interface {
	Put(ctx context.Context, name, value string, secure bool) error
}

// ErrUnavailable: dependência não configurada (ex. execução local sem AWS).
var ErrUnavailable = errors.New("posts: serviço indisponível neste ambiente")

type unavailable struct{}

func (unavailable) Invoke(context.Context, Event) error                      { return ErrUnavailable }
func (unavailable) CreateAt(context.Context, string, time.Time, Event) error { return ErrUnavailable }
func (unavailable) Delete(context.Context, string) error                     { return ErrUnavailable }

// LambdaInvoker invoca a Lambda do worker com InvocationType=Event.
type LambdaInvoker struct {
	Client   *lambda.Client
	Function string // nome ou ARN
}

func (l LambdaInvoker) Invoke(ctx context.Context, ev Event) error {
	if l.Function == "" {
		return fmt.Errorf("posts: KATANA_WORKER_FUNCTION vazio: %w", ErrUnavailable)
	}
	payload, _ := json.Marshal(ev)
	_, err := l.Client.Invoke(ctx, &lambda.InvokeInput{
		FunctionName:   aws.String(l.Function),
		InvocationType: lambdatypes.InvocationTypeEvent,
		Payload:        payload,
	})
	return err
}

// EventBridgeScheduler cria schedules at(...) no fuso de São Paulo, apagados depois de rodar.
type EventBridgeScheduler struct {
	Client    *scheduler.Client
	Group     string // KATANA_SCHEDULER_GROUP
	RoleARN   string // KATANA_SCHEDULER_ROLE_ARN (papel que o Scheduler assume para invocar o worker)
	TargetARN string // KATANA_WORKER_ARN
}

// AtExpression formata o horário como o Scheduler espera (hora local de São Paulo, sem fuso no texto).
func AtExpression(at time.Time) string {
	return "at(" + at.In(saoPaulo).Format("2006-01-02T15:04:05") + ")"
}

func (s EventBridgeScheduler) CreateAt(ctx context.Context, name string, at time.Time, ev Event) error {
	if s.Group == "" || s.RoleARN == "" || s.TargetARN == "" {
		return fmt.Errorf("posts: agendador sem grupo/papel/alvo: %w", ErrUnavailable)
	}
	payload, _ := json.Marshal(ev)
	_, err := s.Client.CreateSchedule(ctx, &scheduler.CreateScheduleInput{
		Name:                       aws.String(name),
		GroupName:                  aws.String(s.Group),
		ScheduleExpression:         aws.String(AtExpression(at)),
		ScheduleExpressionTimezone: aws.String("America/Sao_Paulo"),
		FlexibleTimeWindow:         &schedtypes.FlexibleTimeWindow{Mode: schedtypes.FlexibleTimeWindowModeOff},
		ActionAfterCompletion:      schedtypes.ActionAfterCompletionDelete,
		Description:                aws.String("Katana Editor: publicar post no Instagram"),
		Target: &schedtypes.Target{
			Arn:         aws.String(s.TargetARN),
			RoleArn:     aws.String(s.RoleARN),
			Input:       aws.String(string(payload)),
			RetryPolicy: &schedtypes.RetryPolicy{MaximumRetryAttempts: aws.Int32(3), MaximumEventAgeInSeconds: aws.Int32(3600)},
		},
	})
	return err
}

func (s EventBridgeScheduler) Delete(ctx context.Context, name string) error {
	if s.Group == "" {
		return fmt.Errorf("posts: agendador sem grupo: %w", ErrUnavailable)
	}
	_, err := s.Client.DeleteSchedule(ctx, &scheduler.DeleteScheduleInput{Name: aws.String(name), GroupName: aws.String(s.Group)})
	var nf *schedtypes.ResourceNotFoundException
	if errors.As(err, &nf) {
		return nil
	}
	return err
}

// SSMParamWriter grava em <Prefix><name> com Overwrite (SecureString usa a chave aws/ssm).
type SSMParamWriter struct {
	Client *ssm.Client
	Prefix string // /katana/<env>/
}

func (w SSMParamWriter) Put(ctx context.Context, name, value string, secure bool) error {
	typ := ssmtypes.ParameterTypeString
	if secure {
		typ = ssmtypes.ParameterTypeSecureString
	}
	_, err := w.Client.PutParameter(ctx, &ssm.PutParameterInput{
		Name:      aws.String(strings.TrimSuffix(w.Prefix, "/") + "/" + strings.TrimPrefix(name, "/")),
		Value:     aws.String(value),
		Type:      typ,
		Overwrite: aws.Bool(true),
	})
	return err
}
