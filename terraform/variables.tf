variable "aws_profile" {
  description = "Local AWS CLI profile to deploy with (override in terraform.tfvars)"
  type        = string
  default     = "default"
}

variable "region" {
  description = "Region (must have Bedrock Nova vision access)"
  type        = string
  default     = "us-east-1"
}

variable "project_name" {
  type    = string
  default = "grocery-gist"
}

variable "model_id" {
  description = "Bedrock vision-capable model id"
  type        = string
  default     = "amazon.nova-lite-v1:0"
}

variable "timezone" {
  description = "IANA timezone for dates in summaries"
  type        = string
  default     = "Asia/Jakarta"
}

variable "max_upload_mb" {
  type    = number
  default = 8
}

# Optional weekly-summary email. Both must be SES-verified identities (sandbox: verify each).
variable "email_to" {
  type    = string
  default = ""
}

variable "email_from" {
  type    = string
  default = ""
}
