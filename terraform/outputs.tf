output "app_url" {
  description = "App URL (open in a browser)"
  value       = aws_apigatewayv2_api.app.api_endpoint
}

output "receipt_bucket" {
  value = aws_s3_bucket.receipts.id
}

output "dynamodb_table" {
  value = aws_dynamodb_table.app.name
}
