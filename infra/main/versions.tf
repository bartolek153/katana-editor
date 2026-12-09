terraform {
  required_version = ">= 1.10"
  required_providers {
    aws    = { source = "hashicorp/aws", version = "~> 6.0" }
    random = { source = "hashicorp/random", version = "~> 3.6" }
  }
  # Estado no bucket criado por infra/bootstrap: terraform init -backend-config=../envs/<env>.backend.hcl
  backend "s3" {}
}

provider "aws" {
  region = var.region
  default_tags {
    tags = { project = "katana-editor", env = var.env, managed_by = "terraform" }
  }
}

data "aws_caller_identity" "me" {}
