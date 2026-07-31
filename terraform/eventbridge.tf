# Weekly trigger: every Monday 01:00 UTC -> Lambda generates & stores the weekly summary.
resource "aws_cloudwatch_event_rule" "weekly" {
  name                = "${local.name}-weekly"
  description         = "Weekly grocery spend summary"
  schedule_expression = "cron(0 1 ? * MON *)"
}

resource "aws_cloudwatch_event_target" "weekly" {
  rule      = aws_cloudwatch_event_rule.weekly.name
  target_id = "lambda"
  arn       = aws_lambda_function.app.arn
  input     = jsonencode({ task = "weekly-summary" })
}

resource "aws_lambda_permission" "events" {
  statement_id  = "AllowEventBridgeInvoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.app.function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.weekly.arn
}
