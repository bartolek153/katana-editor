output "api_url" {
  value = aws_lambda_function_url.api.function_url
}

output "table" {
  value = aws_dynamodb_table.main.name
}

output "media_bucket" {
  value = aws_s3_bucket.media.bucket
}
