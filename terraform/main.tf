terraform {
  required_version = ">= 1.5"
  required_providers {
    aws     = { source = "hashicorp/aws", version = "~> 5.60" }
    archive = { source = "hashicorp/archive", version = "~> 2.4" }
    random  = { source = "hashicorp/random", version = "~> 3.6" }
  }
}

provider "aws" {
  region  = var.region
  profile = var.aws_profile
  default_tags {
    tags = { Project = var.project_name, ManagedBy = "terraform" }
  }
}

resource "random_id" "suffix" { byte_length = 4 }

locals { name = var.project_name }

data "aws_caller_identity" "me" {}
