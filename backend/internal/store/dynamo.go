package store

import (
	"context"
	"errors"
	"strconv"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/feature/dynamodb/attributevalue"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb/types"
)

// Dynamo implementa Store numa tabela com chaves "PK"/"SK".
type Dynamo struct {
	Client *dynamodb.Client
	Table  string
	Now    func() time.Time
}

func (d *Dynamo) now() time.Time {
	if d.Now != nil {
		return d.Now()
	}
	return time.Now()
}

var (
	encOpt = func(o *attributevalue.EncoderOptions) { o.TagKey = "json" }
	decOpt = func(o *attributevalue.DecoderOptions) { o.TagKey = "json" }
)

func key(pk, sk string) map[string]types.AttributeValue {
	return map[string]types.AttributeValue{
		"PK": &types.AttributeValueMemberS{Value: pk},
		"SK": &types.AttributeValueMemberS{Value: sk},
	}
}

// expired: o TTL do DynamoDB apaga com atraso (até dias), então itens vencidos são ignorados na leitura.
func (d *Dynamo) expired(item map[string]types.AttributeValue) bool {
	n, ok := item["expiresAt"].(*types.AttributeValueMemberN)
	if !ok {
		return false
	}
	v, err := strconv.ParseInt(n.Value, 10, 64)
	return err == nil && v > 0 && d.now().Unix() >= v
}

func (d *Dynamo) Get(ctx context.Context, pk, sk string, out any) error {
	r, err := d.Client.GetItem(ctx, &dynamodb.GetItemInput{TableName: &d.Table, Key: key(pk, sk), ConsistentRead: aws.Bool(true)})
	if err != nil {
		return err
	}
	if r.Item == nil || d.expired(r.Item) {
		return ErrNotFound
	}
	return attributevalue.UnmarshalMapWithOptions(r.Item, out, decOpt)
}

func (d *Dynamo) Put(ctx context.Context, pk, sk string, v any, opt PutOptions) error {
	item, err := attributevalue.MarshalMapWithOptions(v, encOpt)
	if err != nil {
		return err
	}
	item["PK"] = &types.AttributeValueMemberS{Value: pk}
	item["SK"] = &types.AttributeValueMemberS{Value: sk}
	in := &dynamodb.PutItemInput{TableName: &d.Table, Item: item}
	switch {
	case opt.IfAbsent:
		in.ConditionExpression = aws.String("attribute_not_exists(PK)")
	case opt.IfVersion != nil:
		in.ConditionExpression = aws.String("#v = :v")
		in.ExpressionAttributeNames = map[string]string{"#v": "version"}
		in.ExpressionAttributeValues = map[string]types.AttributeValue{
			":v": &types.AttributeValueMemberN{Value: strconv.FormatInt(*opt.IfVersion, 10)},
		}
	}
	_, err = d.Client.PutItem(ctx, in)
	var cfe *types.ConditionalCheckFailedException
	if errors.As(err, &cfe) {
		return ErrConflict
	}
	return err
}

func (d *Dynamo) Delete(ctx context.Context, pk, sk string) error {
	_, err := d.Client.DeleteItem(ctx, &dynamodb.DeleteItemInput{TableName: &d.Table, Key: key(pk, sk)})
	return err
}

func (d *Dynamo) Query(ctx context.Context, pk, prefix string, each func(func(any) error) (bool, error)) error {
	p := dynamodb.NewQueryPaginator(d.Client, &dynamodb.QueryInput{
		TableName:              &d.Table,
		KeyConditionExpression: aws.String("PK = :pk AND begins_with(SK, :p)"),
		ExpressionAttributeValues: map[string]types.AttributeValue{
			":pk": &types.AttributeValueMemberS{Value: pk},
			":p":  &types.AttributeValueMemberS{Value: prefix},
		},
		ConsistentRead: aws.Bool(true),
	})
	for p.HasMorePages() {
		page, err := p.NextPage(ctx)
		if err != nil {
			return err
		}
		for _, it := range page.Items {
			if d.expired(it) {
				continue
			}
			more, err := each(func(out any) error { return attributevalue.UnmarshalMapWithOptions(it, out, decOpt) })
			if err != nil || !more {
				return err
			}
		}
	}
	return nil
}
