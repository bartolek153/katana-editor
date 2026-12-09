package blob

import (
	"context"
	"errors"
	"io"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
)

// S3 implementa Blob num bucket.
type S3 struct {
	Client  *s3.Client
	Presign *s3.PresignClient
	Bucket  string
}

func NewS3(c *s3.Client, bucket string) *S3 {
	return &S3{Client: c, Presign: s3.NewPresignClient(c), Bucket: bucket}
}

func (b *S3) PresignPut(ctx context.Context, key, ct string, size int64, ttl time.Duration) (Presigned, error) {
	r, err := b.Presign.PresignPutObject(ctx, &s3.PutObjectInput{
		Bucket: &b.Bucket, Key: &key, ContentType: &ct, ContentLength: aws.Int64(size),
	}, s3.WithPresignExpires(ttl))
	if err != nil {
		return Presigned{}, err
	}
	h := map[string]string{"Content-Type": ct}
	return Presigned{URL: r.URL, Method: r.Method, Headers: h, Expires: time.Now().Add(ttl)}, nil
}

func (b *S3) PresignGet(ctx context.Context, key string, ttl time.Duration) (Presigned, error) {
	r, err := b.Presign.PresignGetObject(ctx, &s3.GetObjectInput{Bucket: &b.Bucket, Key: &key}, s3.WithPresignExpires(ttl))
	if err != nil {
		return Presigned{}, err
	}
	return Presigned{URL: r.URL, Method: r.Method, Expires: time.Now().Add(ttl)}, nil
}

func (b *S3) Head(ctx context.Context, key string) (Info, error) {
	r, err := b.Client.HeadObject(ctx, &s3.HeadObjectInput{Bucket: &b.Bucket, Key: &key})
	var nf *types.NotFound
	if errors.As(err, &nf) {
		return Info{}, ErrNotFound
	}
	if err != nil {
		return Info{}, err
	}
	return Info{Size: aws.ToInt64(r.ContentLength), ContentType: aws.ToString(r.ContentType)}, nil
}

func (b *S3) Put(ctx context.Context, key, ct string, body io.Reader) error {
	_, err := b.Client.PutObject(ctx, &s3.PutObjectInput{Bucket: &b.Bucket, Key: &key, ContentType: &ct, Body: body})
	return err
}

func (b *S3) Get(ctx context.Context, key string) (io.ReadCloser, error) {
	r, err := b.Client.GetObject(ctx, &s3.GetObjectInput{Bucket: &b.Bucket, Key: &key})
	var nk *types.NoSuchKey
	if errors.As(err, &nk) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return r.Body, nil
}

func (b *S3) DeletePrefix(ctx context.Context, prefix string) error {
	p := s3.NewListObjectsV2Paginator(b.Client, &s3.ListObjectsV2Input{Bucket: &b.Bucket, Prefix: &prefix})
	for p.HasMorePages() {
		page, err := p.NextPage(ctx)
		if err != nil {
			return err
		}
		if len(page.Contents) == 0 {
			continue
		}
		ids := make([]types.ObjectIdentifier, 0, len(page.Contents))
		for _, o := range page.Contents {
			ids = append(ids, types.ObjectIdentifier{Key: o.Key})
		}
		if _, err := b.Client.DeleteObjects(ctx, &s3.DeleteObjectsInput{
			Bucket: &b.Bucket, Delete: &types.Delete{Objects: ids, Quiet: aws.Bool(true)},
		}); err != nil {
			return err
		}
	}
	return nil
}
